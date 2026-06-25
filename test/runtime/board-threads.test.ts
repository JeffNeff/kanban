import { describe, expect, it } from "vitest";

import { type RuntimeBoardCard, type RuntimeBoardData, runtimeBoardDataSchema } from "../../src/core/api-contract";
import {
	addBoardThread,
	addTaskToColumn,
	buildDefaultSprintThreads,
	DEFAULT_SPRINT_THREAD_ID,
	normalizeBoardThreads,
	REVIEW_MERGE_THREAD_ID,
	reassignBoardThreadCards,
	removeBoardThread,
	renameBoardThread,
	reorderBoardThreads,
	setCardThreadId,
} from "../../src/core/task-board-mutations";

function makeCard(id: string, threadId?: string): RuntimeBoardCard {
	return {
		id,
		title: id,
		prompt: id,
		startInPlanMode: false,
		baseRef: "main",
		createdAt: 1,
		updatedAt: 1,
		...(threadId ? { threadId } : {}),
	};
}

function emptyBoard(): RuntimeBoardData {
	return {
		columns: [
			{ id: "backlog", title: "Backlog", cards: [] },
			{ id: "in_progress", title: "In Progress", cards: [] },
			{ id: "review", title: "Review", cards: [] },
			{ id: "trash", title: "Done", cards: [] },
		],
		dependencies: [],
		threads: [],
	};
}

function allCards(board: RuntimeBoardData): RuntimeBoardCard[] {
	return board.columns.flatMap((column) => column.cards);
}

function reviewMergeThreads(board: RuntimeBoardData) {
	return board.threads.filter((thread) => thread.role === "review_merge");
}

describe("normalizeBoardThreads — legacy migration", () => {
	it("upgrades a legacy board.json with no threads key", () => {
		// A legacy on-disk board: no `threads` key, no `dependencies` key, cards
		// without a `threadId`.
		const legacyBoardJson = {
			columns: [
				{
					id: "backlog",
					title: "Backlog",
					cards: [
						{
							id: "task-1",
							prompt: "First",
							startInPlanMode: false,
							baseRef: "main",
							createdAt: 1,
							updatedAt: 1,
						},
					],
				},
				{ id: "in_progress", title: "In Progress", cards: [] },
				{
					id: "review",
					title: "Review",
					cards: [
						{
							id: "task-2",
							prompt: "Second",
							startInPlanMode: false,
							baseRef: "main",
							createdAt: 2,
							updatedAt: 2,
						},
					],
				},
				{ id: "trash", title: "Done", cards: [] },
			],
		};

		// The schema's `.default([])` fills the missing arrays, just like reading an
		// old board.json off disk.
		const parsed = runtimeBoardDataSchema.parse(legacyBoardJson);
		expect(parsed.threads).toEqual([]);
		expect(parsed.dependencies).toEqual([]);
		expect(allCards(parsed).every((card) => card.threadId === undefined)).toBe(true);

		const migrated = normalizeBoardThreads(parsed);

		// Exactly one review/merge lane plus the default sprint lane.
		expect(reviewMergeThreads(migrated)).toHaveLength(1);
		const reviewMerge = migrated.threads.find((thread) => thread.id === REVIEW_MERGE_THREAD_ID);
		const sprint = migrated.threads.find((thread) => thread.id === DEFAULT_SPRINT_THREAD_ID);
		expect(reviewMerge).toMatchObject({ role: "review_merge", order: 0, name: "Review / Merge" });
		expect(sprint).toMatchObject({ role: "sprint", order: 1, name: "Sprint 1" });

		// Every existing card lands on the default sprint lane.
		expect(allCards(migrated).map((card) => card.threadId)).toEqual([
			DEFAULT_SPRINT_THREAD_ID,
			DEFAULT_SPRINT_THREAD_ID,
		]);
	});

	it("adds default threads to an empty board", () => {
		const migrated = normalizeBoardThreads(emptyBoard());
		expect(migrated.threads.map((thread) => thread.id)).toEqual([REVIEW_MERGE_THREAD_ID, DEFAULT_SPRINT_THREAD_ID]);
	});
});

