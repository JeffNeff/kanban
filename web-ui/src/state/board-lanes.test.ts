import type { DropResult } from "@hello-pangea/dnd";
import { describe, expect, it } from "vitest";
import {
	buildLaneDroppableId,
	buildThreadByIdLookup,
	GLOBAL_REVIEW_LANE_ID,
	groupColumnCardsByLane,
	parseLaneDroppableId,
	resolveCardOriginThread,
} from "@/state/board-lanes";
import { applyDragResult } from "@/state/board-state";
import type { BoardCard, BoardColumn, BoardData, BoardThread } from "@/types";

function card(id: string, threadId: string | undefined): BoardCard {
	return {
		id,
		title: id,
		prompt: id,
		startInPlanMode: false,
		baseRef: "main",
		threadId,
		createdAt: 0,
		updatedAt: 0,
	};
}

const THREADS: BoardThread[] = [
	{ id: "review-merge", name: "Review / Merge", role: "review_merge", color: "#D4A72C", order: 0 },
	{ id: "sprint-default", name: "Default Sprint", role: "sprint", color: "#4C9AFF", order: 1 },
	{ id: "sprint-b", name: "Sprint B", role: "sprint", color: "#3FB950", order: 2 },
];

function buildBoard(): BoardData {
	const column = (id: BoardColumn["id"], title: string, cards: BoardCard[]): BoardColumn => ({ id, title, cards });
	return {
		columns: [
			column("backlog", "Backlog", [
				card("task-a", "sprint-default"),
				card("task-b", "sprint-b"),
				card("task-c", "sprint-default"),
			]),
			column("in_progress", "In Progress", []),
			column("review", "Review", [card("task-r1", "sprint-default"), card("task-r2", "sprint-b")]),
			column("trash", "Done", []),
		],
		dependencies: [],
		threads: THREADS,
	};
}

function dropResult(
	fromDroppable: string,
	fromIndex: number,
	toDroppable: string,
	toIndex: number,
	draggableId: string,
): DropResult {
	return {
		draggableId,
		type: "CARD",
		reason: "DROP",
		mode: "FLUID",
		source: { droppableId: fromDroppable, index: fromIndex },
		destination: { droppableId: toDroppable, index: toIndex },
		combine: null,
	};
}

// Every card id present anywhere on the board, used to assert that a drag neither
// drops nor duplicates a card.
function allCardIds(board: BoardData): string[] {
	return board.columns.flatMap((column) => column.cards.map((c) => c.id));
}

describe("lane droppable ids", () => {
	it("builds and parses composite lane ids", () => {
		expect(buildLaneDroppableId("sprint-b", "backlog")).toBe("sprint-b:backlog");
		expect(parseLaneDroppableId("sprint-b:backlog")).toEqual({ threadId: "sprint-b", columnId: "backlog" });
		expect(parseLaneDroppableId("__global__:review")).toEqual({
			threadId: GLOBAL_REVIEW_LANE_ID,
			columnId: "review",
		});
	});

	it("treats a plain column id as a laneless legacy droppable", () => {
		expect(parseLaneDroppableId("backlog")).toEqual({ threadId: null, columnId: "backlog" });
		expect(parseLaneDroppableId("sprint-b:bogus")).toBeNull();
	});
});

describe("groupColumnCardsByLane", () => {
	it("groups non-review columns by threadId in board order", () => {
		const backlog = buildBoard().columns.find((column) => column.id === "backlog")!;
		const lanes = groupColumnCardsByLane(backlog, THREADS);
		expect(lanes.map((lane) => lane.threadId)).toEqual(["sprint-default", "sprint-b"]);
		expect(lanes[0]!.cards.map((c) => c.id)).toEqual(["task-a", "task-c"]);
		expect(lanes[1]!.cards.map((c) => c.id)).toEqual(["task-b"]);
	});

	it("collapses the review column into a single global lane spanning every sprint", () => {
		const review = buildBoard().columns.find((column) => column.id === "review")!;
		const lanes = groupColumnCardsByLane(review, THREADS);
		expect(lanes).toHaveLength(1);
		expect(lanes[0]!.threadId).toBe(GLOBAL_REVIEW_LANE_ID);
		expect(lanes[0]!.cards.map((c) => c.id)).toEqual(["task-r1", "task-r2"]);
	});

	// Rendering invariant: grouping must place every card in exactly one persona
	// lane (no card dropped or duplicated). A card whose threadId is not a known
	// sprint lane (removed lane, or a legacy card with no threadId) folds into the
	// default sprint lane rather than vanishing from the board.
	it("renders every card in exactly one lane and folds orphan-thread cards into the default lane", () => {
		const backlog: BoardColumn = {
			id: "backlog",
			title: "Backlog",
			cards: [
				card("known-default", "sprint-default"),
				card("known-b", "sprint-b"),
				card("orphan", "sprint-removed"),
				card("legacy", undefined),
			],
		};
		const lanes = groupColumnCardsByLane(backlog, THREADS);

		const renderedIds = lanes.flatMap((lane) => lane.cards.map((c) => c.id)).sort();
		expect(renderedIds).toEqual(["known-b", "known-default", "legacy", "orphan"]);

		const byLane = Object.fromEntries(lanes.map((lane) => [lane.threadId, lane.cards.map((c) => c.id)]));
		expect(byLane["sprint-default"]).toEqual(["known-default", "orphan", "legacy"]);
		expect(byLane["sprint-b"]).toEqual(["known-b"]);
	});
});

