import { describe, expect, it, vi } from "vitest";

import type { RuntimeTaskSessionSummary } from "@/runtime/types";
import type { BoardData } from "@/types/board";
import type { JarvisBoardSnapshot } from "../context/build-board-context";
import { createJarvisToolReads } from "./jarvis-runtime-tool-reads";

const getTaskActivityQueryMock = vi.hoisted(() => vi.fn());

vi.mock("@/runtime/trpc-client", () => ({
	getRuntimeTrpcClient: () => ({
		runtime: {
			getTaskActivity: {
				query: getTaskActivityQueryMock,
			},
		},
	}),
}));

const EMPTY_BOARD: BoardData = { columns: [], dependencies: [], threads: [] };

function createSummary(overrides: Partial<RuntimeTaskSessionSummary> = {}): RuntimeTaskSessionSummary {
	return {
		taskId: "task-1",
		state: "running",
		agentId: "claude",
		workspacePath: "/tmp/worktree",
		pid: 1234,
		startedAt: 1,
		updatedAt: 2,
		lastOutputAt: 50,
		reviewReason: null,
		exitCode: null,
		lastHookAt: 40,
		latestHookActivity: null,
		latestTurnCheckpoint: null,
		previousTurnCheckpoint: null,
		recovery: null,
		...overrides,
	};
}

function createReads(session: RuntimeTaskSessionSummary | undefined) {
	const snapshot: JarvisBoardSnapshot = {
		board: EMPTY_BOARD,
		sessions: session ? { "task-1": session } : {},
	};
	return createJarvisToolReads({ workspaceId: "workspace-1", getBoardSnapshot: () => snapshot });
}

describe("createJarvisToolReads getTaskActivity", () => {
	it("maps a native-Cline transcript and skips empty messages", async () => {
		getTaskActivityQueryMock.mockResolvedValue({
			ok: true,
			source: "cline",
			messages: [
				{ id: "m-1", role: "user", content: "do the thing", createdAt: 10 },
				{ id: "m-2", role: "assistant", content: "   ", createdAt: 11 },
				{ id: "m-3", role: "assistant", content: "done", createdAt: 12 },
			],
			terminalOutput: null,
			hookActivity: null,
		});

		const reads = createReads(createSummary({ state: "running" }));
		const activity = await reads.getTaskActivity("task-1");

		expect(activity.state).toBe("running");
		expect(activity.messages).toEqual([
			{ role: "user", text: "do the thing", at: 10 },
			{ role: "assistant", text: "done", at: 12 },
		]);
		expect(getTaskActivityQueryMock).toHaveBeenCalledWith({ taskId: "task-1", limit: 20 });
	});

	it("synthesizes hook activity and terminal output for a terminal agent", async () => {
		getTaskActivityQueryMock.mockResolvedValue({
			ok: true,
			source: "terminal",
			messages: [],
			terminalOutput: "Here is my plan:\n1. Add a buffer\n2. Surface it",
			hookActivity: {
				activityText: "Writing the plan",
				toolName: null,
				toolInputSummary: null,
				finalMessage: null,
				hookEventName: null,
				notificationType: null,
				source: "claude-code",
			},
		});

		const reads = createReads(createSummary({ lastHookAt: 40, lastOutputAt: 50 }));
		const activity = await reads.getTaskActivity("task-1");

		expect(activity.messages).toEqual([
			{ role: "status", text: "Writing the plan", at: 40 },
			{ role: "assistant", text: "Here is my plan:\n1. Add a buffer\n2. Surface it", at: 50 },
		]);
	});

	it("keeps the newest terminal output when it exceeds the budget", async () => {
		const longTail = "NEWEST-END";
		const terminalOutput = `OLDEST-START ${"x".repeat(5000)} ${longTail}`;
		getTaskActivityQueryMock.mockResolvedValue({
			ok: true,
			source: "terminal",
			messages: [],
			terminalOutput,
			hookActivity: null,
		});

		const reads = createReads(createSummary());
		const activity = await reads.getTaskActivity("task-1");

		expect(activity.messages).toHaveLength(1);
		const text = activity.messages[0]?.text ?? "";
		expect(text.length).toBeLessThanOrEqual(4000);
		expect(text).toContain(longTail);
		expect(text).not.toContain("OLDEST-START");
		expect(text.startsWith("…")).toBe(true);
	});

	it("returns an idle empty activity when the task has no session and no content", async () => {
		getTaskActivityQueryMock.mockResolvedValue({
			ok: false,
			source: "none",
			messages: [],
			terminalOutput: null,
			hookActivity: null,
			error: "Task activity is not available.",
		});

		const reads = createReads(undefined);
		const activity = await reads.getTaskActivity("task-1");

		expect(activity.state).toBe("idle");
		expect(activity.health).toBeNull();
		expect(activity.messages).toEqual([]);
	});
});