describe("buildDefaultSprintThreads — genesis seed", () => {
	it("seeds the named default sprint lanes with the protected fallback first", () => {
		const seeded = buildDefaultSprintThreads();
		expect(
			seeded.map((thread) => ({
				id: thread.id,
				name: thread.name,
				order: thread.order,
				personaKey: thread.personaKey,
			})),
		).toEqual([
			{ id: DEFAULT_SPRINT_THREAD_ID, name: "Devops", order: 1, personaKey: "devops" },
			{ id: "sprint-qa", name: "QA", order: 2, personaKey: "qa" },
			{ id: "sprint-docs", name: "Documentation", order: 3, personaKey: "documentation" },
			{ id: "sprint-compliance", name: "Compliance Audit", order: 4, personaKey: "compliance-audit" },
		]);
		expect(seeded.every((thread) => thread.role === "sprint")).toBe(true);
	});

	it("normalizes a genesis board into Review/Merge plus all named lanes", () => {
		// Mirror createEmptyBoard: seed the named lanes, then normalize.
		const genesis = normalizeBoardThreads({ ...emptyBoard(), threads: buildDefaultSprintThreads() });
		expect(genesis.threads.map((thread) => thread.name)).toEqual([
			"Review / Merge",
			"Devops",
			"QA",
			"Documentation",
			"Compliance Audit",
		]);
		// The named lanes stay deletable — normalization only guarantees the
		// protected fallback, so removing e.g. QA does not bring it back.
		const withoutQa = removeBoardThread(genesis, "sprint-qa");
		expect(normalizeBoardThreads(withoutQa).threads.some((thread) => thread.id === "sprint-qa")).toBe(false);
	});
});

describe("normalizeBoardThreads — idempotency", () => {
	it("is a no-op on an already-normalized board (reference-equal)", () => {
		const once = normalizeBoardThreads(emptyBoard());
		const twice = normalizeBoardThreads(once);
		expect(twice).toBe(once);
	});

	it("running twice equals running once", () => {
		const legacy: RuntimeBoardData = {
			columns: [
				{ id: "backlog", title: "Backlog", cards: [makeCard("task-1"), makeCard("task-2", "unknown-thread")] },
				{ id: "in_progress", title: "In Progress", cards: [] },
				{ id: "review", title: "Review", cards: [] },
				{ id: "trash", title: "Done", cards: [] },
			],
			dependencies: [],
			threads: [],
		};
		const once = normalizeBoardThreads(legacy);
		const twice = normalizeBoardThreads(once);
		expect(twice).toEqual(once);
		expect(twice).toBe(once);
	});

	it("preserves existing custom threads and known card thread ids", () => {
		const board: RuntimeBoardData = {
			columns: [
				{ id: "backlog", title: "Backlog", cards: [makeCard("task-1", "sprint-2")] },
				{ id: "in_progress", title: "In Progress", cards: [] },
				{ id: "review", title: "Review", cards: [] },
				{ id: "trash", title: "Done", cards: [] },
			],
			dependencies: [],
			threads: [
				{ id: REVIEW_MERGE_THREAD_ID, name: "Review / Merge", role: "review_merge", color: "#D4A72C", order: 0 },
				// sprint-default already carries its persona key, and sprint-2 is a custom
				// lane outside the seed map — so normalization is a true no-op.
				{
					id: DEFAULT_SPRINT_THREAD_ID,
					name: "Sprint 1",
					role: "sprint",
					color: "#4C9AFF",
					order: 1,
					personaKey: "devops",
				},
				{ id: "sprint-2", name: "Sprint 2", role: "sprint", color: "#4C9AFF", order: 2 },
			],
		};
		const result = normalizeBoardThreads(board);
		expect(result).toBe(board);
		expect(allCards(result)[0]?.threadId).toBe("sprint-2");
	});

	it("backfills personaKey for the seeded lanes on the first pass, then stabilizes", () => {
		// A legacy board with the seeded lane ids but no personaKey (created before
		// personas were first-class). sprint-custom is outside the seed map.
		const legacy: RuntimeBoardData = {
			columns: [
				{ id: "backlog", title: "Backlog", cards: [] },
				{ id: "in_progress", title: "In Progress", cards: [] },
				{ id: "review", title: "Review", cards: [] },
				{ id: "trash", title: "Done", cards: [] },
			],
			dependencies: [],
			threads: [
				{ id: REVIEW_MERGE_THREAD_ID, name: "Review / Merge", role: "review_merge", color: "#D4A72C", order: 0 },
				{ id: DEFAULT_SPRINT_THREAD_ID, name: "Devops", role: "sprint", color: "#4C9AFF", order: 1 },
				{ id: "sprint-qa", name: "QA", role: "sprint", color: "#3FB950", order: 2 },
				{ id: "sprint-custom", name: "Frontend", role: "sprint", color: "#4C9AFF", order: 3 },
			],
		};
		const personaKeyById = (board: RuntimeBoardData) =>
			Object.fromEntries(board.threads.map((thread) => [thread.id, thread.personaKey]));

		// First pass: the two seeded ids gain their persona; custom + review/merge stay
		// untouched. A new board object is emitted (backfill changed it).
		const once = normalizeBoardThreads(legacy);
		expect(once).not.toBe(legacy);
		expect(personaKeyById(once)).toEqual({
			[REVIEW_MERGE_THREAD_ID]: undefined,
			[DEFAULT_SPRINT_THREAD_ID]: "devops",
			"sprint-qa": "qa",
			"sprint-custom": undefined,
		});

		// Second pass is a true no-op (reference-equal) — backfill never re-fires.
		expect(normalizeBoardThreads(once)).toBe(once);
	});

	it("never overwrites an explicit persona key on a renamed seeded lane", () => {
		// The drift fix: a seeded lane renamed away from its persona name keeps the key.
		const board: RuntimeBoardData = {
			columns: [
				{ id: "backlog", title: "Backlog", cards: [] },
				{ id: "in_progress", title: "In Progress", cards: [] },
				{ id: "review", title: "Review", cards: [] },
				{ id: "trash", title: "Done", cards: [] },
			],
			dependencies: [],
			threads: [
				{ id: REVIEW_MERGE_THREAD_ID, name: "Review / Merge", role: "review_merge", color: "#D4A72C", order: 0 },
				{
					id: "sprint-qa",
					name: "Hardening Crew",
					role: "sprint",
					color: "#3FB950",
					order: 1,
					personaKey: "qa",
				},
			],
		};
		const result = normalizeBoardThreads(board);
		expect(result.threads.find((thread) => thread.id === "sprint-qa")?.personaKey).toBe("qa");
	});

	it("backfills cards that reference an unknown thread", () => {
		const board: RuntimeBoardData = {
			...emptyBoard(),
			columns: [
				{ id: "backlog", title: "Backlog", cards: [makeCard("task-1", "ghost-thread")] },
				{ id: "in_progress", title: "In Progress", cards: [] },
				{ id: "review", title: "Review", cards: [] },
				{ id: "trash", title: "Done", cards: [] },
			],
		};
		const result = normalizeBoardThreads(board);
		expect(allCards(result)[0]?.threadId).toBe(DEFAULT_SPRINT_THREAD_ID);
	});
});

