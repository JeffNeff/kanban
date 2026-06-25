// Posts user/agent feedback as a GitHub issue on the fork.
//
// One service, reached from three call sites (web dialog, `kanban feedback` CLI,
// and the runtime tRPC handler) so the posting logic lives in exactly one place.
//
// Repo resolution: `KANBAN_FEEDBACK_REPO` env override → else the `owner/repo`
// parsed from the workspace's `origin` git remote → else DEFAULT_FEEDBACK_REPO.
//
// Posting: `gh issue create` is the primary path (it reuses the host's existing
// `gh auth`, so there is no token to provision). When `gh` is missing/unauthed or
// fails, fall back to the GitHub REST API using GH_TOKEN/GITHUB_TOKEN.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { runGit } from "../workspace/git-utils";

const execFileAsync = promisify(execFile);
const GH_MAX_BUFFER_BYTES = 1024 * 1024;
const GITHUB_API_BASE = "https://api.github.com";
const MAX_ISSUE_TITLE_LENGTH = 256;

/** Default destination when no override and no parseable `origin` remote exists. */
export const DEFAULT_FEEDBACK_REPO = "JeffNeff/kanban";

export type FeedbackSource = "human" | "agent";
export type FeedbackType = "bug" | "idea" | "other";

export interface FeedbackContext {
	appVersion?: string | null;
	platform?: string | null;
	workspacePath?: string | null;
	projectId?: string | null;
	boardColumn?: string | null;
	taskId?: string | null;
}

export interface SubmitFeedbackInput {
	/** Workspace whose `origin` remote resolves the destination repo and is the gh cwd. */
	workspacePath: string;
	source: FeedbackSource;
	type: FeedbackType;
	title?: string;
	body: string;
	context?: FeedbackContext;
}

export interface SubmitFeedbackResult {
	ok: boolean;
	issueUrl?: string;
	repo?: string;
	via?: "gh" | "rest";
	error?: string;
}

const TYPE_LABEL: Record<FeedbackType, string> = {
	bug: "type:bug",
	idea: "type:idea",
	other: "type:other",
};

const TYPE_TITLE_PREFIX: Record<FeedbackType, string> = {
	bug: "[Bug]",
	idea: "[Idea]",
	other: "[Feedback]",
};

// Colors used when lazily creating the labels on a fresh fork (best-effort).
const LABEL_COLORS: Record<string, string> = {
	feedback: "0E8A16",
	"type:bug": "D73A4A",
	"type:idea": "A2EEEF",
	"type:other": "C5DEF5",
	"source:human": "5319E7",
	"source:agent": "1D76DB",
};

export interface ParsedRepo {
	owner: string;
	repo: string;
	slug: string;
}

/**
 * Parse `owner/repo` from a GitHub remote URL. Handles https/ssh/scp forms with
 * or without a trailing `.git`. Returns null when the URL is not a recognizable
 * `…/owner/repo` GitHub remote.
 */
export function parseGitHubRepoSlug(remoteUrl: string): ParsedRepo | null {
	const trimmed = (remoteUrl ?? "").trim();
	if (!trimmed) {
		return null;
	}
	let path: string | null = null;
	const scpMatch = /^[^/@]+@[^:/]+:(.+)$/.exec(trimmed);
	if (scpMatch) {
		path = scpMatch[1] ?? null;
	} else {
		try {
			path = new URL(trimmed).pathname;
		} catch {
			path = null;
		}
	}
	if (!path) {
		return null;
	}
	const cleaned = path
		.replace(/^\/+/, "")
		.replace(/\.git$/i, "")
		.replace(/\/+$/, "");
	const segments = cleaned.split("/").filter(Boolean);
	if (segments.length < 2) {
		return null;
	}
	const owner = segments[segments.length - 2];
	const repo = segments[segments.length - 1];
	if (!owner || !repo) {
		return null;
	}
	return { owner, repo, slug: `${owner}/${repo}` };
}

/** Resolve the destination repo slug for a workspace. */
export async function resolveFeedbackRepo(workspacePath: string): Promise<string> {
	const override = (process.env.KANBAN_FEEDBACK_REPO ?? "").trim();
	if (override) {
		return override;
	}
	const result = await runGit(workspacePath, ["remote", "get-url", "origin"]);
	if (result.ok) {
		const parsed = parseGitHubRepoSlug(result.stdout);
		if (parsed) {
			return parsed.slug;
		}
	}
	return DEFAULT_FEEDBACK_REPO;
}

