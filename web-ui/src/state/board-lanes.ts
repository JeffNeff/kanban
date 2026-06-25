import { DEFAULT_SPRINT_THREAD_ID } from "@runtime-task-state";

import type { BoardCard, BoardColumn, BoardColumnId, BoardThread } from "@/types";

// Sentinel lane id for the single global review/merge swimlane. The review
// column is rendered once across every lane (owned by the review/merge agent),
// so its droppable id is `__global__:review` rather than a per-sprint id.
export const GLOBAL_REVIEW_LANE_ID = "__global__";

const BOARD_COLUMN_IDS: readonly BoardColumnId[] = ["backlog", "in_progress", "review", "trash"];

function isBoardColumnId(value: string): value is BoardColumnId {
	return (BOARD_COLUMN_IDS as readonly string[]).includes(value);
}

// A drag droppable target identifies a (lane, column) cell. `threadId` is null
// for legacy plain-column droppable ids (no swimlane), the sprint lane id for a
// per-lane cell, or GLOBAL_REVIEW_LANE_ID for the global review column.
export interface LaneDroppableRef {
	threadId: string | null;
	columnId: BoardColumnId;
}

export function buildLaneDroppableId(threadId: string, columnId: BoardColumnId): string {
	return `${threadId}:${columnId}`;
}

export function parseLaneDroppableId(droppableId: string): LaneDroppableRef | null {
	const separatorIndex = droppableId.indexOf(":");
	if (separatorIndex < 0) {
		return isBoardColumnId(droppableId) ? { threadId: null, columnId: droppableId } : null;
	}
	const threadId = droppableId.slice(0, separatorIndex);
	const columnId = droppableId.slice(separatorIndex + 1);
	if (threadId.length === 0 || !isBoardColumnId(columnId)) {
		return null;
	}
	return { threadId, columnId };
}

export function resolveCardThreadId(card: BoardCard): string {
	return card.threadId ?? DEFAULT_SPRINT_THREAD_ID;
}

// Index threads by id once. A column rendering N review cards then resolves each
// card's origin lane with a single Map lookup instead of an O(N·threads) scan.
export function buildThreadByIdLookup(threads: ReadonlyArray<BoardThread>): Map<string, BoardThread> {
	const lookup = new Map<string, BoardThread>();
	for (const thread of threads) {
		lookup.set(thread.id, thread);
	}
	return lookup;
}

// The origin lane a card belongs to. Review cards retain their source threadId even
// though the review column collapses every lane into one global swimlane, so triage
// UI can show which specialist produced each review. Null when the thread is
// unknown/unloaded, in which case the badge degrades to the id label.
export function resolveCardOriginThread(
	card: BoardCard,
	threadById: ReadonlyMap<string, BoardThread>,
): BoardThread | null {
	return threadById.get(resolveCardThreadId(card)) ?? null;
}

// The droppable a card occupies in a given column: the global review lane for the
// review column, otherwise the card's own sprint lane.
export function resolveLaneDroppableIdForCard(card: BoardCard, columnId: BoardColumnId): string {
	if (columnId === "review") {
		return buildLaneDroppableId(GLOBAL_REVIEW_LANE_ID, columnId);
	}
	return buildLaneDroppableId(resolveCardThreadId(card), columnId);
}

export interface BoardLane {
	threadId: string;
	thread: BoardThread | null;
	cards: BoardCard[];
}

// Group a column's cards into ordered swimlanes. The review column collapses to a
// single global lane spanning every sprint; other columns expand to one lane per
// sprint thread (board order), with unknown/review threads folded into the
// default sprint lane so no card is dropped.
export function groupColumnCardsByLane(column: BoardColumn, threads: BoardThread[]): BoardLane[] {
	if (column.id === "review") {
		const reviewMergeThread = threads.find((thread) => thread.role === "review_merge") ?? null;
		return [{ threadId: GLOBAL_REVIEW_LANE_ID, thread: reviewMergeThread, cards: column.cards }];
	}

	const sprintThreads = threads
		.filter((thread) => thread.role === "sprint")
		.sort((left, right) => left.order - right.order);
	const sprintThreadIds = new Set(sprintThreads.map((thread) => thread.id));
	const cardsByThreadId = new Map<string, BoardCard[]>();
	for (const card of column.cards) {
		const rawThreadId = resolveCardThreadId(card);
		const laneThreadId = sprintThreadIds.has(rawThreadId) ? rawThreadId : DEFAULT_SPRINT_THREAD_ID;
		const laneCards = cardsByThreadId.get(laneThreadId);
		if (laneCards) {
			laneCards.push(card);
		} else {
			cardsByThreadId.set(laneThreadId, [card]);
		}
	}

	const lanes: BoardLane[] = sprintThreads.map((thread) => ({
		threadId: thread.id,
		thread,
		cards: cardsByThreadId.get(thread.id) ?? [],
	}));
	// Guard against a board whose default lane is somehow missing from threads.
	if (!sprintThreadIds.has(DEFAULT_SPRINT_THREAD_ID) && cardsByThreadId.has(DEFAULT_SPRINT_THREAD_ID)) {
		lanes.unshift({
			threadId: DEFAULT_SPRINT_THREAD_ID,
			thread: null,
			cards: cardsByThreadId.get(DEFAULT_SPRINT_THREAD_ID) ?? [],
		});
	}
	return lanes;
}
