// Headless Claude Code channel for the `ask_kanban_agent` voice tool.
//
// The native-Cline sidebar agent answers Jarvis through the in-browser chat seam
// (task-chat-store + the home-agent Cline session). When the workspace's sidebar
// agent is Claude Code (or any other non-Cline terminal agent) there is no chat
// session to target, so this service runs a one-shot HEADLESS Claude Code query
// instead and returns the assistant's final reply.
//
// This path is deliberately FAST and NON-AGENTIC. Voice is a low-latency channel:
// the realtime model gives up on `ask_kanban_agent` if a board question takes
// ~13-20s, so the user "never gets an answer". The interactive sidebar launch
// (`prepareAgentLaunch`) carries the full "Kanban Sidebar" orchestrator persona +
// hook `--settings`, which makes the one-shot agent shell out to `kanban task
// list` to answer board questions — turning a 2s question into a 20s agentic
// session. We do NOT reuse that launch here. Instead we build a lightweight
// read-only one-shot:
//   - a focused `--append-system-prompt` that keeps the lane identity but tells
//     the agent to answer briefly from the inlined board snapshot and to NOT run
//     CLI commands / use tools / take actions;
//   - a COMPACT board snapshot inlined into that prompt (the target lane's tasks
//     grouped by column, plus a one-line digest of the other lanes; the
//     review/merge lane gets the cross-lane review queue) so it can answer board
//     questions WITHOUT shelling out;
//   - `--print --output-format json` only — no `--settings` hooks file (the Stop
//     hook firing `hooks ingest --event to_review` on every voice answer is also
//     semantically wrong) and no `--dangerously-skip-permissions` (no tools run);
//   - stdin is closed immediately so `claude --print` does not block ~3s waiting
//     on EOF.
// Net target: a ~2-3s voice round-trip instead of ~20s.
//
// Robustness: a hard per-query timeout, at most one in-flight query per
// (workspace, thread) — so different threads can be queried concurrently, but a
// single lane is serialized (concurrent calls to the SAME lane are rejected, not
// queued) — and the full transcript is never logged.
import { type ChildProcess, type ExecFileException, execFile } from "node:child_process";

