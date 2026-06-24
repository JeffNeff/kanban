import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SidebarThreadTabStrip } from "@/components/sidebar-thread-tab-strip";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { BoardThread } from "@/types/board";

function renderStrip(root: Root, element: React.ReactElement): void {
	act(() => {
		root.render(<TooltipProvider>{element}</TooltipProvider>);
	});
}

const THREADS: BoardThread[] = [
	{ id: "sprint-b", name: "Sprint B", role: "sprint", color: "#3FB950", order: 2 },
	{ id: "review-merge", name: "Review / Merge", role: "review_merge", color: "#D4A72C", order: 0 },
	{ id: "sprint-default", name: "Default Sprint", role: "sprint", color: "#4C9AFF", order: 1 },
];

describe("SidebarThreadTabStrip", () => {
	let container: HTMLDivElement;
	let root: Root;
	let previousActEnvironment: boolean | undefined;

	beforeEach(() => {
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

	function getTabButtons(): HTMLButtonElement[] {
		return [...container.querySelectorAll<HTMLButtonElement>("button")].filter(
			(button) => button.getAttribute("aria-label") !== "New sprint lane",
		);
	}

	it("renders the review/merge lane first, then sprint lanes in board order", () => {
		renderStrip(
			root,
			<SidebarThreadTabStrip
				threads={THREADS}
				activeThreadId="sprint-default"
				onSelectThread={() => {}}
				onCreateThread={() => {}}
			/>,
		);

		const labels = getTabButtons().map((button) => button.textContent);
		expect(labels).toEqual(["Review / Merge", "Default Sprint", "Sprint B"]);
	});

	it("renders an escalation badge for threads with escalations", () => {
		renderStrip(
			root,
			<SidebarThreadTabStrip
				threads={THREADS}
				activeThreadId="sprint-default"
				onSelectThread={() => {}}
				onCreateThread={() => {}}
				escalationCountByThreadId={{ "review-merge": 2 }}
			/>,
		);

		const reviewTab = getTabButtons().find((button) => button.textContent?.startsWith("Review / Merge"));
		expect(reviewTab?.textContent).toContain("2");
	});

	it("switches threads when a tab is clicked", () => {
		const onSelectThread = vi.fn();
		renderStrip(
			root,
			<SidebarThreadTabStrip
				threads={THREADS}
				activeThreadId="sprint-default"
				onSelectThread={onSelectThread}
				onCreateThread={() => {}}
			/>,
		);

		const sprintBTab = getTabButtons().find((button) => button.textContent?.startsWith("Sprint B"));
		act(() => {
			sprintBTab?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(onSelectThread).toHaveBeenCalledWith("sprint-b");
	});

	it("creates a sprint lane when the add button is clicked", () => {
		const onCreateThread = vi.fn();
		renderStrip(
			root,
			<SidebarThreadTabStrip
				threads={THREADS}
				activeThreadId="sprint-default"
				onSelectThread={() => {}}
				onCreateThread={onCreateThread}
			/>,
		);

		const addButton = container.querySelector<HTMLButtonElement>('button[aria-label="New sprint lane"]');
		act(() => {
			addButton?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(onCreateThread).toHaveBeenCalledTimes(1);
	});
});
