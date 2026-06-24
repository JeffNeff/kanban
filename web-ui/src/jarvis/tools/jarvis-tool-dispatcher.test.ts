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
			threads: [],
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
		askKanbanAgent: vi.fn(async () => ({ reply: "ok", timedOut: false })),
		listThreads: vi.fn(() => []),
		askThreadAgent: vi.fn(async () => ({ reply: "ok", timedOut: false })),
		reviewMergeTask: vi.fn(async () => undefined),
		approveMerge: vi.fn(async () => undefined),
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

		const row = await dispatcher.dispatch(call("start_task", { taskId: "task-1" }), buildContext(actions, true));

		expect(actions.startTask).toHaveBeenCalledWith("task-1");
		expect(row.status).toBe("executed");
		expect(sendToolResult).toHaveBeenCalledTimes(1);
		expect(requestResponse).toHaveBeenCalledTimes(1);
		const result = sendToolResult.mock.calls[0]?.[0];
		expect(result).toMatchObject({ name: "start_task", response: { ok: true, taskId: "task-1" } });
	});

	it("hard-refuses a destructive tool when the kill switch is off", async () => {
		const { transport, sendToolResult } = buildTransport();
		const actions = buildActions();
		// Even with a (would-be) confirmation, the kill switch wins.
		const dispatcher = createJarvisToolDispatcher({ transport, consumeSpokenConfirmation: () => true });

		const row = await dispatcher.dispatch(call("mark_task_done", { taskId: "task-1" }), buildContext(actions, false));

		expect(row.status).toBe("refused");
		expect(actions.markTaskDone).not.toHaveBeenCalled();
		expect(sendToolResult.mock.calls[0]?.[0]?.response).toMatchObject({ refused: true });
	});

	it("blocks a destructive tool when there is no spoken confirmation", async () => {
		const { transport, sendToolResult } = buildTransport();
		const actions = buildActions();
		// Default: no confirmation available.
		const dispatcher = createJarvisToolDispatcher({ transport });

		const row = await dispatcher.dispatch(call("mark_task_done", { taskId: "task-1" }), buildContext(actions, true));

		expect(row.status).toBe("proposed");
		expect(actions.markTaskDone).not.toHaveBeenCalled();
		expect(sendToolResult.mock.calls[0]?.[0]?.response).toMatchObject({ awaitingConfirmation: true });
	});

	it("refuses approve_merge when the kill switch is off, and blocks it without a spoken confirmation", async () => {
		const offTransport = buildTransport();
		const offActions = buildActions();
		const offDispatcher = createJarvisToolDispatcher({
			transport: offTransport.transport,
			consumeSpokenConfirmation: () => true,
		});
		const refused = await offDispatcher.dispatch(
			call("approve_merge", { taskId: "task-1" }),
			buildContext(offActions, false),
		);
		expect(refused.status).toBe("refused");
		expect(offActions.approveMerge).not.toHaveBeenCalled();

		const unconfirmedTransport = buildTransport();
		const unconfirmedActions = buildActions();
		const unconfirmedDispatcher = createJarvisToolDispatcher({ transport: unconfirmedTransport.transport });
		const proposed = await unconfirmedDispatcher.dispatch(
			call("approve_merge", { taskId: "task-1" }),
			buildContext(unconfirmedActions, true),
		);
		expect(proposed.status).toBe("proposed");
		expect(unconfirmedActions.approveMerge).not.toHaveBeenCalled();

		const confirmedTransport = buildTransport();
		const confirmedActions = buildActions();
		const confirmedDispatcher = createJarvisToolDispatcher({
			transport: confirmedTransport.transport,
			consumeSpokenConfirmation: () => true,
		});
		const executed = await confirmedDispatcher.dispatch(
			call("approve_merge", { taskId: "task-1" }),
			buildContext(confirmedActions, true),
		);
		expect(executed.status).toBe("executed");
		expect(confirmedActions.approveMerge).toHaveBeenCalledWith("task-1");
	});

	it("runs a destructive tool once the user has spoken a confirmation", async () => {
		const { transport } = buildTransport();
		const actions = buildActions();
		const dispatcher = createJarvisToolDispatcher({ transport, consumeSpokenConfirmation: () => true });

		const row = await dispatcher.dispatch(call("mark_task_done", { taskId: "task-1" }), buildContext(actions, true));

		expect(row.status).toBe("executed");
		expect(actions.markTaskDone).toHaveBeenCalledTimes(1);
		expect(actions.markTaskDone).toHaveBeenCalledWith("task-1", "review");
	});

	it("consumes the confirmation exactly once — a second destructive call is blocked again", async () => {
		const { transport } = buildTransport();
		const actions = buildActions();
		// Single-use confirmation: true the first time, false after.
		let available = true;
		const dispatcher = createJarvisToolDispatcher({
			transport,
			consumeSpokenConfirmation: () => {
				const wasAvailable = available;
				available = false;
				return wasAvailable;
			},
		});
		const context = buildContext(actions, true);

		const first = await dispatcher.dispatch(call("delete_task", { taskId: "task-1" }), context);
		const second = await dispatcher.dispatch(call("delete_task", { taskId: "task-1" }), context);

		expect(first.status).toBe("executed");
		expect(second.status).toBe("proposed");
		expect(actions.deleteTask).toHaveBeenCalledTimes(1);
	});

	it("stops a running agent on a confirmed stop_task", async () => {
		const { transport } = buildTransport();
		const actions = buildActions();
		const dispatcher = createJarvisToolDispatcher({ transport, consumeSpokenConfirmation: () => true });

		const row = await dispatcher.dispatch(call("stop_task", { taskId: "task-running" }), buildContext(actions, true));

		expect(row.status).toBe("executed");
		expect(actions.stopTask).toHaveBeenCalledTimes(1);
		expect(actions.stopTask).toHaveBeenCalledWith("task-running");
	});

	it("errors (without stopping) when a confirmed stop_task targets a task with no running agent", async () => {
		const { transport } = buildTransport();
		const actions = buildActions();
		const dispatcher = createJarvisToolDispatcher({ transport, consumeSpokenConfirmation: () => true });

		// task-1 exists (review) but has no live session, so the confirmed call must error.
		const row = await dispatcher.dispatch(call("stop_task", { taskId: "task-1" }), buildContext(actions, true));

		expect(row.status).toBe("error");
		expect(actions.stopTask).not.toHaveBeenCalled();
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