describe("addBoardThread", () => {
	it("appends a sprint lane with the next order", () => {
		const board = normalizeBoardThreads(emptyBoard());
		const { board: nextBoard, thread } = addBoardThread(
			board,
			{ name: "Sprint 2", color: "#4C9AFF" },
			() => "sprint-x",
		);
		expect(thread).toMatchObject({ id: "sprint-x", name: "Sprint 2", role: "sprint", order: 2 });
		expect(nextBoard.threads).toHaveLength(3);
	});

	it("rejects an empty name", () => {
		const board = normalizeBoardThreads(emptyBoard());
		expect(() => addBoardThread(board, { name: "   ", color: "#4C9AFF" })).toThrow(/name is required/i);
	});

	it("rejects a duplicate explicit id", () => {
		const board = normalizeBoardThreads(emptyBoard());
		expect(() =>
			addBoardThread(board, { name: "Dupe", color: "#4C9AFF", threadId: DEFAULT_SPRINT_THREAD_ID }),
		).toThrow(/already exists/i);
	});
});

describe("renameBoardThread", () => {
	it("renames a thread", () => {
		const board = normalizeBoardThreads(emptyBoard());
		const renamed = renameBoardThread(board, DEFAULT_SPRINT_THREAD_ID, "Backlog Lane");
		expect(renamed.threads.find((thread) => thread.id === DEFAULT_SPRINT_THREAD_ID)?.name).toBe("Backlog Lane");
	});

	it("throws for an unknown thread", () => {
		const board = normalizeBoardThreads(emptyBoard());
		expect(() => renameBoardThread(board, "nope", "X")).toThrow(/not found/i);
	});
});