import type { SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";

import type { RuntimeConfigState } from "../config/runtime-config";
import type { RuntimeBoardCard, RuntimeBoardColumn, RuntimeBoardData } from "../core/api-contract";
import { type HomeAgentScope, synthesizeHomeAgentScope } from "../core/home-agent-scope";
import { DEFAULT_SPRINT_THREAD_ID } from "../core/task-board-mutations";
import { resolveThreadPersona } from "../prompts/lane-personas";
import { loadWorkspaceBoardByIdCached } from "../state/workspace-state";
import { type ResolvedAgentCommand, resolveAgentCommand } from "../terminal/agent-registry";

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
// Bounds so the inlined snapshot stays compact (and the prompt stays cheap) even
// on a busy board: list at most this many cards per column and truncate long
// titles. Overflows are summarized as "+N more".
const MAX_CARDS_PER_COLUMN = 12;
const MAX_TITLE_LENGTH = 100;

export interface JarvisHomeAgentQueryRequest {
	workspaceId: string;
	workspacePath: string;
	message: string;
	/** Board-thread id (sprint lane / review-merge lane) to target and scope to. */
	threadId: string;
	/**
	 * The resolved lane scope for `threadId`. Drives the lane identity in the
	 * lightweight one-shot prompt (sprint lane name vs the global review/merge
	 * agent). Null only when the board could not be read at the call site; the
	 * runner then synthesizes a scope from `threadId`.
	 */
	homeAgentScope?: HomeAgentScope | null;
	runtimeConfig: RuntimeConfigState;
	/**
	 * When true, run the read-only one-shot even if Jarvis voice mode is disabled.
	 * Set by agent-to-agent consults (`kanban agent message --await-reply`): voice
	 * mode is irrelevant to a board agent consulting another lane. Defaults to the
	 * Jarvis voice behavior (the voice-mode gate applies) when omitted.
	 */
	bypassVoiceModeGate?: boolean;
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

/**
 * Minimal injectable surface over `node:child_process.execFile`. The default
 * wraps the real `execFile`; tests pass a fake to assert the launch (args, stdin
 * close) without spawning a process.
 */
export type HeadlessExecFile = (
	file: string,
	args: string[],
	options: {
		cwd: string;
		env: NodeJS.ProcessEnv;
		timeout: number;
		maxBuffer: number;
		encoding: "utf8";
		killSignal: NodeJS.Signals;
	},
	callback: (error: ExecFileException | null, stdout: string, stderr: string) => void,
) => ChildProcess;

export interface DefaultHeadlessClaudeRunnerDeps {
	/** Loads the board used to build the inlined snapshot. */
	loadBoard?: (workspaceId: string) => Promise<RuntimeBoardData>;
	/** Resolves the `claude` binary + base args (PATH-aware). */
	resolveCommand?: (runtimeConfig: RuntimeConfigState) => ResolvedAgentCommand | null;
	/** Subprocess seam (see {@link HeadlessExecFile}). */
	execFileFn?: HeadlessExecFile;
}

export interface CreateJarvisHomeAgentQueryServiceOptions extends DefaultHeadlessClaudeRunnerDeps {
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

function shortTitle(title: string): string {
	const trimmed = title.trim();
	if (trimmed.length <= MAX_TITLE_LENGTH) {
		return trimmed;
	}
	return `${trimmed.slice(0, MAX_TITLE_LENGTH - 1).trimEnd()}…`;
}

function cardThreadId(card: RuntimeBoardCard): string {
	return card.threadId ?? DEFAULT_SPRINT_THREAD_ID;
}

function laneCards(column: RuntimeBoardColumn, threadId: string): RuntimeBoardCard[] {
	return column.cards.filter((card) => cardThreadId(card) === threadId);
}

function formatCardList(cards: RuntimeBoardCard[]): string {
	const shown = cards.slice(0, MAX_CARDS_PER_COLUMN).map((card) => shortTitle(card.title));
	const overflow = cards.length - shown.length;
	const suffix = overflow > 0 ? `; +${overflow} more` : "";
	return `${shown.join("; ")}${suffix}`;
}

// One-line "what are the other lanes doing" digest. Done/trash cards are excluded
// so the digest reflects live work; the target lane is excluded (it is detailed
// above the digest).
function buildOtherLanesDigest(board: RuntimeBoardData, targetThreadId: string): string {
	const tally = new Map<string, { total: number; active: number }>();
	for (const column of board.columns) {
		if (column.id === "trash") {
			continue;
		}
		const active = column.id === "in_progress" || column.id === "review";
		for (const card of column.cards) {
			const threadId = cardThreadId(card);
			if (threadId === targetThreadId) {
				continue;
			}
			const entry = tally.get(threadId) ?? { total: 0, active: 0 };
			entry.total += 1;
			if (active) {
				entry.active += 1;
			}
			tally.set(threadId, entry);
		}
	}
	if (tally.size === 0) {
		return "";
	}
	const nameByThreadId = new Map(board.threads.map((thread) => [thread.id, thread.name]));
	const parts = [...tally.entries()].map(([threadId, { total, active }]) => {
		const name = nameByThreadId.get(threadId) ?? threadId;
		const taskWord = total === 1 ? "task" : "tasks";
		return active > 0 ? `${name} (${total} ${taskWord}, ${active} active)` : `${name} (${total} ${taskWord})`;
	});
	return `Other lanes: ${parts.join("; ")}.`;
}

// Snapshot of the target sprint lane: its cards grouped by column (Done is a count
// only, to stay compact) plus the cross-lane digest.
function buildSprintLaneSnapshot(board: RuntimeBoardData, scope: HomeAgentScope): string {
	const lines: string[] = [`Board snapshot for your lane "${scope.name}":`];
	for (const column of board.columns) {
		const cards = laneCards(column, scope.threadId);
		if (column.id === "trash") {
			// Done: count only — finished work rarely matters to a spoken question and
			// listing it would bloat the prompt.
			lines.push(`- ${column.title}: ${cards.length}`);
			continue;
		}
		if (cards.length === 0) {
			lines.push(`- ${column.title}: none`);
			continue;
		}
		lines.push(`- ${column.title} (${cards.length}): ${formatCardList(cards)}`);
	}
	const digest = buildOtherLanesDigest(board, scope.threadId);
	if (digest) {
		lines.push("", digest);
	}
	return lines.join("\n");
}

// Snapshot for the global review/merge agent: the review queue across every lane.
function buildReviewMergeSnapshot(board: RuntimeBoardData): string {
	const reviewColumn = board.columns.find((column) => column.id === "review");
	const cards = reviewColumn?.cards ?? [];
	if (cards.length === 0) {
		return "Board snapshot: the review queue is empty across all lanes.";
	}
	const nameByThreadId = new Map(board.threads.map((thread) => [thread.id, thread.name]));
	const lines = [`Review queue across all lanes (${cards.length} awaiting review):`];
	for (const card of cards.slice(0, MAX_CARDS_PER_COLUMN)) {
		const threadId = cardThreadId(card);
		const laneName = nameByThreadId.get(threadId) ?? threadId;
		lines.push(`- [${laneName}] ${shortTitle(card.title)}`);
	}
	const overflow = cards.length - Math.min(cards.length, MAX_CARDS_PER_COLUMN);
	if (overflow > 0) {
		lines.push(`- +${overflow} more`);
	}
	return lines.join("\n");
}

/**
 * Build the lightweight, read-only `--append-system-prompt` for a one-shot voice
 * ask: the lane identity + answering instructions, followed by the inlined board
 * snapshot. Deliberately omits the full "Kanban Sidebar" orchestrator CLI persona
 * so the agent answers from context instead of shelling out. `board` is null when
 * it could not be read — the agent then answers from its identity alone.
 */
export function buildJarvisAskSystemPrompt(input: { scope: HomeAgentScope; board: RuntimeBoardData | null }): string {
	const { scope, board } = input;
	const lanePersona =
		scope.role === "review_merge" ? null : resolveThreadPersona({ name: scope.name, personaKey: scope.personaKey });
	const identity =
		scope.role === "review_merge"
			? "the global review/merge agent on this Kanban board"
			: lanePersona
				? `the "${scope.name}" sprint-lane agent (${lanePersona.title} specialist) on this Kanban board`
				: `the "${scope.name}" sprint-lane agent on this Kanban board`;
	// A consulted specialist introduces itself by its specialty: layer the persona's
	// compact summary + tagline (NEVER the heavy registry section) into the identity.
	const specialty = lanePersona
		? [
				`Your specialty is ${lanePersona.title} — "${lanePersona.tagline}". ${lanePersona.summary} Lead with that expertise and introduce yourself by it when relevant.`,
			]
		: [];
	const persona = [
		`You are ${identity}, answering a brief spoken question from a voice assistant.`,
		...specialty,
		"Reply in 1-2 short sentences of plain prose suitable to be read aloud.",
		"Do NOT run CLI commands, do NOT use tools, and do NOT take any actions — just answer from the board snapshot below.",
	].join(" ");
	if (!board) {
		return persona;
	}
	const snapshot =
		scope.role === "review_merge" ? buildReviewMergeSnapshot(board) : buildSprintLaneSnapshot(board, scope);
	return `${persona}\n\n${snapshot}`;
}

/**
 * Build the headless `claude` argv for a one-shot voice ask: the lightweight
 * append-system-prompt, the print/json flags, and the question. No `--settings`
 * hooks file and no `--dangerously-skip-permissions` (no tools run).
 */
export function buildJarvisHeadlessArgs(input: {
	baseArgs: string[];
	systemPrompt: string;
	message: string;
}): string[] {
	return [
		...input.baseArgs,
		"--append-system-prompt",
		input.systemPrompt,
		"--print",
		"--output-format",
		"json",
		input.message,
	];
}

const defaultExecFile: HeadlessExecFile = (file, args, options, callback) => execFile(file, args, options, callback);

export function runClaudeProcess(input: {
	binary: string;
	args: string[];
	cwd: string;
	env: NodeJS.ProcessEnv;
	timeoutMs: number;
	execFileFn?: HeadlessExecFile;
}): Promise<HeadlessClaudeRunResult> {
	const execFileFn = input.execFileFn ?? defaultExecFile;
	return new Promise((resolve, reject) => {
		const child = execFileFn(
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
		// A headless `--print` run never reads stdin, but execFile leaves the child's
		// stdin pipe open, so `claude -p` waits ~3s for EOF before answering. Close it
		// right away to cut that latency. Guard for null in case the seam omits stdin.
		child.stdin?.end();
	});
}

export function createDefaultHeadlessClaudeRunner(deps: DefaultHeadlessClaudeRunnerDeps = {}): HeadlessClaudeRunner {
	const loadBoard = deps.loadBoard ?? loadWorkspaceBoardByIdCached;
	const resolveCommand = deps.resolveCommand ?? resolveAgentCommand;
	const execFileFn = deps.execFileFn ?? defaultExecFile;
	return async (request, timeoutMs) => {
		// Always launch Claude Code (regardless of the workspace's selected terminal
		// agent): it is the reference headless agent and the launch construction below
		// is built around its flags. Resolve its binary/base args through the shared
		// catalog so we never hardcode a host path.
		const command = resolveCommand({ ...request.runtimeConfig, selectedAgentId: "claude" });
		if (!command) {
			throw new Error("Claude Code CLI is not installed or not on PATH.");
		}
		const scope = request.homeAgentScope ?? synthesizeHomeAgentScope(request.threadId);
		// Inline a compact board snapshot so the one-shot agent can answer board
		// questions WITHOUT shelling out to `kanban task list`. Degrade to an
		// identity-only prompt if the board can't be read — a fast partial answer
		// beats a failed query.
		let board: RuntimeBoardData | null = null;
		try {
			board = await loadBoard(request.workspaceId);
		} catch {
			board = null;
		}
		const systemPrompt = buildJarvisAskSystemPrompt({ scope, board });
		const args = buildJarvisHeadlessArgs({ baseArgs: command.args, systemPrompt, message: request.message });
		const env: NodeJS.ProcessEnv = { ...process.env };
		return await runClaudeProcess({
			binary: command.binary,
			args,
			cwd: request.workspacePath,
			env,
			timeoutMs,
			execFileFn,
		});
	};
}

export function createJarvisHomeAgentQueryService(
	options: CreateJarvisHomeAgentQueryServiceOptions = {},
): JarvisHomeAgentQueryService {
	const runHeadlessClaude =
		options.runHeadlessClaude ??
		createDefaultHeadlessClaudeRunner({
			loadBoard: options.loadBoard,
			resolveCommand: options.resolveCommand,
			execFileFn: options.execFileFn,
		});
	const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
	// At most one headless query per (workspace, thread) at a time. Keying on the
	// thread (not just the workspace) lets Jarvis query different lanes concurrently
	// — e.g. "ask Sprint 1" then immediately "ask Sprint 2" — while still serializing
	// repeated questions to the SAME lane (a single headless agent per lane).
	const inFlightKeys = new Set<string>();
	// NUL can't appear in a workspace or thread id, so it's an unambiguous separator.
	const inFlightKey = (workspaceId: string, threadId: string): string => `${workspaceId}\u0000${threadId}`;

	const ask = async (request: JarvisHomeAgentQueryRequest): Promise<JarvisHomeAgentQueryResult> => {
		if (!request.bypassVoiceModeGate && !request.runtimeConfig.jarvisEnabled) {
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
