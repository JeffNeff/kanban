import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// gh CLI shells out via promisify(execFile); mock node:child_process so the
// service's `execFileAsync` is our controllable stub (same pattern as git-utils.test.ts).
const childProcessMocks = vi.hoisted(() => ({
	execFile: vi.fn(),
	execFilePromise: vi.fn(),
}));

vi.mock("node:child_process", () => ({
	execFile: Object.assign(childProcessMocks.execFile, {
		[promisify.custom]: childProcessMocks.execFilePromise,
	}),
}));

// resolveFeedbackRepo reads the `origin` remote via runGit; mock it directly.
const gitUtilsMocks = vi.hoisted(() => ({
	runGit: vi.fn(),
}));
vi.mock("../../../src/workspace/git-utils", () => ({
	runGit: gitUtilsMocks.runGit,
}));

import {
	buildFeedbackBody,
	buildFeedbackLabels,
	buildFeedbackTitle,
	DEFAULT_FEEDBACK_REPO,
	parseGitHubRepoSlug,
	resolveFeedbackRepo,
	submitFeedback,
} from "../../../src/feedback/feedback-service";

function createEnoentError(): Error & { code: string } {
	const error = new Error("spawn gh ENOENT") as Error & { code: string };
	error.code = "ENOENT";
	return error;
}

describe("parseGitHubRepoSlug", () => {
	it("parses https remotes with and without .git", () => {
		expect(parseGitHubRepoSlug("https://github.com/JeffNeff/kanban.git")?.slug).toBe("JeffNeff/kanban");
		expect(parseGitHubRepoSlug("https://github.com/JeffNeff/kanban")?.slug).toBe("JeffNeff/kanban");
	});

	it("parses scp-style ssh remotes", () => {
		const parsed = parseGitHubRepoSlug("git@github.com:JeffNeff/kanban.git");
		expect(parsed).toEqual({ owner: "JeffNeff", repo: "kanban", slug: "JeffNeff/kanban" });
	});

	it("parses ssh:// remotes", () => {
		expect(parseGitHubRepoSlug("ssh://git@github.com/JeffNeff/kanban.git")?.slug).toBe("JeffNeff/kanban");
	});

	it("returns null for unparseable input", () => {
		expect(parseGitHubRepoSlug("")).toBeNull();
		expect(parseGitHubRepoSlug("not-a-url")).toBeNull();
		expect(parseGitHubRepoSlug("https://github.com/owner-only")).toBeNull();
	});
});

describe("buildFeedbackLabels / buildFeedbackTitle / buildFeedbackBody", () => {
	it("builds source + type labels", () => {
		expect(buildFeedbackLabels("bug", "human")).toEqual(["feedback", "type:bug", "source:human"]);
		expect(buildFeedbackLabels("idea", "agent")).toEqual(["feedback", "type:idea", "source:agent"]);
	});

	it("prefixes the title by type and derives from the body when no title is given", () => {
		expect(buildFeedbackTitle("bug", "Crash on save", "body")).toBe("[Bug] Crash on save");
		expect(buildFeedbackTitle("idea", undefined, "First line\nSecond line")).toBe("[Idea] First line");
		expect(buildFeedbackTitle("other", undefined, "Just feedback")).toBe("[Feedback] Just feedback");
	});

	it("appends an auto-context block with only the present fields", () => {
		const out = buildFeedbackBody({
			body: "It broke",
			source: "agent",
			type: "bug",
			context: { appVersion: "1.2.3", platform: "linux", taskId: "task-1", boardColumn: null },
		});
		expect(out).toContain("It broke");
		expect(out).toContain("_Submitted via Kanban feedback_");
		expect(out).toContain("- App version: 1.2.3");
		expect(out).toContain("- Task: task-1");
		// Null/absent context fields are omitted.
		expect(out).not.toContain("Board column");
		expect(out).not.toContain("Project:");
	});
});