describe("resolveCardOriginThread", () => {
	const threadById = buildThreadByIdLookup(THREADS);

	it("resolves a review card back to its origin sprint lane", () => {
		const review = buildBoard().columns.find((column) => column.id === "review")!;
		const [r1, r2] = review.cards;
		expect(resolveCardOriginThread(r1!, threadById)?.id).toBe("sprint-default");
		expect(resolveCardOriginThread(r2!, threadById)?.id).toBe("sprint-b");
	});

	it("falls back to the default sprint thread for a card with no threadId", () => {
		expect(resolveCardOriginThread(card("orphan", undefined), threadById)?.id).toBe("sprint-default");
	});

	it("returns null when the card's thread is not in the lookup", () => {
		expect(resolveCardOriginThread(card("ghost", "sprint-removed"), threadById)).toBeNull();
	});
});

describe("applyDragResult lane behavior", () => {
	it("re-assigns threadId on a same-column cross-lane drag", () => {
		const board = buildBoard();
		const result = applyDragResult(board, dropResult("sprint-default:backlog", 0, "sprint-b:backlog", 1, "task-a"));
		expect(result.threadReassignment).toEqual({ taskId: "task-a", threadId: "sprint-b" });
		expect(result.moveEvent).toBeUndefined();
		const movedCard = result.board.columns
			.find((column) => column.id === "backlog")
			?.cards.find((c) => c.id === "task-a");
		expect(movedCard?.threadId).toBe("sprint-b");
	});

	it("preserves the origin threadId when dropping into the global review lane", () => {
		const board = buildBoard();
		// task-a is in sprint-default in_progress... move it there first.
		const toInProgress = applyDragResult(
			board,
			dropResult("sprint-default:backlog", 0, "sprint-default:in_progress", 0, "task-a"),
		);
		// Programmatic review move is gated; simulate the allowed in_progress -> review move.
		const result = applyDragResult(
			toInProgress.board,
			dropResult("sprint-default:in_progress", 0, "__global__:review", 0, "task-a"),
			{
				programmaticCardMoveInFlight: {
					taskId: "task-a",
					fromColumnId: "in_progress",
					toColumnId: "review",
					insertAtTop: true,
				},
			},
		);
		expect(result.threadReassignment).toBeUndefined();
		expect(result.moveEvent).toEqual({ taskId: "task-a", fromColumnId: "in_progress", toColumnId: "review" });
		const reviewCard = result.board.columns
			.find((column) => column.id === "review")
			?.cards.find((c) => c.id === "task-a");
		expect(reviewCard?.threadId).toBe("sprint-default");
	});

	// Core cross-lane DnD invariant: a same-column move to another sprint lane must
	// re-bucket exactly the dragged card, land it at the requested position, and
	// leave every other card (and every other column) untouched — no card dropped,
	// duplicated, or lost.
	it("moves a card across lanes without dropping, duplicating, or misplacing any card", () => {
		const board = buildBoard();
		const idsBefore = allCardIds(board).sort();

		// task-c is the 2nd card in the sprint-default lane (lane index 1); drop it
		// after task-b in the sprint-b lane (lane index 1).
		const result = applyDragResult(board, dropResult("sprint-default:backlog", 1, "sprint-b:backlog", 1, "task-c"));

		// Correct destination: the card is re-bucketed into sprint-b, still in backlog.
		expect(result.threadReassignment).toEqual({ taskId: "task-c", threadId: "sprint-b" });
		const backlog = result.board.columns.find((column) => column.id === "backlog")!;
		expect(backlog.cards.find((c) => c.id === "task-c")?.threadId).toBe("sprint-b");

		// No card lost or duplicated anywhere on the board.
		expect(allCardIds(result.board).sort()).toEqual(idsBefore);

		// Correct lane membership and order after the move.
		const lanes = groupColumnCardsByLane(backlog, THREADS);
		expect(lanes.find((lane) => lane.threadId === "sprint-default")!.cards.map((c) => c.id)).toEqual(["task-a"]);
		expect(lanes.find((lane) => lane.threadId === "sprint-b")!.cards.map((c) => c.id)).toEqual(["task-b", "task-c"]);

		// Other columns are untouched.
		const review = result.board.columns.find((column) => column.id === "review")!;
		expect(review.cards.map((c) => c.id)).toEqual(["task-r1", "task-r2"]);
	});

	it("drops a card into an empty same-column lane without losing it", () => {
		const board = buildBoard();
		const idsBefore = allCardIds(board).sort();

		// Empty the sprint-b lane in backlog by moving its only card into sprint-default.
		const emptied = applyDragResult(board, dropResult("sprint-b:backlog", 0, "sprint-default:backlog", 2, "task-b"))
			.board;
		const emptiedBacklog = emptied.columns.find((column) => column.id === "backlog")!;
		expect(groupColumnCardsByLane(emptiedBacklog, THREADS).find((lane) => lane.threadId === "sprint-b")!.cards).toEqual(
			[],
		);

		// Drop task-a into the now-empty sprint-b lane.
		const result = applyDragResult(emptied, dropResult("sprint-default:backlog", 0, "sprint-b:backlog", 0, "task-a"));
		expect(result.threadReassignment).toEqual({ taskId: "task-a", threadId: "sprint-b" });
		const lanes = groupColumnCardsByLane(result.board.columns.find((column) => column.id === "backlog")!, THREADS);
		expect(lanes.find((lane) => lane.threadId === "sprint-b")!.cards.map((c) => c.id)).toEqual(["task-a"]);
		expect(allCardIds(result.board).sort()).toEqual(idsBefore);
	});
});