export function buildFeedbackLabels(type: FeedbackType, source: FeedbackSource): string[] {
	return ["feedback", TYPE_LABEL[type], `source:${source}`];
}

function deriveTitleFromBody(body: string): string {
	const firstLine =
		body
			.split("\n")
			.map((line) => line.trim())
			.find((line) => line.length > 0) ?? "Feedback";
	return firstLine.length > 80 ? `${firstLine.slice(0, 79)}…` : firstLine;
}

export function buildFeedbackTitle(type: FeedbackType, title: string | undefined, body: string): string {
	const explicit = (title ?? "").trim();
	const base = explicit || deriveTitleFromBody(body);
	const full = `${TYPE_TITLE_PREFIX[type]} ${base}`.trim();
	return full.length > MAX_ISSUE_TITLE_LENGTH ? `${full.slice(0, MAX_ISSUE_TITLE_LENGTH - 1)}…` : full;
}

/** Build the issue body: the user/agent text followed by an auto-context block. */
export function buildFeedbackBody(input: {
	body: string;
	source: FeedbackSource;
	type: FeedbackType;
	context?: FeedbackContext;
}): string {
	const ctx = input.context ?? {};
	const rows: Array<[string, string | null | undefined]> = [
		["Source", input.source],
		["Type", input.type],
		["App version", ctx.appVersion],
		["Platform", ctx.platform],
		["Project", ctx.projectId],
		["Board column", ctx.boardColumn],
		["Task", ctx.taskId],
		["Workspace", ctx.workspacePath],
	];
	const contextLines = rows
		.map(([label, value]) => [label, (value ?? "").toString().trim()] as const)
		.filter(([, value]) => value.length > 0)
		.map(([label, value]) => `- ${label}: ${value}`);
	return [input.body.trim(), "", "---", "_Submitted via Kanban feedback_", ...contextLines].join("\n");
}

function extractIssueUrl(stdout: string): string | null {
	const match = /https?:\/\/\S+\/issues\/\d+/.exec(stdout);
	return match ? match[0] : null;
}

function isCommandMissing(error: unknown): boolean {
	return (error as { code?: unknown } | null)?.code === "ENOENT";
}

type GhCreateResult = { ok: true; issueUrl: string } | { ok: false; error: string; ghAvailable: boolean };

async function ensureGhLabel(repo: string, label: string, cwd: string): Promise<void> {
	const color = LABEL_COLORS[label] ?? "EDEDED";
	try {
		await execFileAsync("gh", ["label", "create", label, "--repo", repo, "--color", color, "--force"], {
			cwd,
			env: process.env,
			maxBuffer: GH_MAX_BUFFER_BYTES,
		});
	} catch {
		// Best-effort: if label creation fails (perms, gh missing) the issue create
		// below retries without labels so the feedback still lands.
	}
}

async function runGhIssueCreate(
	repo: string,
	title: string,
	body: string,
	labels: string[],
	cwd: string,
): Promise<GhCreateResult> {
	const args = ["issue", "create", "--repo", repo, "--title", title, "--body", body];
	for (const label of labels) {
		args.push("--label", label);
	}
	try {
		const { stdout } = await execFileAsync("gh", args, { cwd, env: process.env, maxBuffer: GH_MAX_BUFFER_BYTES });
		const issueUrl = extractIssueUrl(String(stdout ?? ""));
		if (!issueUrl) {
			return { ok: false, error: "gh issue create did not return an issue URL.", ghAvailable: true };
		}
		return { ok: true, issueUrl };
	} catch (error) {
		const candidate = error as { stderr?: unknown; message?: unknown };
		const detail = String(candidate.stderr ?? candidate.message ?? "").trim();
		return { ok: false, error: detail || "gh issue create failed.", ghAvailable: !isCommandMissing(error) };
	}
}

