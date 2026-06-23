import { describe, expect, it, vi } from "vitest";

import { buildBoardContext, type JarvisBoardSnapshot } from "../context/build-board-context";
import type { JarvisBoardActions, JarvisToolContext } from "./jarvis-tool-context";
import {
	getJarvisToolDefinition,
	JARVIS_TOOL_DEFINITIONS,
	toRealtimeFunctionDeclarations,
} from "./jarvis-tool-registry";

function snapshot(): JarvisBoardSnapshot {
	return {
		board: {
			columns: [
				{
					id: "in_progress",
					title: "In Progress",
					cards: [
						{
							id: "a",
							title: "Task A",
							prompt: "do a",
							startInPlanMode: false,
							baseRef: "main",
							createdAt: 1,
							updatedAt: 1,
						},
					],
				},
				{
					id: "review",
					title: "Review",
					cards: [
						{
							id: "b",
							title: "Task B",
							prompt: "do b",
							startInPlanMode: false,
							baseRef: "main",
							createdAt: 2,
							updatedAt: 2,
						},
					],
				},
			],
			dependencies: [{ id: "dep-1", fromTaskId: "a", toTaskId: "b", createdAt: 3 }],
		},
		sessions: {
			a: {
				taskId: "a",
				state: "running",
				health: { status: "stuck", lastError: null, lastErrorAt: null, lastActivityAt: null, checkedAt: 0 },
			} as JarvisBoardSnapshot["sessions"][string],
		},
	};
}

function context(actions: Partial<JarvisBoardActions> = {}): JarvisToolContext {
	const board = snapshot();
	return {
		workspaceId: "ws",
		allowDestructiveActions: true,
		reads: {
			getBoardSnapshot: () => board,
			getTaskActivity: async (taskId) => ({ taskId, state: "idle", health: null, messages: [] }),
		},
		actions: {
			createTask: vi.fn(async () => ({ taskId: "c", title: "Task C" })),
			startTask: vi.fn(async () => undefined),
			moveTask: vi.fn(async () => undefined),
			markTaskDone: vi.fn(async () => undefined),
			linkTasks: vi.fn(async () => undefined),
			unlinkTasks: vi.fn(async () => undefined),
			sendAgentMessage: vi.fn(async () => undefined),
			...actions,
		},
	};
}

describe("jarvis-tool-registry", () => {
	it("classifies only mark_task_done as destructive", () => {
		const destructive = JARVIS_TOOL_DEFINITIONS.filter((tool) => tool.classification === "destructive").map(
			(tool) => tool.name,
		);
		expect(destructive).toEqual(["mark_task_done"]);
	});

	it("advertises one declaration per tool", () => {
		expect(toRealtimeFunctionDeclarations()).toHaveLength(JARVIS_TOOL_DEFINITIONS.length);
	});

	it("creates a task via the injected action", async () => {
		const ctx = context();
		const definition = getJarvisToolDefinition("create_task");
		const result = await definition?.handler({ prompt: "Add a thing" }, ctx);
		expect(ctx.actions.createTask).toHaveBeenCalledWith({
			prompt: "Add a thing",
			title: undefined,
			startInPlanMode: undefined,
		});
		expect(result).toMatchObject({ ok: true, taskId: "c" });
	});

	it("rejects moving a task to trash via move_task", async () => {
		const definition = getJarvisToolDefinition("move_task");
		await expect(definition?.handler({ taskId: "a", column: "trash" }, context())).rejects.toThrow();
	});

	it("resolves a dependency id when unlinking", async () => {
		const ctx = context();
		const definition = getJarvisToolDefinition("unlink_tasks");
		await definition?.handler({ blockerTaskId: "a", blockedTaskId: "b" }, ctx);
		expect(ctx.actions.unlinkTasks).toHaveBeenCalledWith("dep-1");
	});

	it("builds a compact board context with column-derived status, unhealthy health, and edges", () => {
		const context = buildBoardContext(snapshot());
		const inProgress = context.columns.find((column) => column.column === "in_progress");
		expect(inProgress?.tasks[0]).toMatchObject({ id: "a", status: "running", health: "stuck" });
		const review = context.columns.find((column) => column.column === "review");
		// A review task surfaces "awaiting_review" from its column; healthy/no session → no health field.
		expect(review?.tasks[0]).toEqual({ id: "b", title: "Task B", status: "awaiting_review" });
		expect(context.dependencies).toEqual([{ blocker: "a", blocked: "b" }]);
	});
});
