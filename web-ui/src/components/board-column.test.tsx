import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BoardColumn } from "@/components/board-column";
import type { BoardCard, BoardColumn as BoardColumnModel, BoardThread } from "@/types";

// Capture the props BoardColumn hands each card, so we can assert how it resolves
// review-card origin lanes without rendering the heavy real card.
const captured = vi.hoisted(() => ({
	calls: [] as Array<{ cardId: string; columnId: string; showOrigin: boolean; originThreadId: string | null }>,
}));

vi.mock("@hello-pangea/dnd", () => ({
	Droppable: ({
		children,
	}: {
		children: (provided: {
			innerRef: () => void;
			droppableProps: Record<string, unknown>;
			placeholder: null;
		}) => ReactNode;
	}): ReactNode => children({ innerRef: () => {}, droppableProps: {}, placeholder: null }),
}));

vi.mock("@/components/board-card", () => ({
	BoardCard: (props: {
		card: { id: string };
		columnId: string;
		showOrigin?: boolean;
		originThread?: { id: string } | null;
	}): null => {
		captured.calls.push({
			cardId: props.card.id,
			columnId: props.columnId,
			showOrigin: props.showOrigin ?? false,
			originThreadId: props.originThread?.id ?? null,
		});
		return null;
	},
}));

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

function column(id: BoardColumnModel["id"], title: string, cards: BoardCard[]): BoardColumnModel {
	return { id, title, cards };
}

const REVIEW_MERGE: BoardThread = {
	id: "review-merge",
	name: "Review / Merge",
	role: "review_merge",
	color: "#D4A72C",
	order: 0,
};
const SPRINT_DEFAULT: BoardThread = {
	id: "sprint-default",
	name: "Default Sprint",
	role: "sprint",
	color: "#4C9AFF",
	order: 1,
};
const SPRINT_B: BoardThread = { id: "sprint-b", name: "Sprint B", role: "sprint", color: "#3FB950", order: 2 };

describe("BoardColumn review-origin resolution", () => {
	let container: HTMLDivElement;
	let root: Root;
	let previousActEnvironment: boolean | undefined;

	beforeEach(() => {
		captured.calls.length = 0;
		previousActEnvironment = (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean })
			.IS_REACT_ACT_ENVIRONMENT;
		(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(() => {
		act(() => {
			root.unmount();
		});
		container.remove();
		if (previousActEnvironment === undefined) {
			delete (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
		} else {
			(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
				previousActEnvironment;
		}
	});

	function renderColumn(col: BoardColumnModel, threads: BoardThread[]): void {
		act(() => {
			root.render(<BoardColumn column={col} threads={threads} taskSessions={{}} />);
		});
	}

	it("flags origin and resolves each review card's source lane when the board has multiple sprint lanes", () => {
		renderColumn(column("review", "Review", [card("r1", "sprint-default"), card("r2", "sprint-b")]), [
			REVIEW_MERGE,
			SPRINT_DEFAULT,
			SPRINT_B,
		]);

		expect(captured.calls).toEqual([
			{ cardId: "r1", columnId: "review", showOrigin: true, originThreadId: "sprint-default" },
			{ cardId: "r2", columnId: "review", showOrigin: true, originThreadId: "sprint-b" },
		]);
	});

	it("does not flag origin on a review board with a single sprint lane", () => {
		renderColumn(column("review", "Review", [card("r1", "sprint-default")]), [REVIEW_MERGE, SPRINT_DEFAULT]);

		expect(captured.calls).toEqual([{ cardId: "r1", columnId: "review", showOrigin: false, originThreadId: null }]);
	});

	it("does not flag origin on non-review columns even with multiple sprint lanes", () => {
		renderColumn(column("backlog", "Backlog", [card("b1", "sprint-default"), card("b2", "sprint-b")]), [
			REVIEW_MERGE,
			SPRINT_DEFAULT,
			SPRINT_B,
		]);

		expect(captured.calls).toEqual([
			{ cardId: "b1", columnId: "backlog", showOrigin: false, originThreadId: null },
			{ cardId: "b2", columnId: "backlog", showOrigin: false, originThreadId: null },
		]);
	});
});
