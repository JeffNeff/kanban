import { useMemo } from "react";
import type { RuntimeReviewEscalation, RuntimeTaskSessionSummary } from "@/runtime/types";
import { resolveCardThreadId } from "@/state/board-lanes";
import { type LaneRollupCard, type LaneStatusMap, rollupAllLaneHealth } from "@/state/lane-health";
import type { BoardData } from "@/types";

// Derive every lane's status once, at the App level, so the sidebar tabs and the
// board headers share a single computation (and a single review-escalation-store
// subscription) instead of each lane subscribing on its own. Pure derivation in one
// memo — no effects, O(cards + sessions + escalations).
export function useLaneStatuses(
	board: BoardData,
	sessions: Record<string, RuntimeTaskSessionSummary>,
	reviewEscalationByTaskId: Record<string, RuntimeReviewEscalation>,
): LaneStatusMap {
	return useMemo(() => {
		const cards: LaneRollupCard[] = [];
		for (const column of board.columns) {
			for (const card of column.cards) {
				cards.push({ taskId: card.id, threadId: resolveCardThreadId(card), columnId: column.id });
			}
		}
		const threads = board.threads.map((thread) => ({ id: thread.id, role: thread.role }));
		return rollupAllLaneHealth(threads, sessions, reviewEscalationByTaskId, cards);
	}, [board.columns, board.threads, sessions, reviewEscalationByTaskId]);
}
