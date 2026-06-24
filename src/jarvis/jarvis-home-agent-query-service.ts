// Headless Claude Code channel for the `ask_kanban_agent` voice tool.
//
// The native-Cline sidebar agent answers Jarvis through the in-browser chat seam
// (task-chat-store + the home-agent Cline session). When the workspace's sidebar
// agent is Claude Code (or any other non-Cline terminal agent) there is no chat
// session to target, so this service runs a one-shot HEADLESS Claude Code query
// instead and returns the assistant's final reply.
//
// It deliberately REUSES the exact launch construction the terminal session
// manager uses for the Claude Code home agent (`prepareAgentLaunch` for the
// `claude` adapter, keyed by the synthetic home-agent session id): same cwd, same
// `--settings` hooks file, same `--append-system-prompt` ("Kanban Sidebar" board
// prompt), same `--dangerously-skip-permissions`, same env. The session id is
// minted from the REQUESTED thread (sprint lane / review-merge lane), and the
// resolved lane scope is forwarded so the headless agent gets the same
// lane-scoped append-system-prompt and `KANBAN_THREAD_*` env the interactive
// sidebar agent gets — i.e. "ask Sprint 2" actually targets and scopes to Sprint
// 2's lane. That makes the headless agent behave like the Kanban sidebar agent —
// it has the kanban CLI and board context and can perform the board actions
// Jarvis asks for, then report back. The only additions are the headless print
// flags (`--print --output-format json`) plus the question as the prompt.
//
// Robustness: a hard per-query timeout, at most one in-flight query per
// (workspace, thread) — so different threads can be queried concurrently, but a
// single lane is serialized (concurrent calls to the SAME lane are rejected, not
// queued) — and the full transcript is never logged.
import { execFile } from "node:child_process";

import type { SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";

import type { RuntimeConfigState } from "../config/runtime-config";
import type { HomeAgentScope } from "../core/home-agent-scope";
import { createHomeAgentSessionId } from "../core/home-agent-session";
import { resolveAgentCommand } from "../terminal/agent-registry";
import { prepareAgentLaunch } from "../terminal/agent-session-adapters";

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

export interface JarvisHomeAgentQueryRequest {
	workspaceId: string;
	workspacePath: string;
	message: string;
	/** Board-thread id (sprint lane / review-merge lane) to target and scope to. */
	threadId: string;
	/**
	 * The resolved lane scope for `threadId`. Drives the lane-scoped
	 * append-system-prompt and the `KANBAN_THREAD_*` env injected onto the headless
	 * subprocess (review_merge role runs global/unscoped). Null only when the board
	 * could not be read; the agent then runs without lane scoping.
	 */
	homeAgentScope?: HomeAgentScope | null;
	runtimeConfig: RuntimeConfigState;
}

export interface JarvisHomeAgentQueryResult {
	ok: boolean;
	reply: string | null;
	/** True when the query elapsed before Claude Code returned a final result. */
	timedOut?: boolean;
	error?: string;
}

/** Raw output of one headless Claude Code invocation (the parser interprets it). */
export interface HeadlessClaudeRunResult {
	stdout: string;
	timedOut: boolean;
}

/**
 * Seam over the actual `claude` subprocess so tests can exercise the parsing,
 * concurrency, and timeout logic without launching a real model.
 */
export type HeadlessClaudeRunner = (
	request: JarvisHomeAgentQueryRequest,
	timeoutMs: number,
) => Promise<HeadlessClaudeRunResult>;

export interface CreateJarvisHomeAgentQueryServiceOptions {
	runHeadlessClaude?: HeadlessClaudeRunner;
	timeoutMs?: number;
}

export interface JarvisHomeAgentQueryService {
	ask(request: JarvisHomeAgentQueryRequest): Promise<JarvisHomeAgentQueryResult>;
}

export type ParsedHeadlessReply = { ok: true; reply: string } | { ok: false; error: string };

function isSdkResultMessage(value: unknown): value is SDKResultMessage {
	if (typeof value !== "object" || value === null) {
		return false;
	}
	const candidate = value as { type?: unknown; subtype?: unknown };
	return candidate.type === "result" && typeof candidate.subtype === "string";
}

function extractResultMessage(stdout: string): SDKResultMessage | null {
	// `--output-format json` emits a single SDKResultMessage object; `stream-json`
	// emits newline-delimited SDKMessage events whose final entry is the result.
	const tryParse = (text: string): SDKResultMessage | null => {
		try {
			const parsed: unknown = JSON.parse(text);
			return isSdkResultMessage(parsed) ? parsed : null;
		} catch {
			return null;
		}
	};

	const whole = tryParse(stdout);
	if (whole) {
		return whole;
	}

	let lastResult: SDKResultMessage | null = null;
	for (const line of stdout.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed) {
			continue;
		}
		const parsed = tryParse(trimmed);
		if (parsed) {
			lastResult = parsed;
		}
	}
	return lastResult;
}

