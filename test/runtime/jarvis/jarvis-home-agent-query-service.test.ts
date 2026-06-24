import { describe, expect, it, vi } from "vitest";

import type { RuntimeConfigState } from "../../../src/config/runtime-config";
import { createHomeAgentSessionId } from "../../../src/core/home-agent-session";
import { DEFAULT_SPRINT_THREAD_ID } from "../../../src/core/task-board-mutations";
import {
	createJarvisHomeAgentQueryService,
	type HeadlessClaudeRunResult,
	type JarvisHomeAgentQueryRequest,
	parseClaudeHeadlessReply,
} from "../../../src/jarvis/jarvis-home-agent-query-service";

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
