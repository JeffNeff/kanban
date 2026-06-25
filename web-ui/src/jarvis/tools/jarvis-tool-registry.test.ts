import { JARVIS_TOOL_NAMES } from "@runtime-jarvis-tool-policy";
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
			threads: [],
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
			stopTask: vi.fn(async () => undefined),
			deleteTask: vi.fn(async () => undefined),
			linkTasks: vi.fn(async () => undefined),
			unlinkTasks: vi.fn(async () => undefined),
			sendAgentMessage: vi.fn(async () => undefined),
			askKanbanAgent: vi.fn(async () => ({ reply: "On it.", timedOut: false })),
			listThreads: vi.fn(() => []),
			askThreadAgent: vi.fn(async () => ({ reply: "On it.", timedOut: false })),
			reviewMergeTask: vi.fn(async () => undefined),
			approveMerge: vi.fn(async () => undefined),
			...actions,
		},
	};
}

describe("jarvis-tool-registry", () => {
	it("classifies the destructive board mutations (done / stop / delete) as destructive", () => {
		const destructive = JARVIS_TOOL_DEFINITIONS.filter((tool) => tool.classification === "destructive").map(
			(tool) => tool.name,
		);
		expect(new Set(destructive)).toEqual(new Set(["mark_task_done", "stop_task", "delete_task", "approve_merge"]));
	});

	it("advertises one declaration per tool", () => {
		expect(toRealtimeFunctionDeclarations()).toHaveLength(JARVIS_TOOL_DEFINITIONS.length);
	});

	it("keeps policy and registry consistent: every policy tool has a handler and there are no orphan handlers", () => {
		const policyNames = [...JARVIS_TOOL_NAMES].sort();
		const registryNames = JARVIS_TOOL_DEFINITIONS.map((tool) => tool.name).sort();
		expect(registryNames).toEqual(policyNames);
		// Each declared tool must also be resolvable by name through the dispatcher seam.
		for (const name of JARVIS_TOOL_NAMES) {
			expect(getJarvisToolDefinition(name)).toBeDefined();
		}
	});

	it("stops a running task's agent via the injected action", async () => {
		const ctx = context();
		const definition = getJarvisToolDefinition("stop_task");
		const result = await definition?.handler({ taskId: "a" }, ctx);
		expect(ctx.actions.stopTask).toHaveBeenCalledWith("a");
		expect(result).toMatchObject({ ok: true, taskId: "a", stoppedFromState: "running" });
	});

	it("refuses to stop a task that has no running agent", async () => {
		const ctx = context();
		const definition = getJarvisToolDefinition("stop_task");
		// Task "b" exists (review) but has no live session.
		await expect(definition?.handler({ taskId: "b" }, ctx)).rejects.toThrow();
		expect(ctx.actions.stopTask).not.toHaveBeenCalled();
	});

	it("deletes an existing task via the injected action", async () => {
		const ctx = context();
		const definition = getJarvisToolDefinition("delete_task");
		const result = await definition?.handler({ taskId: "b" }, ctx);
		expect(ctx.actions.deleteTask).toHaveBeenCalledWith("b");
		expect(result).toMatchObject({ ok: true, taskId: "b" });
	});

	it("refuses to delete a task that does not exist", async () => {
		const ctx = context();
		const definition = getJarvisToolDefinition("delete_task");
		await expect(definition?.handler({ taskId: "missing" }, ctx)).rejects.toThrow();
		expect(ctx.actions.deleteTask).not.toHaveBeenCalled();
	});

	it("ask_kanban_agent routes the message to the home agent and relays its reply", async () => {
		const ctx = context();
		const definition = getJarvisToolDefinition("ask_kanban_agent");
		const result = await definition?.handler({ message: "How many tasks are blocked?" }, ctx);
		expect(ctx.actions.askKanbanAgent).toHaveBeenCalledWith("How many tasks are blocked?");
		expect(result).toEqual({ ok: true, reply: "On it." });
	});

	it("ask_kanban_agent surfaces a timeout so Jarvis can tell the user", async () => {
		const ctx = context({ askKanbanAgent: vi.fn(async () => ({ reply: null, timedOut: true })) });
		const definition = getJarvisToolDefinition("ask_kanban_agent");
		const result = await definition?.handler({ message: "Refactor the parser" }, ctx);
		expect(result).toMatchObject({ ok: true, timedOut: true, reply: null });
	});

	it("ask_kanban_agent rejects an empty message", async () => {
		const ctx = context();
		const definition = getJarvisToolDefinition("ask_kanban_agent");
		await expect(definition?.handler({ message: "   " }, ctx)).rejects.toThrow();
		expect(ctx.actions.askKanbanAgent).not.toHaveBeenCalled();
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

	it("ask_thread_agent routes to the review/merge agent", async () => {
		const ctx = context({ askThreadAgent: vi.fn(async () => ({ reply: "merged", timedOut: false })) });
		const definition = getJarvisToolDefinition("ask_thread_agent");
		const result = await definition?.handler({ thread: "review_merge", message: "status?" }, ctx);
		expect(ctx.actions.askThreadAgent).toHaveBeenCalledWith({ role: "review_merge" }, "status?");
		expect(result).toEqual({ ok: true, reply: "merged" });
	});

	it("ask_thread_agent routes to a sprint lane by id when known, else by name", async () => {
		const askThreadAgent = vi.fn(async () => ({ reply: "ok", timedOut: false }));
		const listThreads = vi.fn(() => [{ threadId: "sprint-b", name: "Sprint B", role: "sprint" as const }]);
		const ctx = context({ askThreadAgent, listThreads });
		const definition = getJarvisToolDefinition("ask_thread_agent");
		await definition?.handler({ thread: "sprint-b", message: "go" }, ctx);
		expect(askThreadAgent).toHaveBeenCalledWith({ threadId: "sprint-b" }, "go");
		await definition?.handler({ thread: "Alpha", message: "go" }, ctx);
		expect(askThreadAgent).toHaveBeenCalledWith({ sprintName: "Alpha" }, "go");
	});

	it("classifies review_merge_task as a safe routing tool", () => {
		const definition = getJarvisToolDefinition("review_merge_task");
		expect(definition?.classification).toBe("safe");
	});

	it("review_merge_task routes a review task to the review/merge agent", async () => {
		const ctx = context();
		const definition = getJarvisToolDefinition("review_merge_task");
		// Task "b" is in the review column in the shared snapshot.
		const result = await definition?.handler({ taskId: "b" }, ctx);
		expect(ctx.actions.reviewMergeTask).toHaveBeenCalledWith("b");
		expect(result).toMatchObject({ ok: true, taskId: "b" });
	});

	it("review_merge_task refuses a task that is not in review", async () => {
		const ctx = context();
		const definition = getJarvisToolDefinition("review_merge_task");
		// Task "a" exists but is in_progress, not review.
		await expect(definition?.handler({ taskId: "a" }, ctx)).rejects.toThrow();
		expect(ctx.actions.reviewMergeTask).not.toHaveBeenCalled();
	});

	it("approve_merge calls the injected approve action", async () => {
		const ctx = context();
		const definition = getJarvisToolDefinition("approve_merge");
		const result = await definition?.handler({ taskId: "b" }, ctx);
		expect(ctx.actions.approveMerge).toHaveBeenCalledWith("b");
		expect(result).toMatchObject({ ok: true, taskId: "b" });
	});

	it("builds lanes, the review queue, and escalations in the board context", () => {
		const buildCard = (id: string, threadId: string) => ({
			id,
			title: `Task ${id}`,
			prompt: id,
			startInPlanMode: false,
			baseRef: "main",
			threadId,
			createdAt: 0,
			updatedAt: 0,
		});
		const result = buildBoardContext({
			board: {
				columns: [
					{ id: "backlog", title: "Backlog", cards: [buildCard("t1", "sprint-default")] },
					{ id: "in_progress", title: "In Progress", cards: [] },
					{ id: "review", title: "Review", cards: [buildCard("t2", "sprint-default")] },
					{ id: "trash", title: "Done", cards: [] },
				],
				dependencies: [],
				threads: [
					{ id: "review-merge", name: "Review / Merge", role: "review_merge", color: "#D4A72C", order: 0 },
					{ id: "sprint-default", name: "Default Sprint", role: "sprint", color: "#4C9AFF", order: 1 },
				],
			},
			sessions: {},
			escalations: {
				t2: {
					taskId: "t2",
					severity: "blocker",
					summary: "Breaks the build.",
					points: [],
					suggestedAction: "rework",
					threadId: "review-merge",
					workspaceId: "ws-1",
					raisedAt: 0,
				},
			},
		});
		// The review card t2 retains its origin lane (sprint-default), so the escalation
		// rolls up to that lane's health even though it sits in the global review column.
		expect(result.lanes).toEqual([
			{
				threadId: "sprint-default",
				name: "Default Sprint",
				role: "sprint",
				backlog: 1,
				inProgress: 0,
				review: 1,
				health: { running: 0, stuck: 0, apiError: 0, rateLimited: 0, escalated: 1 },
			},
		]);
		expect(result.reviewQueue).toEqual([{ id: "t2", title: "Task t2", lane: "Default Sprint", escalated: true }]);
		expect(result.escalations).toEqual([
			{ taskId: "t2", severity: "blocker", summary: "Breaks the build.", suggestedAction: "rework" },
		]);
	});
});