async function postViaGhCli(args: {
	repo: string;
	title: string;
	body: string;
	labels: string[];
	cwd: string;
}): Promise<GhCreateResult> {
	// Ensure the labels exist so `--label` won't fail on a fresh fork.
	await Promise.all(args.labels.map((label) => ensureGhLabel(args.repo, label, args.cwd)));
	const withLabels = await runGhIssueCreate(args.repo, args.title, args.body, args.labels, args.cwd);
	if (withLabels.ok || !withLabels.ghAvailable) {
		return withLabels;
	}
	// Retry once without labels so a label problem never blocks the feedback.
	const withoutLabels = await runGhIssueCreate(args.repo, args.title, args.body, [], args.cwd);
	return withoutLabels.ok ? withoutLabels : withLabels;
}

function resolveGitHubToken(): string | null {
	const token = (process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? "").trim();
	return token || null;
}

async function postViaRestApi(args: {
	repo: string;
	title: string;
	body: string;
	labels: string[];
	token: string;
}): Promise<{ ok: true; issueUrl: string } | { ok: false; error: string }> {
	const parsed = parseGitHubRepoSlug(`https://github.com/${args.repo}`);
	if (!parsed) {
		return { ok: false, error: `Invalid repo "${args.repo}" (expected owner/repo).` };
	}
	const url = `${GITHUB_API_BASE}/repos/${parsed.owner}/${parsed.repo}/issues`;
	const headers: Record<string, string> = {
		Authorization: `Bearer ${args.token}`,
		Accept: "application/vnd.github+json",
		"X-GitHub-Api-Version": "2022-11-28",
		"Content-Type": "application/json",
		"User-Agent": "kanban-feedback",
	};
	const attempt = async (labels: string[]) =>
		await fetch(url, {
			method: "POST",
			headers,
			body: JSON.stringify({ title: args.title, body: args.body, ...(labels.length > 0 ? { labels } : {}) }),
		});
	try {
		let response = await attempt(args.labels);
		// A 422 can mean the labels do not exist on the repo; retry without them.
		if (response.status === 422 && args.labels.length > 0) {
			response = await attempt([]);
		}
		if (!response.ok) {
			let detail = "";
			try {
				detail = (await response.text()).slice(0, 500);
			} catch {
				detail = "";
			}
			return { ok: false, error: `GitHub API ${response.status}: ${detail}` };
		}
		const json = (await response.json()) as { html_url?: string };
		if (!json.html_url) {
			return { ok: false, error: "GitHub API response did not include an issue URL." };
		}
		return { ok: true, issueUrl: json.html_url };
	} catch (error) {
		return { ok: false, error: error instanceof Error ? error.message : String(error) };
	}
}

export async function submitFeedback(input: SubmitFeedbackInput): Promise<SubmitFeedbackResult> {
	const body = (input.body ?? "").trim();
	if (!body) {
		return { ok: false, error: "Feedback cannot be empty." };
	}
	const repo = await resolveFeedbackRepo(input.workspacePath);
	const labels = buildFeedbackLabels(input.type, input.source);
	const title = buildFeedbackTitle(input.type, input.title, body);
	const issueBody = buildFeedbackBody({
		body,
		source: input.source,
		type: input.type,
		context: { ...input.context, workspacePath: input.context?.workspacePath ?? input.workspacePath },
	});

	// Primary: gh CLI (host's existing auth).
	const gh = await postViaGhCli({ repo, title, body: issueBody, labels, cwd: input.workspacePath });
	if (gh.ok) {
		return { ok: true, issueUrl: gh.issueUrl, repo, via: "gh" };
	}

	// Fallback: GitHub REST API with a token.
	const token = resolveGitHubToken();
	if (token) {
		const rest = await postViaRestApi({ repo, title, body: issueBody, labels, token });
		if (rest.ok) {
			return { ok: true, issueUrl: rest.issueUrl, repo, via: "rest" };
		}
		return {
			ok: false,
			repo,
			error: `Could not post feedback to ${repo}. gh CLI failed (${gh.error}); GitHub API fallback failed (${rest.error}).`,
		};
	}

	return {
		ok: false,
		repo,
		error: gh.ghAvailable
			? `Could not create the GitHub issue on ${repo} via gh CLI: ${gh.error}. Set GH_TOKEN or GITHUB_TOKEN to enable the API fallback.`
			: `GitHub CLI "gh" is unavailable and no GH_TOKEN/GITHUB_TOKEN is set. Install + authenticate gh ("gh auth login") or set a token to post feedback to ${repo}.`,
	};
}
