import type { RuntimeReviewEscalation, RuntimeTaskSessionSummary } from "@/runtime/types";
import type { BoardColumnId, BoardThreadRole } from "@/types";

// A per-lane rollup of the existing per-task signals (session state, the
// server-side health monitor's `summary.health.status`, and the review-escalation
// store). No new backend signal is introduced here — this is pure derivation, so
// the same helper backs both the board hook (`useLaneStatuses`) and the Jarvis
// board context (Phase 5). Keep this module framework-free (no React).
export interface LaneStatus {
	threadId: string;
	// In-progress cards whose session is actively running (drives the busy spinner).
	running: number;
	// In-progress cards in this lane (running or otherwise occupying the column).
	inProgress: number;
	// In-progress cards whose health monitor reported an API/agent error.
	apiError: number;
	// In-progress cards the health monitor flagged as stalled.
	stuck: number;
	// In-progress cards being auto-retried after a rate limit (transient; not
	// counted toward `attention` since recovery is automatic).
	rateLimited: number;
	// apiError + stuck — the unhealthy states that genuinely need a human.
	unhealthy: number;
	// Review escalations attributed to this lane (a review card keeps its ORIGIN
	// lane even though it sits in the global review column).
	escalated: number;
	// Cards from this lane currently awaiting review.
	readyForReview: number;
	// Whether the lane needs the user's attention (unhealthy or escalated).
	attention: boolean;
}

export type LaneStatusMap = Record<string, LaneStatus>;

// A board card flattened for rollup. `threadId` is the card's ORIGIN sprint lane
// (already resolved via `resolveCardThreadId`), so a review card attributes back to
// the sprint that produced it rather than the global review lane.
export interface LaneRollupCard {
	taskId: string;
	threadId: string;
	columnId: BoardColumnId;
}

// The minimal thread shape the rollup needs (id + role). `review_merge` lanes are
// special-cased to carry the aggregate escalation count.
export interface LaneRollupThread {
	id: string;
	role: BoardThreadRole;
}

interface MutableLaneStatus {
	threadId: string;
	running: number;
	inProgress: number;
	apiError: number;
	stuck: number;
	rateLimited: number;
	escalated: number;
	readyForReview: number;
}

function createLaneAccumulator(threadId: string): MutableLaneStatus {
	return {
		threadId,
		running: 0,
		inProgress: 0,
		apiError: 0,
		stuck: 0,
		rateLimited: 0,
		escalated: 0,
		readyForReview: 0,
	};
}

// Fold a single card's session/column signals into its lane accumulator. Health is
// only read for in-progress cards so the lane rollup reads identically to the card
// badge (which renders health only in the in-progress column).
function accumulateCard(
	acc: MutableLaneStatus,
	card: LaneRollupCard,
	sessions: Record<string, RuntimeTaskSessionSummary>,
): void {
	if (card.columnId === "in_progress") {
		acc.inProgress += 1;
		const summary = sessions[card.taskId];
		if (summary?.state === "running") {
			acc.running += 1;
		}
		switch (summary?.health?.status) {
			case "rate_limited":
				acc.rateLimited += 1;
				break;
			case "api_error":
				acc.apiError += 1;
				break;
			case "stuck":
				acc.stuck += 1;
				break;
			default:
				break;
		}
	} else if (card.columnId === "review") {
		acc.readyForReview += 1;
	}
}

function finalizeLaneAccumulator(acc: MutableLaneStatus): LaneStatus {
	const unhealthy = acc.apiError + acc.stuck;
	return {
		threadId: acc.threadId,
		running: acc.running,
		inProgress: acc.inProgress,
		apiError: acc.apiError,
		stuck: acc.stuck,
		rateLimited: acc.rateLimited,
		unhealthy,
		escalated: acc.escalated,
		readyForReview: acc.readyForReview,
		attention: unhealthy > 0 || acc.escalated > 0,
	};
}

// Roll up a single lane's status. Used by the Jarvis board context (Phase 5), which
// computes lanes one at a time from its snapshot.
export function rollupLaneHealth(
	threadId: string,
	sessions: Record<string, RuntimeTaskSessionSummary>,
	escalations: Record<string, RuntimeReviewEscalation>,
	cards: readonly LaneRollupCard[],
): LaneStatus {
	const acc = createLaneAccumulator(threadId);
	for (const card of cards) {
		if (card.threadId === threadId) {
			accumulateCard(acc, card, sessions);
		}
	}
	const originByTaskId = new Map<string, string>();
	for (const card of cards) {
		originByTaskId.set(card.taskId, card.threadId);
	}
	for (const taskId of Object.keys(escalations)) {
		if (originByTaskId.get(taskId) === threadId) {
			acc.escalated += 1;
		}
	}
	return finalizeLaneAccumulator(acc);
}

// Roll up every lane in a single pass: one taskId→origin index, one pass over cards,
// one pass over escalations. Used by `useLaneStatuses` so the whole board is derived
// once (O(cards + sessions + escalations)) rather than per-lane. The `review_merge`
// lane carries the AGGREGATE escalation count (parity with the prior review-merge tab
// badge), while each escalation also attributes to its origin sprint lane.
export function rollupAllLaneHealth(
	threads: readonly LaneRollupThread[],
	sessions: Record<string, RuntimeTaskSessionSummary>,
	escalations: Record<string, RuntimeReviewEscalation>,
	cards: readonly LaneRollupCard[],
): LaneStatusMap {
	const accByThread = new Map<string, MutableLaneStatus>();
	for (const thread of threads) {
		accByThread.set(thread.id, createLaneAccumulator(thread.id));
	}

	const originByTaskId = new Map<string, string>();
	for (const card of cards) {
		originByTaskId.set(card.taskId, card.threadId);
		const acc = accByThread.get(card.threadId);
		if (acc) {
			accumulateCard(acc, card, sessions);
		}
	}

	let totalEscalations = 0;
	for (const taskId of Object.keys(escalations)) {
		totalEscalations += 1;
		const origin = originByTaskId.get(taskId);
		const acc = origin ? accByThread.get(origin) : undefined;
		if (acc) {
			acc.escalated += 1;
		}
	}

	for (const thread of threads) {
		if (thread.role === "review_merge") {
			const acc = accByThread.get(thread.id);
			if (acc) {
				acc.escalated = totalEscalations;
			}
		}
	}

	const map: LaneStatusMap = {};
	for (const [id, acc] of accByThread) {
		map[id] = finalizeLaneAccumulator(acc);
	}
	return map;
}
