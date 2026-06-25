import type { ChildProcess } from "node:child_process";

import { describe, expect, it, vi } from "vitest";

import type { RuntimeConfigState } from "../../../src/config/runtime-config";
import type { RuntimeBoardCard, RuntimeBoardData } from "../../../src/core/api-contract";
import type { HomeAgentScope } from "../../../src/core/home-agent-scope";
import { createHomeAgentSessionId } from "../../../src/core/home-agent-session";
import { DEFAULT_SPRINT_THREAD_ID, REVIEW_MERGE_THREAD_ID } from "../../../src/core/task-board-mutations";
import {
	buildJarvisAskSystemPrompt,
	buildJarvisHeadlessArgs,
	createJarvisHomeAgentQueryService,
	type HeadlessClaudeRunResult,
	type HeadlessExecFile,
	type JarvisHomeAgentQueryRequest,
	parseClaudeHeadlessReply,
	runClaudeProcess,
} from "../../../src/jarvis/jarvis-home-agent-query-service";

// A resolved claude command stub: the snapshot path never touches PATH because
// the runner's command resolution is injected.
const CLAUDE_COMMAND = {
	agentId: "claude" as const,
	label: "Claude Code",
	command: "claude",
	binary: "claude",
	args: [],
};

function buildCard(overrides: Partial<RuntimeBoardCard> & Pick<RuntimeBoardCard, "id" | "title">): RuntimeBoardCard {
	return {
		prompt: overrides.title,
		startInPlanMode: false,
		baseRef: "main",
		createdAt: 0,
		updatedAt: 0,
		...overrides,
	};
}

// A two-lane board: sprint-default + sprint-2, plus the review/merge lane. Cards
// are placed across columns so the snapshot/digest assertions have material.
function buildBoard(): RuntimeBoardData {
	return {
		columns: [
			{
				id: "backlog",
				title: "Backlog",
				cards: [buildCard({ id: "c-bk", title: "Draft onboarding flow", threadId: "sprint-2" })],
			},
			{
				id: "in_progress",
				title: "In Progress",
				cards: [
					buildCard({ id: "c-ip-2", title: "Refactor the API client", threadId: "sprint-2" }),
					buildCard({ id: "c-ip-1", title: "Wire up the settings panel", threadId: DEFAULT_SPRINT_THREAD_ID }),
				],
			},
			{
				id: "review",
				title: "Review",
				cards: [buildCard({ id: "c-rv-1", title: "Fix the nav bug", threadId: DEFAULT_SPRINT_THREAD_ID })],
			},
			{
				id: "trash",
				title: "Done",
				cards: [buildCard({ id: "c-dn-2", title: "Old finished task", threadId: "sprint-2" })],
			},
		],
		dependencies: [],
		threads: [
			{ id: DEFAULT_SPRINT_THREAD_ID, name: "Sprint 1", role: "sprint", color: "#fff", order: 0 },
			{ id: "sprint-2", name: "Sprint 2", role: "sprint", color: "#fff", order: 1 },
			{ id: REVIEW_MERGE_THREAD_ID, name: "Review / Merge", role: "review_merge", color: "#fff", order: 2 },
		],
	};
}

function sprintScope(threadId: string, name: string): HomeAgentScope {
	return { role: "sprint", threadId, name, taskIds: [] };
}

function buildRuntimeConfig(overrides: Partial<RuntimeConfigState> = {}): RuntimeConfigState {
	return {
		globalConfigPath: "/tmp/config.json",
		projectConfigPath: null,
		selectedAgentId: "claude",
		selectedShortcutLabel: null,
		agentAutonomousModeEnabled: false,
		readyForReviewNotificationsEnabled: false,
		shortcuts: [],
		commitPromptTemplate: "",
		openPrPromptTemplate: "",
		reviewMergePromptTemplate: "",
		commitPromptTemplateDefault: "",
		openPrPromptTemplateDefault: "",
		reviewMergePromptTemplateDefault: "",
		jarvisEnabled: true,
		jarvisRealtimeProvider: "gemini-live",
		jarvisRealtimeModel: "model",
		jarvisVertexRegion: "",
		jarvisVoice: "voice",
		jarvisProactiveEnabled: false,
		jarvisAllowDestructiveActions: true,
		...overrides,
	};
}

