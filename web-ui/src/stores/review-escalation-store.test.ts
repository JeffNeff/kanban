import { afterEach, describe, expect, it } from "vitest";

import type { RuntimeReviewEscalation } from "@/runtime/types";
import {
	applyReviewEscalation,
	clearReviewEscalation,
	getEscalatedTaskIds,
	getLatestReviewEscalation,
	reconcileReviewEscalations,
	resetReviewEscalationStore,
} from "@/stores/review-escalation-store";

function escalation(taskId: string): RuntimeReviewEscalation {
	return {
		taskId,
		severity: "blocker",
		summary: `flag ${taskId}`,
		points: [],
		suggestedAction: "rework",
		threadId: "review-merge",
		workspaceId: "workspace-1",
		raisedAt: 0,
	};
}

afterEach(() => {
	resetReviewEscalationStore();
});

describe("review-escalation-store", () => {
	it("records escalations and tracks the latest", () => {
		applyReviewEscalation(escalation("task-1"));
		applyReviewEscalation(escalation("task-2"));
		expect(getEscalatedTaskIds().sort()).toEqual(["task-1", "task-2"]);
		expect(getLatestReviewEscalation()?.taskId).toBe("task-2");
	});

	it("clears an escalation by task id", () => {
		applyReviewEscalation(escalation("task-1"));
		clearReviewEscalation("task-1");
		expect(getEscalatedTaskIds()).toEqual([]);
		expect(getLatestReviewEscalation()).toBeNull();
	});

	it("reconciles escalations against the active review task ids", () => {
		applyReviewEscalation(escalation("task-1"));
		applyReviewEscalation(escalation("task-2"));
		reconcileReviewEscalations(["task-2"]);
		expect(getEscalatedTaskIds()).toEqual(["task-2"]);
	});
});
