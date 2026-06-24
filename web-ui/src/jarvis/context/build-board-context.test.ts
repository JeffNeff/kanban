import { describe, expect, it } from "vitest";

import type { RuntimeTaskHookActivity, RuntimeTaskSessionSummary } from "@/runtime/types";
import type { BoardCard, BoardColumn, BoardColumnId, BoardData } from "@/types/board";
import { buildBoardContext, type JarvisBoardSnapshot } from "./build-board-context";

function card(id: string, title: string): BoardCard {
	return { id, title, prompt: title, startInPlanMode: false, baseRef: "main", createdAt: 0, updatedAt: 0 };
}

function column(id: BoardColumnId, cards: BoardCard[]): BoardColumn {
	return { id, title: id, cards };
}

function hookActivity(overrides: Partial<RuntimeTaskHookActivity>): RuntimeTaskHookActivity {
	return {
		activityText: null,
		toolName: null,
		toolInputSummary: null,
		finalMessage: null,
		hookEventName: null,
		notificationType: null,
		source: null,
		...overrides,
	};
}

function summary(overrides: Partial<RuntimeTaskSessionSummary>): RuntimeTaskSessionSummary {
	return {
		taskId: "task-1",
		state: "running",
		agentId: "claude",
		workspacePath: null,
		pid: null,
		startedAt: null,
		updatedAt: 0,
		lastOutputAt: null,
		reviewReason: null,
		exitCode: null,
		lastHookAt: null,
		latestHookActivity: null,
		latestTurnCheckpoint: null,
		previousTurnCheckpoint: null,
		recovery: null,
		...overrides,
	};
}

function findTask(context: ReturnType<typeof buildBoardContext>, columnName: string, id: string) {
	return context.columns.find((entry) => entry.column === columnName)?.tasks.find((task) => task.id === id);
}

describe("buildBoardContext activity", () => {
	it("surfaces latest hook activity for active tasks only", () => {
		const board: BoardData = {
			columns: [
				column("in_progress", [card("active-1", "Active task")]),
				// The "trash" column is labeled "done" in the digest.
				column("trash", [card("done-1", "Done task")]),
			],
			dependencies: [],
			threads: [],
		};
		const snapshot: JarvisBoardSnapshot = {
			board,
			sessions: {
				"active-1": summary({
					taskId: "active-1",
					latestHookActivity: hookActivity({ activityText: "Editing the session manager" }),
				}),
				// A finished task can still carry a stale session summary; its activity
				// must NOT leak into the digest.
				"done-1": summary({
					taskId: "done-1",
					state: "idle",
					latestHookActivity: hookActivity({ finalMessage: "Finished long ago" }),
				}),
			},
		};

		const context = buildBoardContext(snapshot);

		expect(findTask(context, "in_progress", "active-1")?.activity).toBe("Editing the session manager");
		expect(findTask(context, "done", "done-1")?.activity).toBeUndefined();
	});
});