/** Pull the final assistant text out of Claude Code's headless JSON output. */
export function parseClaudeHeadlessReply(stdout: string): ParsedHeadlessReply {
	const trimmed = stdout.trim();
	if (!trimmed) {
		return { ok: false, error: "The Kanban sidebar agent returned no output." };
	}
	const resultMessage = extractResultMessage(trimmed);
	if (!resultMessage) {
		return { ok: false, error: "The Kanban sidebar agent did not return a final result." };
	}
	if (resultMessage.subtype === "success") {
		const reply = resultMessage.result.trim();
		if (!reply) {
			return { ok: false, error: "The Kanban sidebar agent returned an empty reply." };
		}
		return { ok: true, reply };
	}
	// Defensive read: the value originates from a subprocess, so do not assume the
	// `errors` array is well-formed even though the SDK type declares it present.
	const errors = (resultMessage as { errors?: unknown }).errors;
	const detail =
		(Array.isArray(errors)
			? errors.find((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
			: undefined) ?? resultMessage.subtype;
	return { ok: false, error: `The Kanban sidebar agent could not complete the request (${detail}).` };
}

function runClaudeProcess(input: {
	binary: string;
	args: string[];
	cwd: string;
	env: NodeJS.ProcessEnv;
	timeoutMs: number;
}): Promise<HeadlessClaudeRunResult> {
	return new Promise((resolve, reject) => {
		execFile(
			input.binary,
			input.args,
			{
				cwd: input.cwd,
				env: input.env,
				timeout: input.timeoutMs,
				maxBuffer: MAX_OUTPUT_BYTES,
				encoding: "utf8",
				killSignal: "SIGKILL",
			},
			(error, stdout) => {
				const out = typeof stdout === "string" ? stdout : "";
				if (error) {
					const err = error as NodeJS.ErrnoException & { killed?: boolean };
					if (err.killed === true) {
						resolve({ stdout: out, timedOut: true });
						return;
					}
					if (err.code === "ENOENT") {
						reject(new Error("Claude Code CLI is not installed or not on PATH."));
						return;
					}
					// A non-zero exit still carries the JSON result on stdout (an error
					// result message); surface it so the parser reports the real reason.
					resolve({ stdout: out, timedOut: false });
					return;
				}
				resolve({ stdout: out, timedOut: false });
			},
		);
	});
}

const defaultHeadlessClaudeRunner: HeadlessClaudeRunner = async (request, timeoutMs) => {
	// Always launch Claude Code (regardless of the workspace's selected terminal
	// agent): it is the reference headless agent and the launch construction below
	// is built around its flags. Resolve its binary/base args through the shared
	// catalog so we never hardcode a host path.
	const command = resolveAgentCommand({ ...request.runtimeConfig, selectedAgentId: "claude" });
	if (!command) {
		throw new Error("Claude Code CLI is not installed or not on PATH.");
	}
	// Mint the session id from the REQUESTED thread so the query targets the right
	// lane's home agent (e.g. __home_agent__:<ws>:<sprint-2>:claude), not always the
	// default sprint lane.
	const taskId = createHomeAgentSessionId(request.workspaceId, request.threadId, "claude");
	const launch = await prepareAgentLaunch({
		taskId,
		agentId: "claude",
		binary: command.binary,
		args: command.args,
		// Skip permission prompts: a headless `--print` run has no TTY to confirm.
		autonomousModeEnabled: true,
		cwd: request.workspacePath,
		// The question is passed via the headless print flags below, not as the
		// adapter's interactive positional prompt.
		prompt: "",
		// Including workspaceId makes the adapter attach the same hooks `--settings`
		// file and hook env the interactive home agent uses.
		workspaceId: request.workspaceId,
		// Forward the lane scope so prepareAgentLaunch injects the lane-scoped
		// append-system-prompt and KANBAN_THREAD_SCOPE/KANBAN_THREAD_ROLE env, exactly
		// as the interactive terminal/cline launch does (review_merge → global).
		homeAgentScope: request.homeAgentScope ?? null,
	});
	const binary = launch.binary ?? command.binary;
	const args = [...launch.args, "--print", "--output-format", "json", request.message];
	const env: NodeJS.ProcessEnv = { ...process.env, ...launch.env };
	return await runClaudeProcess({ binary, args, cwd: request.workspacePath, env, timeoutMs });
};

export function createJarvisHomeAgentQueryService(
	options: CreateJarvisHomeAgentQueryServiceOptions = {},
): JarvisHomeAgentQueryService {
	const runHeadlessClaude = options.runHeadlessClaude ?? defaultHeadlessClaudeRunner;
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	// At most one headless query per (workspace, thread) at a time. Keying on the
	// thread (not just the workspace) lets Jarvis query different lanes concurrently
	// — e.g. "ask Sprint 1" then immediately "ask Sprint 2" — while still serializing
	// repeated questions to the SAME lane (a single headless agent per lane).
	const inFlightKeys = new Set<string>();
	// NUL can't appear in a workspace or thread id, so it's an unambiguous separator.
	const inFlightKey = (workspaceId: string, threadId: string): string => `${workspaceId}\u0000${threadId}`;

	const ask = async (request: JarvisHomeAgentQueryRequest): Promise<JarvisHomeAgentQueryResult> => {
		if (!request.runtimeConfig.jarvisEnabled) {
			return { ok: false, reply: null, error: "Jarvis voice mode is disabled." };
		}
		const message = request.message.trim();
		if (!message) {
			return { ok: false, reply: null, error: "Cannot send an empty message to the Kanban agent." };
		}
		const key = inFlightKey(request.workspaceId, request.threadId);
		if (inFlightKeys.has(key)) {
			return {
				ok: false,
				reply: null,
				error: "That Kanban lane's agent is still answering a previous question. Try again in a moment.",
			};
		}
		inFlightKeys.add(key);
		try {
			const run = await runHeadlessClaude({ ...request, message }, timeoutMs);
			if (run.timedOut) {
				return {
					ok: false,
					reply: null,
					timedOut: true,
					error: "The Kanban sidebar agent timed out before answering.",
				};
			}
			const parsed = parseClaudeHeadlessReply(run.stdout);
			if (!parsed.ok) {
				return { ok: false, reply: null, error: parsed.error };
			}
			return { ok: true, reply: parsed.reply };
		} catch (error) {
			return { ok: false, reply: null, error: error instanceof Error ? error.message : String(error) };
		} finally {
			inFlightKeys.delete(key);
		}
	};

	return { ask };
}
