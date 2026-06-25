import { LANE_PERSONA_OPTIONS } from "@runtime-lane-personas";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LanePersonaPickerDialog } from "@/components/lane-persona-picker-dialog";

describe("LanePersonaPickerDialog", () => {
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

	function renderDialog(props: {
		onPick: (personaKey: string | null) => void;
		open?: boolean;
		onOpenChange?: (open: boolean) => void;
	}): void {
		act(() => {
			root.render(
				<LanePersonaPickerDialog
					open={props.open ?? true}
					onOpenChange={props.onOpenChange ?? (() => {})}
					onPick={props.onPick}
				/>,
			);
		});
	}

	// Radix Dialog renders its content through a portal into document.body.
	function findButtonByText(text: string): HTMLButtonElement | undefined {
		return [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((button) =>
			button.textContent?.includes(text),
		);
	}

	it("offers one button per curated persona plus a custom option", () => {
		renderDialog({ onPick: () => {} });
		for (const persona of LANE_PERSONA_OPTIONS) {
			expect(findButtonByText(persona.title)).toBeDefined();
			expect(findButtonByText(persona.tagline)).toBeDefined();
		}
		expect(findButtonByText("Custom lane")).toBeDefined();
	});

	it("calls onPick with the persona key when a persona is chosen", () => {
		const onPick = vi.fn();
		renderDialog({ onPick });
		const devops = LANE_PERSONA_OPTIONS.find((option) => option.key === "devops");
		if (!devops) {
			throw new Error("Expected a devops persona option.");
		}
		act(() => {
			findButtonByText(devops.title)?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(onPick).toHaveBeenCalledWith("devops");
	});

	it("calls onPick with null when the custom lane is chosen", () => {
		const onPick = vi.fn();
		renderDialog({ onPick });
		act(() => {
			findButtonByText("Custom lane")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
		});
		expect(onPick).toHaveBeenCalledWith(null);
	});

	it("renders nothing while closed", () => {
		renderDialog({ onPick: () => {}, open: false });
		expect(findButtonByText("Custom lane")).toBeUndefined();
	});
});
