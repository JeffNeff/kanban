import { describe, expect, it } from "vitest";

import type {
	RuntimeReviewEscalation,
	RuntimeTaskHookActivity,
	RuntimeTaskSessionHealth,
	RuntimeTaskSessionSummary,
} from "@/runtime/types";
import type { BoardCard, BoardColumn, BoardColumnId, BoardData, BoardThread } from "@/types/board";
import { buildBoardContext, type JarvisBoardSnapshot } from "./build-board-context";

function card(id: string, title: string, threadId?: string): BoardCard {
	return { id, title, prompt: title, startInPlanMode: false, baseRef: "main", createdAt: 0, updatedAt: 0, threadId };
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

function health(status: RuntimeTaskSessionHealth["status"]): RuntimeTaskSessionHealth {
	return { status, lastError: null, lastErrorAt: null, lastActivityAt: null, checkedAt: 0 };
}

function escalation(taskId: string, threadId: string): RuntimeReviewEscalation {
	return {
		taskId,
		threadId,
		workspaceId: "ws-1",
		severity: "concern",
		summary: "Needs a closer look.",
		points: [],
		suggestedAction: "user_review",
		raisedAt: 0,
	};
}

const QA_PERSONA: NonNullable<BoardThread["persona"]> = {
	key: "qa",
	title: "QA & Test Engineering",
	tagline: "Verification-first: repro, cover, regress.",
	icon: "FlaskConical",
	colorToken: "status-green",
	color: "#3FB950",
};

const DEVOPS_PERSONA: NonNullable<BoardThread["persona"]> = {
	key: "devops",
	title: "DevOps & Infrastructure",
	tagline: "Infra-as-code, CI/CD, safe rollout.",
	icon: "Server",
	colorToken: "status-blue",
	color: "#4C9AFF",
};

function findTask(context: ReturnType<typeof buildBoardContext>, columnName: string, id: string) {
	return context.columns.find((entry) => entry.column === columnName)?.tasks.find((task) => task.id === id);
}

function findLane(context: ReturnType<typeof buildBoardContext>, threadId: string) {
	return context.lanes.find((lane) => lane.threadId === threadId);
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

describe("buildBoardContext lanes", () => {
	// Two sprint lanes: a noisy QA lane (a stuck + a running task + an escalation) and
	// an idle DevOps lane (a single backlog card, no live work). Plus the review/merge
	// lane, which the lanes digest excludes.
	const board: BoardData = {
		columns: [
			column("backlog", [card("devops-1", "Provision staging", "devops-lane")]),
			column("in_progress", [
				card("qa-1", "Reproduce flaky test", "qa-lane"),
				card("qa-2", "Cover edge cases", "qa-lane"),
			]),
			column("review", [card("qa-rv", "Fix the nav bug", "qa-lane")]),
			column("trash", []),
		],
		dependencies: [],
		threads: [
			{ id: "review-merge", name: "Review / Merge", role: "review_merge", color: "#D4A72C", order: 0 },
			{
				id: "qa-lane",
				name: "Hardening Crew",
				role: "sprint",
				color: "#3FB950",
				order: 1,
				personaKey: "qa",
				persona: QA_PERSONA,
			},
			{
				id: "devops-lane",
				name: "Platform",
				role: "sprint",
				color: "#4C9AFF",
				order: 2,
				personaKey: "devops",
				persona: DEVOPS_PERSONA,
			},
		],
	};
	const snapshot: JarvisBoardSnapshot = {
		board,
		sessions: {
			"qa-1": summary({ taskId: "qa-1", state: "running", health: health("stuck") }),
			"qa-2": summary({ taskId: "qa-2", state: "running", health: health("healthy") }),
		},
		escalations: { "qa-rv": escalation("qa-rv", "qa-lane") },
	};

	it("attaches the compact persona to each sprint lane", () => {
		const context = buildBoardContext(snapshot);

		expect(findLane(context, "qa-lane")?.persona).toEqual({
			key: "qa",
			title: "QA & Test Engineering",
			tagline: "Verification-first: repro, cover, regress.",
		});
		expect(findLane(context, "devops-lane")?.persona).toEqual({
			key: "devops",
			title: "DevOps & Infrastructure",
			tagline: "Infra-as-code, CI/CD, safe rollout.",
		});
	});

	it("emits a health rollup for a lane with attention items, attributing the escalation to its origin lane", () => {
		const context = buildBoardContext(snapshot);

		// Two running tasks (one of them stuck), plus a review escalation that retains
		// its origin (qa-lane) even though the card sits in the global review column.
		expect(findLane(context, "qa-lane")?.health).toEqual({
			running: 2,
			stuck: 1,
			apiError: 0,
			rateLimited: 0,
			escalated: 1,
		});
	});

	it("omits health for a fully healthy/idle lane", () => {
		const context = buildBoardContext(snapshot);

		// The DevOps lane has only a backlog card and no live work — nothing to surface.
		expect(findLane(context, "devops-lane")?.health).toBeUndefined();
	});
});
