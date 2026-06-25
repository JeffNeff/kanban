import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SidebarThreadTabStrip } from "@/components/sidebar-thread-tab-strip";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { LaneStatus } from "@/state/lane-health";
import type { BoardThread } from "@/types/board";

function laneStatus(overrides: Partial<LaneStatus> & { threadId: string }): LaneStatus {
	return {
		running: 0,
		inProgress: 0,
		apiError: 0,
		stuck: 0,
		rateLimited: 0,
		unhealthy: 0,
		escalated: 0,
		readyForReview: 0,
		attention: false,
		...overrides,
	};
}

function renderStrip(root: Root, element: React.ReactElement): void {
	act(() => {
		root.render(<TooltipProvider>{element}</TooltipProvider>);
	});
}

function setInputValue(input: HTMLInputElement, value: string): void {
	const descriptor = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value");
	descriptor?.set?.call(input, value);
	input.dispatchEvent(new Event("input", { bubbles: true }));
}

function dispatchKeyDown(target: HTMLElement, key: string): void {
	target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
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

	function getNameEditor(): HTMLInputElement | null {
		return container.querySelector<HTMLInputElement>('input[aria-label="Thread name"]');
	}

	function startRenamingTab(label: string): HTMLInputElement {
		const tab = getTabButtons().find((button) => button.textContent?.startsWith(label));
		act(() => {
			tab?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
		});
		const editor = getNameEditor();
		if (!editor) {
			throw new Error(`Expected an inline name editor after double-clicking "${label}".`);
		}
		return editor;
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

	it("renders a persona lane with its tinted icon and persona title tooltip", () => {
		const personaThreads: BoardThread[] = [
			{ id: "review-merge", name: "Review / Merge", role: "review_merge", color: "#D4A72C", order: 0 },
			{
				id: "qa-lane",
				name: "Hardening Crew",
				role: "sprint",
				color: "#3FB950",
				order: 1,
				personaKey: "qa",
				persona: {
					key: "qa",
					title: "QA & Test Engineering",
					tagline: "Verification-first: repro, cover, regress.",
					icon: "FlaskConical",
					colorToken: "status-green",
					color: "#3FB950",
				},
			},
		];
		renderStrip(
			root,
			<SidebarThreadTabStrip
				threads={personaThreads}
				activeThreadId="qa-lane"
				onSelectThread={() => {}}
				onCreateThread={() => {}}
			/>,
		);
		const qaTab = getTabButtons().find((button) => button.textContent?.startsWith("Hardening Crew"));
		expect(qaTab).toBeDefined();
		// The persona icon is an svg tinted with the persona's inline color.
		const svg = qaTab?.querySelector("svg");
		expect(svg).not.toBeNull();
		expect((svg as SVGElement | null)?.style.color).toBeTruthy();
		// The persona title is the badge tooltip.
		expect(qaTab?.querySelector("span[title]")?.getAttribute("title")).toBe("QA & Test Engineering");
	});

	it("renders a color dot (not an icon) for a custom persona-less lane", () => {
		renderStrip(
			root,
			<SidebarThreadTabStrip
				threads={THREADS}
				activeThreadId="sprint-default"
				onSelectThread={() => {}}
				onCreateThread={() => {}}
			/>,
		);
		const sprintBTab = getTabButtons().find((button) => button.textContent?.startsWith("Sprint B"));
		expect(sprintBTab?.querySelector("span.rounded-full")).not.toBeNull();
		expect(sprintBTab?.querySelector("svg")).toBeNull();
	});

	it("renders an escalation badge for threads with escalations", () => {
		renderStrip(
			root,
			<SidebarThreadTabStrip
				threads={THREADS}
				activeThreadId="sprint-default"
				onSelectThread={() => {}}
				onCreateThread={() => {}}
				laneStatusByThreadId={{
					"review-merge": laneStatus({ threadId: "review-merge", escalated: 2, attention: true }),
				}}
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

	it("renames a thread (calls renameBoardThread handler) when committed with Enter", () => {
		const onRenameThread = vi.fn();
		renderStrip(
			root,
			<SidebarThreadTabStrip
				threads={THREADS}
				activeThreadId="sprint-default"
				onSelectThread={() => {}}
				onCreateThread={() => {}}
				onRenameThread={onRenameThread}
			/>,
		);

		const editor = startRenamingTab("Sprint B");
		act(() => {
			setInputValue(editor, "Renamed Sprint");
		});
		act(() => {
			dispatchKeyDown(editor, "Enter");
		});

		expect(onRenameThread).toHaveBeenCalledWith("sprint-b", "Renamed Sprint");
		expect(getNameEditor()).toBeNull();
	});

	it("trims the committed name before renaming", () => {
		const onRenameThread = vi.fn();
		renderStrip(
			root,
			<SidebarThreadTabStrip
				threads={THREADS}
				activeThreadId="sprint-default"
				onSelectThread={() => {}}
				onCreateThread={() => {}}
				onRenameThread={onRenameThread}
			/>,
		);

		const editor = startRenamingTab("Sprint B");
		act(() => {
			setInputValue(editor, "  Spaced Name  ");
		});
		act(() => {
			dispatchKeyDown(editor, "Enter");
		});

		expect(onRenameThread).toHaveBeenCalledWith("sprint-b", "Spaced Name");
	});

	it("cancels a rename on Escape without calling renameBoardThread", () => {
		const onRenameThread = vi.fn();
		renderStrip(
			root,
			<SidebarThreadTabStrip
				threads={THREADS}
				activeThreadId="sprint-default"
				onSelectThread={() => {}}
				onCreateThread={() => {}}
				onRenameThread={onRenameThread}
			/>,
		);

		const editor = startRenamingTab("Sprint B");
		act(() => {
			setInputValue(editor, "Discarded");
		});
		act(() => {
			dispatchKeyDown(editor, "Escape");
		});

		expect(onRenameThread).not.toHaveBeenCalled();
		expect(getNameEditor()).toBeNull();
		// The original tab is restored after cancelling.
		expect(getTabButtons().some((button) => button.textContent?.startsWith("Sprint B"))).toBe(true);
	});

	it("rejects an empty name (no rename, edit mode closes)", () => {
		const onRenameThread = vi.fn();
		renderStrip(
			root,
			<SidebarThreadTabStrip
				threads={THREADS}
				activeThreadId="sprint-default"
				onSelectThread={() => {}}
				onCreateThread={() => {}}
				onRenameThread={onRenameThread}
			/>,
		);

		const editor = startRenamingTab("Sprint B");
		act(() => {
			setInputValue(editor, "   ");
		});
		act(() => {
			dispatchKeyDown(editor, "Enter");
		});

		expect(onRenameThread).not.toHaveBeenCalled();
		expect(getNameEditor()).toBeNull();
	});

	it("drops a freshly created tab into edit mode and reports the request consumed", () => {
		const onRenameThread = vi.fn();
		const onAutoEditConsumed = vi.fn();
		renderStrip(
			root,
			<SidebarThreadTabStrip
				threads={THREADS}
				activeThreadId="sprint-b"
				onSelectThread={() => {}}
				onCreateThread={() => {}}
				onRenameThread={onRenameThread}
				autoEditThreadId="sprint-b"
				onAutoEditConsumed={onAutoEditConsumed}
			/>,
		);

		// The targeted tab is already in edit mode without any double-click.
		const editor = getNameEditor();
		expect(editor).not.toBeNull();
		expect(onAutoEditConsumed).toHaveBeenCalledTimes(1);

		// The default name can be overwritten and committed like a normal rename.
		act(() => {
			setInputValue(editor as HTMLInputElement, "My Sprint");
		});
		act(() => {
			dispatchKeyDown(editor as HTMLInputElement, "Enter");
		});
		expect(onRenameThread).toHaveBeenCalledWith("sprint-b", "My Sprint");
	});

	it("does not enable rename when no handler is provided", () => {
		renderStrip(
			root,
			<SidebarThreadTabStrip
				threads={THREADS}
				activeThreadId="sprint-default"
				onSelectThread={() => {}}
				onCreateThread={() => {}}
			/>,
		);

		const tab = getTabButtons().find((button) => button.textContent?.startsWith("Sprint B"));
		act(() => {
			tab?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
		});
		expect(getNameEditor()).toBeNull();
	});

	function laneActionLabels(): string[] {
		return [...container.querySelectorAll<HTMLButtonElement>("button")]
			.map((button) => button.getAttribute("aria-label"))
			.filter((label): label is string => Boolean(label?.endsWith("lane actions")));
	}

	it("exposes a delete affordance only for removable sprint lanes", () => {
		// With only a delete handler, a tab gets a ⋯ menu solely when it is deletable.
		// The review/merge lane (protected) and the default sprint lane (re-seeded on
		// every load) must never offer one.
		renderStrip(
			root,
			<SidebarThreadTabStrip
				threads={THREADS}
				activeThreadId="sprint-default"
				onSelectThread={() => {}}
				onCreateThread={() => {}}
				onDeleteThread={() => {}}
			/>,
		);
		expect(laneActionLabels()).toEqual(["Sprint B lane actions"]);
	});

	it("does not render any lane-actions menu when neither rename nor delete is wired", () => {
		renderStrip(
			root,
			<SidebarThreadTabStrip
				threads={THREADS}
				activeThreadId="sprint-default"
				onSelectThread={() => {}}
				onCreateThread={() => {}}
			/>,
		);
		expect(laneActionLabels()).toEqual([]);
	});

	it("invokes onDeleteThread with the lane id when Delete lane is selected", () => {
		const onDeleteThread = vi.fn();
		renderStrip(
			root,
			<SidebarThreadTabStrip
				threads={THREADS}
				activeThreadId="sprint-default"
				onSelectThread={() => {}}
				onCreateThread={() => {}}
				onDeleteThread={onDeleteThread}
			/>,
		);

		const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Sprint B lane actions"]');
		expect(trigger).not.toBeNull();
		act(() => {
			trigger?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
			trigger?.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
		});

		const deleteItem = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
			(item) => item.textContent === "Delete lane",
		);
		expect(deleteItem, "Delete lane menu item should be rendered once the ⋯ menu opens").toBeTruthy();
		act(() => {
			deleteItem?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
			deleteItem?.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0 }));
			deleteItem?.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
		});

		expect(onDeleteThread).toHaveBeenCalledWith("sprint-b");
	});
});