function buildRequest(overrides: Partial<JarvisHomeAgentQueryRequest> = {}): JarvisHomeAgentQueryRequest {
	return {
		workspaceId: "ws-1",
		workspacePath: "/work/ws-1",
		message: "How many tasks are running?",
		threadId: DEFAULT_SPRINT_THREAD_ID,
		runtimeConfig: buildRuntimeConfig(),
		...overrides,
	};
}

// A real Claude Code `--output-format json` payload (trimmed to the fields the
// parser reads) is a single SDKResultMessage object.
function successOutput(reply: string): string {
	return JSON.stringify({
		type: "result",
		subtype: "success",
		is_error: false,
		result: reply,
		session_id: "sess-1",
	});
}

describe("parseClaudeHeadlessReply", () => {
	it("extracts the final reply from a single JSON result object", () => {
		expect(parseClaudeHeadlessReply(successOutput("Three tasks are running."))).toEqual({
			ok: true,
			reply: "Three tasks are running.",
		});
	});

	it("extracts the final reply from newline-delimited stream-json output", () => {
		const stream = [
			JSON.stringify({ type: "system", subtype: "init", session_id: "sess-1" }),
			JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "partial" }] } }),
			successOutput("Done — two tasks remain."),
		].join("\n");
		expect(parseClaudeHeadlessReply(stream)).toEqual({ ok: true, reply: "Done — two tasks remain." });
	});

	it("reports an error result with its detail", () => {
		const errorOutput = JSON.stringify({
			type: "result",
			subtype: "error_during_execution",
			is_error: true,
			errors: ["model exploded"],
			session_id: "sess-1",
		});
		const parsed = parseClaudeHeadlessReply(errorOutput);
		expect(parsed.ok).toBe(false);
		expect(parsed.ok ? "" : parsed.error).toContain("model exploded");
	});

	it("rejects empty output", () => {
		expect(parseClaudeHeadlessReply("   ")).toEqual({
			ok: false,
			error: "The Kanban sidebar agent returned no output.",
		});
	});

	it("rejects output with no result message", () => {
		const noResult = JSON.stringify({ type: "system", subtype: "init" });
		expect(parseClaudeHeadlessReply(noResult)).toEqual({
			ok: false,
			error: "The Kanban sidebar agent did not return a final result.",
		});
	});

	it("rejects a success result whose reply is empty", () => {
		expect(parseClaudeHeadlessReply(successOutput("   "))).toEqual({
			ok: false,
			error: "The Kanban sidebar agent returned an empty reply.",
		});
	});
});

