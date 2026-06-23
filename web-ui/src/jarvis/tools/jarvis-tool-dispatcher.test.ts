import { describe, expect, it, vi } from "vitest";

import type { JarvisBoardSnapshot } from "../context/build-board-context";
import type { JarvisRealtimeToolCall } from "../realtime/jarvis-realtime-transport";
import type { JarvisBoardActions, JarvisToolContext } from "./jarvis-tool-context";
import { createJarvisToolDispatcher } from "./jarvis-tool-dispatcher";

function buildSnapshot(): JarvisBoardSnapshot {
	return {
		board: {
			columns: [
				{ id: "backlog", title: "Backlog", cards: [] },
				{
					id: "in_progress",
					title: "In Progress",
					cards: [
						{
							id: "task-running",
							title: "Wire up the parser",
							prompt: "Wire up the parser",
							startInPlanMode: false,
							baseRef: "main",
							createdAt: 0,
							updatedAt: 0,
						},
					],
				},
				{
					id: "review",
					title: "Review",
					cards: [
						{
							id: "task-1",
							title: "Add healthcheck endpoint",
							prompt: "Add a healthcheck endpoint",
							startInPlanMode: false,
							baseRef: "main",
							createdAt: 1,
							updatedAt: 1,
						},
					],
				},
				{ id: "trash", title: "Trash", cards: [] },
			],
			dependencies: [],
		},
		sessions: {
			"task-running": {
				taskId: "task-running",
				state: "running",
			} as JarvisBoardSnapshot["sessions"][string],
		},
	};
}

function buildActions(): JarvisBoardActions {
	return {
		createTask: vi.fn(async () => ({ taskId: "new-task", title: "New task" })),
		startTask: vi.fn(async () => undefined),
		moveTask: vi.fn(async () => undefined),
		markTaskDone: vi.fn(async () => undefined),
		stopTask: vi.fn(async () => undefined),
		deleteTask: vi.fn(async () => undefined),
		linkTasks: vi.fn(async () => undefined),
		unlinkTasks: vi.fn(async () => undefined),
		sendAgentMessage: vi.fn(async () => undefined),
	};
}

function buildContext(actions: JarvisBoardActions, allowDestructiveActions: boolean): JarvisToolContext {
	const snapshot = buildSnapshot();
	return {
		workspaceId: "ws-1",
		allowDestructiveActions,
		actions,
		reads: {
			getBoardSnapshot: () => snapshot,
			getTaskActivity: async (taskId) => ({ taskId, state: "idle", health: null, messages: [] }),
		},
	};
}

function buildTransport() {
	const sendToolResult = vi.fn();
	const requestResponse = vi.fn();
	return { transport: { sendToolResult, requestResponse }, sendToolResult, requestResponse };
}

function call(name: string, args: Record<string, unknown>): JarvisRealtimeToolCall {
	return { id: `call-${name}`, name, args };
}