describe("reorderBoardThreads", () => {
	function threeLaneBoard(): RuntimeBoardData {
		let board = normalizeBoardThreads(emptyBoard());
		board = addBoardThread(board, { name: "Sprint 2", color: "#4C9AFF", threadId: "sprint-2" }).board;
		board = addBoardThread(board, { name: "Sprint 3", color: "#4C9AFF", threadId: "sprint-3" }).board;
		return board;
	}

	function orderById(board: RuntimeBoardData): Record<string, number> {
		return Object.fromEntries(board.threads.map((thread) => [thread.id, thread.order]));
	}

	it("renumbers sprint lanes in the requested order, pinning review/merge to 0", () => {
		// Default order: review-merge(0), sprint-default(1), sprint-2(2), sprint-3(3).
		const reordered = reorderBoardThreads(threeLaneBoard(), ["sprint-3", DEFAULT_SPRINT_THREAD_ID, "sprint-2"]);
		expect(orderById(reordered)).toEqual({
			[REVIEW_MERGE_THREAD_ID]: 0,
			"sprint-3": 1,
			[DEFAULT_SPRINT_THREAD_ID]: 2,
			"sprint-2": 3,
		});
	});

	it("rejects an order that omits a sprint lane", () => {
		expect(() => reorderBoardThreads(threeLaneBoard(), ["sprint-3", "sprint-2"])).toThrow(
			/every sprint lane exactly once/i,
		);
	});

	it("rejects an unknown id", () => {
		expect(() => reorderBoardThreads(threeLaneBoard(), ["sprint-2", "sprint-3", "ghost"])).toThrow(
			/not a reorderable sprint lane/i,
		);
	});

	it("rejects a duplicate id", () => {
		expect(() => reorderBoardThreads(threeLaneBoard(), ["sprint-2", "sprint-2", "sprint-3"])).toThrow(
			/more than once/i,
		);
	});

	it("rejects reordering that includes the protected review/merge lane", () => {
		expect(() =>
			reorderBoardThreads(threeLaneBoard(), [
				REVIEW_MERGE_THREAD_ID,
				DEFAULT_SPRINT_THREAD_ID,
				"sprint-2",
				"sprint-3",
			]),
		).toThrow(/not a reorderable sprint lane/i);
	});

	it("is a no-op (reference-equal) when the order is unchanged", () => {
		const board = threeLaneBoard();
		expect(reorderBoardThreads(board, [DEFAULT_SPRINT_THREAD_ID, "sprint-2", "sprint-3"])).toBe(board);
	});
});

describe("removeBoardThread", () => {
	it("removes an empty sprint lane", () => {
		const board = addBoardThread(normalizeBoardThreads(emptyBoard()), {
			name: "Sprint 2",
			color: "#4C9AFF",
			threadId: "sprint-2",
		}).board;
		const result = removeBoardThread(board, "sprint-2");
		expect(result.threads.some((thread) => thread.id === "sprint-2")).toBe(false);
	});

	it("rejects removing the review/merge lane", () => {
		const board = normalizeBoardThreads(emptyBoard());
		expect(() => removeBoardThread(board, REVIEW_MERGE_THREAD_ID)).toThrow(/cannot be removed/i);
	});

	it("rejects removing a non-empty lane", () => {
		const created = addTaskToColumn(
			normalizeBoardThreads(emptyBoard()),
			"backlog",
			{ prompt: "Task", baseRef: "main" },
			() => "aaaaa111",
		);
		expect(() => removeBoardThread(created.board, DEFAULT_SPRINT_THREAD_ID)).toThrow(/still has/i);
	});

	it("throws for an unknown thread", () => {
		const board = normalizeBoardThreads(emptyBoard());
		expect(() => removeBoardThread(board, "ghost")).toThrow(/not found/i);
	});
});