describe("createJarvisHomeAgentQueryService", () => {
	it("parses the final reply from a (mocked) claude subprocess", async () => {
		const runHeadlessClaude = vi.fn(
			async (_request: JarvisHomeAgentQueryRequest, _timeoutMs: number): Promise<HeadlessClaudeRunResult> => ({
				stdout: successOutput("Two tasks are running."),
				timedOut: false,
			}),
		);
		const service = createJarvisHomeAgentQueryService({ runHeadlessClaude });

		const result = await service.ask(buildRequest());

		expect(result).toEqual({ ok: true, reply: "Two tasks are running." });
		expect(runHeadlessClaude).toHaveBeenCalledTimes(1);
		// The trimmed message is what reaches the runner.
		expect(runHeadlessClaude.mock.calls[0]?.[0]?.message).toBe("How many tasks are running?");
	});

	it("refuses to run when jarvis voice mode is disabled", async () => {
		const runHeadlessClaude = vi.fn(
			async (_request: JarvisHomeAgentQueryRequest, _timeoutMs: number): Promise<HeadlessClaudeRunResult> => ({
				stdout: successOutput("nope"),
				timedOut: false,
			}),
		);
		const service = createJarvisHomeAgentQueryService({ runHeadlessClaude });

		const result = await service.ask(buildRequest({ runtimeConfig: buildRuntimeConfig({ jarvisEnabled: false }) }));

		expect(result).toEqual({ ok: false, reply: null, error: "Jarvis voice mode is disabled." });
		expect(runHeadlessClaude).not.toHaveBeenCalled();
	});

	it("runs even when jarvis voice mode is disabled if bypassVoiceModeGate is set", async () => {
		// Agent-to-agent consults (`kanban agent message --await-reply`) set the
		// bypass flag: voice mode being off must not block a board agent consulting
		// another lane.
		const runHeadlessClaude = vi.fn(
			async (_request: JarvisHomeAgentQueryRequest, _timeoutMs: number): Promise<HeadlessClaudeRunResult> => ({
				stdout: successOutput("Sprint 2 is on the API client."),
				timedOut: false,
			}),
		);
		const service = createJarvisHomeAgentQueryService({ runHeadlessClaude });

		const result = await service.ask(
			buildRequest({
				runtimeConfig: buildRuntimeConfig({ jarvisEnabled: false }),
				bypassVoiceModeGate: true,
			}),
		);

		expect(result).toEqual({ ok: true, reply: "Sprint 2 is on the API client." });
		expect(runHeadlessClaude).toHaveBeenCalledTimes(1);
	});

	it("rejects an empty message", async () => {
		const runHeadlessClaude = vi.fn(
			async (_request: JarvisHomeAgentQueryRequest, _timeoutMs: number): Promise<HeadlessClaudeRunResult> => ({
				stdout: "",
				timedOut: false,
			}),
		);
		const service = createJarvisHomeAgentQueryService({ runHeadlessClaude });

		const result = await service.ask(buildRequest({ message: "   " }));

		expect(result.ok).toBe(false);
		expect(runHeadlessClaude).not.toHaveBeenCalled();
	});

	it("forwards the requested (non-default) thread id to the headless runner", async () => {
		const runHeadlessClaude = vi.fn(
			async (_request: JarvisHomeAgentQueryRequest, _timeoutMs: number): Promise<HeadlessClaudeRunResult> => ({
				stdout: successOutput("Sprint 2 has one task running."),
				timedOut: false,
			}),
		);
		const service = createJarvisHomeAgentQueryService({ runHeadlessClaude });

		await service.ask(buildRequest({ threadId: "sprint-2" }));

		// The runner mints the home-agent session id from request.threadId, so the
		// queried agent is __home_agent__:ws-1:sprint-2:claude — NOT the sprint-default
		// session that the headless path previously always hit.
		const forwardedThreadId = runHeadlessClaude.mock.calls[0]?.[0]?.threadId;
		expect(forwardedThreadId).toBe("sprint-2");
		expect(createHomeAgentSessionId("ws-1", forwardedThreadId ?? "", "claude")).toBe(
			"__home_agent__:ws-1:sprint-2:claude",
		);
		expect(createHomeAgentSessionId("ws-1", forwardedThreadId ?? "", "claude")).not.toContain(
			DEFAULT_SPRINT_THREAD_ID,
		);
	});

	it("rejects a second concurrent query for the same workspace AND thread", async () => {
		const control: { releaseFirst?: () => void } = {};
		let callCount = 0;
		const runHeadlessClaude = vi.fn(
			async (_request: JarvisHomeAgentQueryRequest, _timeoutMs: number): Promise<HeadlessClaudeRunResult> => {
				callCount += 1;
				if (callCount === 1) {
					// Block the first query so a concurrent one overlaps it.
					return await new Promise<HeadlessClaudeRunResult>((resolve) => {
						control.releaseFirst = () => resolve({ stdout: successOutput("first"), timedOut: false });
					});
				}
				return { stdout: successOutput("later"), timedOut: false };
			},
		);
		const service = createJarvisHomeAgentQueryService({ runHeadlessClaude });

		const firstPromise = service.ask(buildRequest());
		// Let the first call register as in-flight.
		await Promise.resolve();
		const secondResult = await service.ask(buildRequest());

		expect(secondResult.ok).toBe(false);
		expect(secondResult.error).toContain("still answering");
		// The busy rejection never reached the runner.
		expect(runHeadlessClaude).toHaveBeenCalledTimes(1);

		control.releaseFirst?.();
		const firstResult = await firstPromise;
		expect(firstResult).toEqual({ ok: true, reply: "first" });

		// Once the first settles, the (workspace, thread) is free again.
		const thirdResult = await service.ask(buildRequest());
		expect(thirdResult).toEqual({ ok: true, reply: "later" });
		expect(runHeadlessClaude).toHaveBeenCalledTimes(2);
	});

	it("runs concurrent queries to DIFFERENT threads in the same workspace", async () => {
		// Block every runner so the two queries genuinely overlap; per-(ws,thread)
		// keying must let both start instead of rejecting the second.
		const releasers: Array<() => void> = [];
		const runHeadlessClaude = vi.fn(
			async (request: JarvisHomeAgentQueryRequest, _timeoutMs: number): Promise<HeadlessClaudeRunResult> =>
				await new Promise<HeadlessClaudeRunResult>((resolve) => {
					releasers.push(() => resolve({ stdout: successOutput(request.threadId), timedOut: false }));
				}),
		);
		const service = createJarvisHomeAgentQueryService({ runHeadlessClaude });

		const first = service.ask(buildRequest({ threadId: "sprint-1" }));
		await Promise.resolve();
		const second = service.ask(buildRequest({ threadId: "sprint-2" }));
		await Promise.resolve();

		// Both reached the runner — neither was rejected as in-flight.
		expect(runHeadlessClaude).toHaveBeenCalledTimes(2);

		for (const release of releasers) {
			release();
		}
		expect(await first).toEqual({ ok: true, reply: "sprint-1" });
		expect(await second).toEqual({ ok: true, reply: "sprint-2" });
	});

	it("surfaces a timeout as timedOut", async () => {
		const runHeadlessClaude = vi.fn(
			async (_request: JarvisHomeAgentQueryRequest, _timeoutMs: number): Promise<HeadlessClaudeRunResult> => ({
				stdout: "",
				timedOut: true,
			}),
		);
		const service = createJarvisHomeAgentQueryService({ runHeadlessClaude });

		const result = await service.ask(buildRequest());

		expect(result.ok).toBe(false);
		expect(result.timedOut).toBe(true);
		expect(result.error).toContain("timed out");
	});

	it("returns the error message when the runner throws", async () => {
		const runHeadlessClaude = vi.fn(
			async (_request: JarvisHomeAgentQueryRequest, _timeoutMs: number): Promise<HeadlessClaudeRunResult> => {
				throw new Error("Claude Code CLI is not installed or not on PATH.");
			},
		);
		const service = createJarvisHomeAgentQueryService({ runHeadlessClaude });

		const result = await service.ask(buildRequest());

		expect(result).toEqual({
			ok: false,
			reply: null,
			error: "Claude Code CLI is not installed or not on PATH.",
		});
	});
});

