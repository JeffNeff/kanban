import { describe, expect, it } from "vitest";
import type { RuntimeReviewEscalation, RuntimeTaskSessionSummary } from "@/runtime/types";
import {
	type LaneRollupCard,
	type LaneRollupThread,
	type LaneStatus,
	type LaneStatusMap,
	rollupAllLaneHealth,
	rollupLaneHealth,
} from "@/state/lane-health";
import type { BoardColumnId } from "@/types";

function lane(map: LaneStatusMap, threadId: string): LaneStatus {
	const status = map[threadId];
	if (!status) {
		throw new Error(`expected a lane status for "${threadId}"`);
	}
	return status;
}

function rollupCard(taskId: string, threadId: string, columnId: BoardColumnId): LaneRollupCard {
	return { taskId, threadId, columnId };
}

function session(
	taskId: string,
	state: RuntimeTaskSessionSummary["state"],
	health?: RuntimeTaskSessionSummary["health"],
): RuntimeTaskSessionSummary {
	return {
		taskId,
		state,
		agentId: "cline",
		workspacePath: "/tmp/worktree",
		pid: null,
		startedAt: 1,
		updatedAt: 1,
		lastOutputAt: 1,
		reviewReason: null,
		exitCode: null,
		lastHookAt: 1,
		latestHookActivity: null,
		latestTurnCheckpoint: null,
		previousTurnCheckpoint: null,
		health: health ?? null,
	};
}

function health(
	status: NonNullable<RuntimeTaskSessionSummary["health"]>["status"],
): RuntimeTaskSessionSummary["health"] {
	return {
		status,
		lastError: null,
		lastErrorAt: null,
		lastActivityAt: 1,
		checkedAt: 2,
	};
}

function escalation(taskId: string, threadId: string): RuntimeReviewEscalation {
	return {
		taskId,
		severity: "blocker",
		summary: `escalation for ${taskId}`,
		points: [],
		suggestedAction: "user_review",
		threadId,
		workspaceId: "workspace-1",
		raisedAt: 1,
	};
}

describe("rollupLaneHealth", () => {
	it("counts running / health / ready-for-review for a single lane", () => {
		const cards: LaneRollupCard[] = [
			rollupCard("running-1", "qa", "in_progress"),
			rollupCard("api-1", "qa", "in_progress"),
			rollupCard("stuck-1", "qa", "in_progress"),
			rollupCard("rate-1", "qa", "in_progress"),
			rollupCard("review-1", "qa", "review"),
			// Belongs to another lane — must not leak into the qa rollup.
			rollupCard("other-running", "devops", "in_progress"),
		];
		const sessions = {
			"running-1": session("running-1", "running"),
			"api-1": session("api-1", "running", health("api_error")),
			"stuck-1": session("stuck-1", "running", health("stuck")),
			"rate-1": session("rate-1", "running", health("rate_limited")),
			"other-running": session("other-running", "running"),
		};

		const status = rollupLaneHealth("qa", sessions, {}, cards);

		expect(status.threadId).toBe("qa");
		expect(status.inProgress).toBe(4);
		// running counts in-progress sessions in the "running" state (all four here).
		expect(status.running).toBe(4);
		expect(status.apiError).toBe(1);
		expect(status.stuck).toBe(1);
		expect(status.rateLimited).toBe(1);
		expect(status.readyForReview).toBe(1);
		// unhealthy excludes rate-limited (auto-retried, not a human concern).
		expect(status.unhealthy).toBe(2);
		expect(status.attention).toBe(true);
	});

	it("does not flag attention for a healthy or purely rate-limited lane", () => {
		const cards: LaneRollupCard[] = [
			rollupCard("ok-1", "docs", "in_progress"),
			rollupCard("rate-1", "docs", "in_progress"),
		];
		const sessions = {
			"ok-1": session("ok-1", "running"),
			"rate-1": session("rate-1", "running", health("rate_limited")),
		};

		const status = rollupLaneHealth("docs", sessions, {}, cards);

		expect(status.rateLimited).toBe(1);
		expect(status.unhealthy).toBe(0);
		expect(status.attention).toBe(false);
	});

	it("attributes an escalation to a review card's ORIGIN lane", () => {
		// The card sits in the global review column but keeps its origin sprint lane.
		const cards: LaneRollupCard[] = [rollupCard("task-1", "compliance", "review")];

		const status = rollupLaneHealth("compliance", {}, { "task-1": escalation("task-1", "compliance") }, cards);

		expect(status.escalated).toBe(1);
		expect(status.readyForReview).toBe(1);
		expect(status.attention).toBe(true);
	});
});

describe("rollupAllLaneHealth", () => {
	const threads: LaneRollupThread[] = [
		{ id: "review-merge", role: "review_merge" },
		{ id: "qa", role: "sprint" },
		{ id: "devops", role: "sprint" },
	];

	it("attributes per-lane counts and aggregates all escalations onto the review/merge lane", () => {
		const cards: LaneRollupCard[] = [
			rollupCard("qa-run", "qa", "in_progress"),
			rollupCard("qa-review", "qa", "review"),
			rollupCard("devops-stuck", "devops", "in_progress"),
		];
		const sessions = {
			"qa-run": session("qa-run", "running"),
			"devops-stuck": session("devops-stuck", "running", health("stuck")),
		};
		const escalations = {
			"qa-review": escalation("qa-review", "qa"),
			"devops-stuck": escalation("devops-stuck", "devops"),
		};

		const map = rollupAllLaneHealth(threads, sessions, escalations, cards);

		// Each escalation attributes to its origin sprint lane.
		expect(lane(map, "qa").escalated).toBe(1);
		expect(lane(map, "qa").running).toBe(1);
		expect(lane(map, "qa").readyForReview).toBe(1);
		expect(lane(map, "devops").escalated).toBe(1);
		expect(lane(map, "devops").stuck).toBe(1);
		expect(lane(map, "devops").attention).toBe(true);
		// The review/merge lane carries the AGGREGATE escalation count.
		expect(lane(map, "review-merge").escalated).toBe(2);
		expect(lane(map, "review-merge").attention).toBe(true);
	});

	it("produces a zeroed status for an idle lane", () => {
		const map = rollupAllLaneHealth(threads, {}, {}, []);
		expect(lane(map, "qa")).toEqual({
			threadId: "qa",
			running: 0,
			inProgress: 0,
			apiError: 0,
			stuck: 0,
			rateLimited: 0,
			unhealthy: 0,
			escalated: 0,
			readyForReview: 0,
			attention: false,
		});
		expect(lane(map, "review-merge").escalated).toBe(0);
	});
});