describe("reassignBoardThreadCards", () => {
	function boardWithCardInSprint2() {
		const withLane = addBoardThread(normalizeBoardThreads(emptyBoard()), {
			name: "Sprint 2",
			color: "#4C9AFF",
			threadId: "sprint-2",
		}).board;
		const created = addTaskToColumn(withLane, "backlog", { prompt: "Task", baseRef: "main" }, () => "aaaaa111");
		const board = setCardThreadId(created.board, created.task.id, "sprint-2");
		return { board, taskId: created.task.id };
	}

	it("moves every card from the source lane to the target lane", () => {
		const { board, taskId } = boardWithCardInSprint2();
		const result = reassignBoardThreadCards(board, "sprint-2", DEFAULT_SPRINT_THREAD_ID);
		expect(allCards(result).find((card) => card.id === taskId)?.threadId).toBe(DEFAULT_SPRINT_THREAD_ID);
	});

	it("empties a non-empty lane so it can then be removed without losing cards", () => {
		const { board, taskId } = boardWithCardInSprint2();
		const reassigned = reassignBoardThreadCards(board, "sprint-2", DEFAULT_SPRINT_THREAD_ID);
		const removed = removeBoardThread(reassigned, "sprint-2");
		expect(removed.threads.some((thread) => thread.id === "sprint-2")).toBe(false);
		expect(allCards(removed).find((card) => card.id === taskId)?.threadId).toBe(DEFAULT_SPRINT_THREAD_ID);
	});

	it("is a no-op (reference-equal) when the source lane has no cards", () => {
		const board = addBoardThread(normalizeBoardThreads(emptyBoard()), {
			name: "Sprint 2",
			color: "#4C9AFF",
			threadId: "sprint-2",
		}).board;
		expect(reassignBoardThreadCards(board, "sprint-2", DEFAULT_SPRINT_THREAD_ID)).toBe(board);
	});

	it("rejects an unknown target thread", () => {
		const board = normalizeBoardThreads(emptyBoard());
		expect(() => reassignBoardThreadCards(board, DEFAULT_SPRINT_THREAD_ID, "ghost")).toThrow(/not found/i);
	});

	it("rejects reassigning to the same thread", () => {
		const board = normalizeBoardThreads(emptyBoard());
		expect(() => reassignBoardThreadCards(board, DEFAULT_SPRINT_THREAD_ID, DEFAULT_SPRINT_THREAD_ID)).toThrow(
			/same thread/i,
		);
	});

	it("rejects a non-sprint target (the review/merge lane)", () => {
		const { board } = boardWithCardInSprint2();
		expect(() => reassignBoardThreadCards(board, "sprint-2", REVIEW_MERGE_THREAD_ID)).toThrow(/not a sprint lane/i);
	});
});

describe("setCardThreadId", () => {
	it("moves a card to another known thread", () => {
		const board = addBoardThread(normalizeBoardThreads(emptyBoard()), {
			name: "Sprint 2",
			color: "#4C9AFF",
			threadId: "sprint-2",
		}).board;
		const created = addTaskToColumn(board, "backlog", { prompt: "Task", baseRef: "main" }, () => "aaaaa111");
		expect(created.task.threadId).toBe(DEFAULT_SPRINT_THREAD_ID);

		const result = setCardThreadId(created.board, "aaaaa", "sprint-2");
		expect(allCards(result).find((card) => card.id === "aaaaa")?.threadId).toBe("sprint-2");
	});

	it("rejects an unknown thread", () => {
		const created = addTaskToColumn(
			normalizeBoardThreads(emptyBoard()),
			"backlog",
			{ prompt: "Task", baseRef: "main" },
			() => "aaaaa111",
		);
		expect(() => setCardThreadId(created.board, "aaaaa", "ghost")).toThrow(/not found/i);
	});

	it("rejects an unknown task", () => {
		const board = normalizeBoardThreads(emptyBoard());
		expect(() => setCardThreadId(board, "missing", DEFAULT_SPRINT_THREAD_ID)).toThrow(/not found/i);
	});
});

describe("addTaskToColumn — threadId", () => {
	it("defaults new cards to the sprint lane", () => {
		const created = addTaskToColumn(
			normalizeBoardThreads(emptyBoard()),
			"backlog",
			{ prompt: "Task", baseRef: "main" },
			() => "aaaaa111",
		);
		expect(created.task.threadId).toBe(DEFAULT_SPRINT_THREAD_ID);
	});

	it("honors an explicit threadId", () => {
		const board = addBoardThread(normalizeBoardThreads(emptyBoard()), {
			name: "Sprint 2",
			color: "#4C9AFF",
			threadId: "sprint-2",
		}).board;
		const created = addTaskToColumn(
			board,
			"backlog",
			{ prompt: "Task", baseRef: "main", threadId: "sprint-2" },
			() => "aaaaa111",
		);
		expect(created.task.threadId).toBe("sprint-2");
	});
});