describe("buildJarvisAskSystemPrompt", () => {
	const ORCHESTRATOR_MARKERS = ["# Kanban Sidebar", "CLI Reference", "task create", "task list"];

	it("builds a concise, read-only persona without the orchestrator CLI persona", () => {
		const prompt = buildJarvisAskSystemPrompt({ scope: sprintScope("sprint-2", "Sprint 2"), board: buildBoard() });

		// Concise voice persona, not the heavyweight board-management persona.
		expect(prompt).toContain('"Sprint 2" sprint-lane agent');
		expect(prompt).toContain("voice assistant");
		expect(prompt).toContain("Do NOT run CLI commands");
		for (const marker of ORCHESTRATOR_MARKERS) {
			expect(prompt).not.toContain(marker);
		}
	});

	it("names the curated specialty in the identity for a role-matched lane", () => {
		const prompt = buildJarvisAskSystemPrompt({ scope: sprintScope("sprint-qa", "QA"), board: buildBoard() });

		expect(prompt).toContain('"QA" sprint-lane agent (QA & Test Engineering specialist)');
	});

	it("keeps the plain identity for a generic lane name", () => {
		const prompt = buildJarvisAskSystemPrompt({ scope: sprintScope("sprint-2", "Sprint 2"), board: buildBoard() });

		expect(prompt).toContain('"Sprint 2" sprint-lane agent');
		expect(prompt).not.toContain("specialist)");
	});

	it("layers the persona tagline and summary into a role-matched lane identity", () => {
		const prompt = buildJarvisAskSystemPrompt({ scope: sprintScope("sprint-qa", "QA"), board: buildBoard() });

		expect(prompt).toContain("QA & Test Engineering");
		// The compact tagline + summary ride along so the agent introduces itself by specialty.
		expect(prompt).toContain("Verification-first: repro, cover, regress.");
		expect(prompt).toContain("keep the suite green");
	});

	it("resolves the specialty by stored personaKey over the lane name", () => {
		// "Hardening Crew" doesn't alias to any persona, but the stored personaKey (qa) does.
		const scope: HomeAgentScope = {
			role: "sprint",
			threadId: "lane-x",
			name: "Hardening Crew",
			taskIds: [],
			personaKey: "qa",
		};
		const prompt = buildJarvisAskSystemPrompt({ scope, board: buildBoard() });

		expect(prompt).toContain('"Hardening Crew" sprint-lane agent (QA & Test Engineering specialist)');
		expect(prompt).toContain("Verification-first: repro, cover, regress.");
	});

	it("inlines the target lane's tasks grouped by column plus a digest of the other lanes", () => {
		const prompt = buildJarvisAskSystemPrompt({ scope: sprintScope("sprint-2", "Sprint 2"), board: buildBoard() });

		// The target lane (Sprint 2) is detailed by column...
		expect(prompt).toContain('Board snapshot for your lane "Sprint 2"');
		expect(prompt).toContain("Refactor the API client");
		expect(prompt).toContain("Draft onboarding flow");
		// ...and the OTHER lane's task titles are not listed in this lane's section.
		expect(prompt).not.toContain("Wire up the settings panel");
		expect(prompt).not.toContain("Fix the nav bug");
		// One-line digest names the other live lane (Sprint 1 has 2 active tasks).
		expect(prompt).toContain("Other lanes:");
		expect(prompt).toContain("Sprint 1");
	});

	it("summarizes the cross-lane review queue for the review/merge agent", () => {
		const scope: HomeAgentScope = {
			role: "review_merge",
			threadId: REVIEW_MERGE_THREAD_ID,
			name: "Review / Merge",
			taskIds: [],
		};
		const prompt = buildJarvisAskSystemPrompt({ scope, board: buildBoard() });

		expect(prompt).toContain("global review/merge agent");
		expect(prompt).toContain("Review queue across all lanes (1 awaiting review)");
		// The queued card is attributed to its origin lane.
		expect(prompt).toContain("[Sprint 1] Fix the nav bug");
	});

	it("falls back to an identity-only prompt when the board could not be read", () => {
		const prompt = buildJarvisAskSystemPrompt({ scope: sprintScope("sprint-2", "Sprint 2"), board: null });

		expect(prompt).toContain('"Sprint 2" sprint-lane agent');
		expect(prompt).not.toContain("Board snapshot");
	});
});