describe("resolveFeedbackRepo", () => {
	const originalRepoEnv = process.env.KANBAN_FEEDBACK_REPO;

	beforeEach(() => {
		gitUtilsMocks.runGit.mockReset();
		delete process.env.KANBAN_FEEDBACK_REPO;
	});

	afterEach(() => {
		if (originalRepoEnv === undefined) {
			delete process.env.KANBAN_FEEDBACK_REPO;
		} else {
			process.env.KANBAN_FEEDBACK_REPO = originalRepoEnv;
		}
	});

	it("prefers the KANBAN_FEEDBACK_REPO override without touching git", async () => {
		process.env.KANBAN_FEEDBACK_REPO = "Owner/Override";
		await expect(resolveFeedbackRepo("/repo")).resolves.toBe("Owner/Override");
		expect(gitUtilsMocks.runGit).not.toHaveBeenCalled();
	});

	it("derives the slug from the origin remote", async () => {
		gitUtilsMocks.runGit.mockResolvedValueOnce({ ok: true, stdout: "git@github.com:JeffNeff/kanban.git" });
		await expect(resolveFeedbackRepo("/repo")).resolves.toBe("JeffNeff/kanban");
	});

	it("falls back to the default repo when the remote cannot be read", async () => {
		gitUtilsMocks.runGit.mockResolvedValueOnce({ ok: false, stdout: "", error: "no origin" });
		await expect(resolveFeedbackRepo("/repo")).resolves.toBe(DEFAULT_FEEDBACK_REPO);
	});
});

describe("submitFeedback", () => {
	const originalEnv = {
		repo: process.env.KANBAN_FEEDBACK_REPO,
		ghToken: process.env.GH_TOKEN,
		githubToken: process.env.GITHUB_TOKEN,
	};

	beforeEach(() => {
		childProcessMocks.execFilePromise.mockReset();
		gitUtilsMocks.runGit.mockReset();
		process.env.KANBAN_FEEDBACK_REPO = "JeffNeff/kanban";
		delete process.env.GH_TOKEN;
		delete process.env.GITHUB_TOKEN;
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		for (const [key, value] of [
			["KANBAN_FEEDBACK_REPO", originalEnv.repo],
			["GH_TOKEN", originalEnv.ghToken],
			["GITHUB_TOKEN", originalEnv.githubToken],
		] as const) {
			if (value === undefined) {
				delete process.env[key];
			} else {
				process.env[key] = value;
			}
		}
	});

	it("posts via the gh CLI and returns the parsed issue URL", async () => {
		// Label-ensure calls + the issue-create call all go through execFileAsync.
		childProcessMocks.execFilePromise.mockImplementation(async (_cmd: string, args: string[]) => {
			if (args[0] === "issue" && args[1] === "create") {
				return { stdout: "https://github.com/JeffNeff/kanban/issues/42\n", stderr: "" };
			}
			return { stdout: "", stderr: "" };
		});

		const result = await submitFeedback({
			workspacePath: "/repo",
			source: "human",
			type: "bug",
			body: "Something broke",
		});

		expect(result.ok).toBe(true);
		expect(result.via).toBe("gh");
		expect(result.issueUrl).toBe("https://github.com/JeffNeff/kanban/issues/42");
		expect(result.repo).toBe("JeffNeff/kanban");
		// The issue-create call carried the feedback labels.
		const createCall = childProcessMocks.execFilePromise.mock.calls.find(
			(call) => call[1]?.[0] === "issue" && call[1]?.[1] === "create",
		);
		expect(createCall?.[1]).toContain("--label");
		expect(createCall?.[1]).toContain("type:bug");
	});

	it("falls back to the GitHub REST API when gh is unavailable", async () => {
		childProcessMocks.execFilePromise.mockRejectedValue(createEnoentError());
		process.env.GH_TOKEN = "ghp_test";
		const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => ({
			ok: true,
			status: 201,
			json: async () => ({ html_url: "https://github.com/JeffNeff/kanban/issues/7" }),
			text: async () => "",
		}));
		vi.stubGlobal("fetch", fetchMock);

		const result = await submitFeedback({
			workspacePath: "/repo",
			source: "agent",
			type: "idea",
			body: "An idea",
		});

		expect(result.ok).toBe(true);
		expect(result.via).toBe("rest");
		expect(result.issueUrl).toBe("https://github.com/JeffNeff/kanban/issues/7");
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0]!;
		expect(url).toBe("https://api.github.com/repos/JeffNeff/kanban/issues");
		expect((init.headers as Record<string, string>).Authorization).toBe("Bearer ghp_test");
	});

	it("returns an actionable error when gh is missing and no token is set", async () => {
		childProcessMocks.execFilePromise.mockRejectedValue(createEnoentError());

		const result = await submitFeedback({
			workspacePath: "/repo",
			source: "human",
			type: "other",
			body: "Feedback",
		});

		expect(result.ok).toBe(false);
		expect(result.error).toMatch(/gh/i);
		expect(result.error).toMatch(/GH_TOKEN/);
	});

	it("rejects empty feedback before any posting", async () => {
		const result = await submitFeedback({ workspacePath: "/repo", source: "human", type: "bug", body: "   " });
		expect(result.ok).toBe(false);
		expect(childProcessMocks.execFilePromise).not.toHaveBeenCalled();
	});
});