describe("jarvis-tool-dispatcher", () => {
	it("runs a safe tool, returns the result, and asks the model to respond", async () => {
		const { transport, sendToolResult, requestResponse } = buildTransport();
		const actions = buildActions();
		const dispatcher = createJarvisToolDispatcher({ transport });

		const row = await dispatcher.dispatch(call("start_task", { taskId: "task-1" }), buildContext(actions, false));

		expect(actions.startTask).toHaveBeenCalledWith("task-1");
		expect(row.status).toBe("executed");
		expect(sendToolResult).toHaveBeenCalledTimes(1);
		expect(requestResponse).toHaveBeenCalledTimes(1);
		const result = sendToolResult.mock.calls[0]?.[0];
		expect(result).toMatchObject({ name: "start_task", response: { ok: true, taskId: "task-1" } });
	});

	it("hard-refuses a destructive tool when destructive actions are disabled", async () => {
		const { transport, sendToolResult } = buildTransport();
		const actions = buildActions();
		const dispatcher = createJarvisToolDispatcher({ transport });

		const row = await dispatcher.dispatch(call("mark_task_done", { taskId: "task-1" }), buildContext(actions, false));

		expect(row.status).toBe("refused");
		expect(actions.markTaskDone).not.toHaveBeenCalled();
		expect(sendToolResult.mock.calls[0]?.[0]?.response).toMatchObject({ refused: true });
	});

	it("requires propose → confirm for a destructive tool even when enabled", async () => {
		const { transport, sendToolResult } = buildTransport();
		const actions = buildActions();
		const dispatcher = createJarvisToolDispatcher({ transport });
		const context = buildContext(actions, true);

		// First call is only a proposal — no side effect.
		const proposed = await dispatcher.dispatch(call("mark_task_done", { taskId: "task-1" }), context);
		expect(proposed.status).toBe("proposed");
		expect(actions.markTaskDone).not.toHaveBeenCalled();
		expect(sendToolResult.mock.calls[0]?.[0]?.response).toMatchObject({ awaitingConfirmation: true });

		// Second call for the same id is the confirmation — now it runs.
		const executed = await dispatcher.dispatch(call("mark_task_done", { taskId: "task-1" }), context);
		expect(executed.status).toBe("executed");
		expect(actions.markTaskDone).toHaveBeenCalledTimes(1);
		expect(actions.markTaskDone).toHaveBeenCalledWith("task-1", "review");
	});

	it("hard-refuses stop_task when destructive actions are disabled", async () => {
		const { transport, sendToolResult } = buildTransport();
		const actions = buildActions();
		const dispatcher = createJarvisToolDispatcher({ transport });

		const row = await dispatcher.dispatch(
			call("stop_task", { taskId: "task-running" }),
			buildContext(actions, false),
		);

		expect(row.status).toBe("refused");
		expect(actions.stopTask).not.toHaveBeenCalled();
		expect(sendToolResult.mock.calls[0]?.[0]?.response).toMatchObject({ refused: true });
	});

	it("requires propose → confirm for stop_task, then stops the running agent", async () => {
		const { transport } = buildTransport();
		const actions = buildActions();
		const dispatcher = createJarvisToolDispatcher({ transport });
		const context = buildContext(actions, true);

		// First call only proposes — the agent keeps running.
		const proposed = await dispatcher.dispatch(call("stop_task", { taskId: "task-running" }), context);
		expect(proposed.status).toBe("proposed");
		expect(actions.stopTask).not.toHaveBeenCalled();

		// Second call confirms — now it actually stops.
		const executed = await dispatcher.dispatch(call("stop_task", { taskId: "task-running" }), context);
		expect(executed.status).toBe("executed");
		expect(actions.stopTask).toHaveBeenCalledTimes(1);
		expect(actions.stopTask).toHaveBeenCalledWith("task-running");
	});

	it("errors (without stopping) when a confirmed stop_task targets a task with no running agent", async () => {
		const { transport } = buildTransport();
		const actions = buildActions();
		const dispatcher = createJarvisToolDispatcher({ transport });
		const context = buildContext(actions, true);

		// task-1 exists (review) but has no live session, so the confirm must error.
		await dispatcher.dispatch(call("stop_task", { taskId: "task-1" }), context);
		const row = await dispatcher.dispatch(call("stop_task", { taskId: "task-1" }), context);

		expect(row.status).toBe("error");
		expect(actions.stopTask).not.toHaveBeenCalled();
	});

	it("does not let a confirm for a different id execute on its own", async () => {
		const { transport } = buildTransport();
		const actions = buildActions();
		const dispatcher = createJarvisToolDispatcher({ transport });
		const context = buildContext(actions, true);

		// Propose task-1, then 'confirm' a different task — that is a fresh proposal.
		await dispatcher.dispatch(call("mark_task_done", { taskId: "task-1" }), context);
		const row = await dispatcher.dispatch(call("mark_task_done", { taskId: "task-other" }), context);

		expect(row.status).toBe("proposed");
		expect(actions.markTaskDone).not.toHaveBeenCalled();
	});

	it("expires a proposal so a stale confirm becomes a new proposal", async () => {
		const { transport } = buildTransport();
		const actions = buildActions();
		let clock = 1_000;
		const dispatcher = createJarvisToolDispatcher({
			transport,
			now: () => clock,
			proposalTtlMs: 5_000,
		});
		const context = buildContext(actions, true);

		await dispatcher.dispatch(call("mark_task_done", { taskId: "task-1" }), context);
		clock += 6_000; // past the TTL
		const row = await dispatcher.dispatch(call("mark_task_done", { taskId: "task-1" }), context);

		expect(row.status).toBe("proposed");
		expect(actions.markTaskDone).not.toHaveBeenCalled();
	});

	it("returns an error row for an unknown tool", async () => {
		const { transport, sendToolResult } = buildTransport();
		const dispatcher = createJarvisToolDispatcher({ transport });

		const row = await dispatcher.dispatch(call("nuke_everything", {}), buildContext(buildActions(), true));

		expect(row.status).toBe("error");
		expect(sendToolResult.mock.calls[0]?.[0]?.response).toMatchObject({ ok: false });
	});

	it("surfaces a handler argument error back to the model", async () => {
		const { transport, sendToolResult } = buildTransport();
		const dispatcher = createJarvisToolDispatcher({ transport });

		const row = await dispatcher.dispatch(call("start_task", {}), buildContext(buildActions(), true));

		expect(row.status).toBe("error");
		expect(sendToolResult.mock.calls[0]?.[0]?.response?.ok).toBe(false);
	});
});