describe("buildJarvisHeadlessArgs", () => {
	it("uses the lightweight print flags and omits the hooks --settings file", () => {
		const args = buildJarvisHeadlessArgs({ baseArgs: [], systemPrompt: "PERSONA", message: "How many tasks?" });

		expect(args).toEqual([
			"--append-system-prompt",
			"PERSONA",
			"--print",
			"--output-format",
			"json",
			"How many tasks?",
		]);
		expect(args).not.toContain("--settings");
		expect(args).not.toContain("--dangerously-skip-permissions");
		// The question is the final positional arg.
		expect(args.at(-1)).toBe("How many tasks?");
	});
});

describe("runClaudeProcess", () => {
	it("closes the child's stdin so `claude --print` does not block on EOF", async () => {
		const stdinEnd = vi.fn();
		const execFileFn: HeadlessExecFile = (_file, _args, _options, callback) => {
			queueMicrotask(() => callback(null, successOutput("ok"), ""));
			return { stdin: { end: stdinEnd } } as unknown as ChildProcess;
		};

		const result = await runClaudeProcess({
			binary: "claude",
			args: ["--print"],
			cwd: "/work",
			env: {},
			timeoutMs: 1_000,
			execFileFn,
		});

		expect(stdinEnd).toHaveBeenCalledTimes(1);
		expect(result.timedOut).toBe(false);
	});
});

describe("createJarvisHomeAgentQueryService default runner", () => {
	// Drive the real default runner end-to-end with injected board/command/exec
	// seams so the launch construction (lightweight prompt, no hooks, stdin close,
	// inlined snapshot) is exercised without touching PATH or spawning a process.
	function setup(overrides: { loadBoard?: () => Promise<RuntimeBoardData> } = {}) {
		const stdinEnd = vi.fn();
		const captured: { binary: string; args: string[] } = { binary: "", args: [] };
		const execFileFn: HeadlessExecFile = (file, args, _options, callback) => {
			captured.binary = file;
			captured.args = [...args];
			queueMicrotask(() => callback(null, successOutput("Sprint 2 is refactoring the API client."), ""));
			return { stdin: { end: stdinEnd } } as unknown as ChildProcess;
		};
		const service = createJarvisHomeAgentQueryService({
			loadBoard: overrides.loadBoard ?? (async () => buildBoard()),
			resolveCommand: () => CLAUDE_COMMAND,
			execFileFn,
		});
		return { service, stdinEnd, captured };
	}

	function appendedSystemPrompt(args: string[]): string {
		const index = args.indexOf("--append-system-prompt");
		return index >= 0 ? (args[index + 1] ?? "") : "";
	}

	it("launches a lightweight one-shot: snapshot prompt, print flags, no --settings, stdin closed", async () => {
		const { service, stdinEnd, captured } = setup();

		const result = await service.ask(
			buildRequest({
				threadId: "sprint-2",
				homeAgentScope: sprintScope("sprint-2", "Sprint 2"),
				message: "What is Sprint 2 working on?",
			}),
		);

		expect(result).toEqual({ ok: true, reply: "Sprint 2 is refactoring the API client." });
		expect(captured.binary).toBe("claude");
		// Print/json flags present; heavyweight hooks + permission flags absent.
		expect(captured.args).toContain("--print");
		expect(captured.args).toContain("--output-format");
		expect(captured.args).not.toContain("--settings");
		expect(captured.args).not.toContain("--dangerously-skip-permissions");
		// The question is the final positional arg.
		expect(captured.args.at(-1)).toBe("What is Sprint 2 working on?");
		// The board snapshot for the target lane is inlined into the system prompt.
		const prompt = appendedSystemPrompt(captured.args);
		expect(prompt).toContain('Board snapshot for your lane "Sprint 2"');
		expect(prompt).toContain("Refactor the API client");
		expect(prompt).not.toContain("# Kanban Sidebar");
		// stdin was closed so the headless print run does not wait on EOF.
		expect(stdinEnd).toHaveBeenCalledTimes(1);
	});

	it("still answers (no snapshot) when the board load fails", async () => {
		const { service, captured } = setup({
			loadBoard: async () => {
				throw new Error("board read failed");
			},
		});

		const result = await service.ask(
			buildRequest({ threadId: "sprint-2", homeAgentScope: sprintScope("sprint-2", "Sprint 2") }),
		);

		expect(result.ok).toBe(true);
		const prompt = appendedSystemPrompt(captured.args);
		expect(prompt).toContain('"Sprint 2" sprint-lane agent');
		expect(prompt).not.toContain("Board snapshot");
	});
});
