import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { LanePersonaBadge } from "@/components/lane-persona-badge";
import type { BoardThread } from "@/types/board";

const REVIEW_MERGE_THREAD: BoardThread = {
	id: "review-merge",
	name: "Review / Merge",
	role: "review_merge",
	color: "#D4A72C",
	order: 0,
};

const PERSONA_THREAD: BoardThread = {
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
};

const CUSTOM_THREAD: BoardThread = {
	id: "sprint-default",
	name: "Frontend",
	role: "sprint",
	color: "#4C9AFF",
	order: 2,
};

describe("LanePersonaBadge", () => {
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

	function render(element: React.ReactElement): void {
		act(() => {
			root.render(element);
		});
	}

	it("renders the gold review/merge glyph for the review lane (no persona dot)", () => {
		render(<LanePersonaBadge thread={REVIEW_MERGE_THREAD} threadId="review-merge" variant="tab" />);
		const svg = container.querySelector("svg");
		expect(svg).not.toBeNull();
		expect(svg?.getAttribute("class")).toContain("text-status-gold");
		// The gold glyph uses a token class, not an inline color, and never the dot.
		expect((svg as SVGElement).style.color).toBe("");
		expect(container.querySelector("span.rounded-full")).toBeNull();
		expect(container.textContent).toContain("Review / Merge");
	});

	it("renders the persona icon (tinted) plus the lane name, with the title as tooltip", () => {
		render(<LanePersonaBadge thread={PERSONA_THREAD} threadId="qa-lane" variant="tab" />);
		const svg = container.querySelector("svg");
		expect(svg).not.toBeNull();
		// The dynamic persona color is applied inline (the one allowed inline style).
		expect((svg as SVGElement).style.color).toBeTruthy();
		expect(container.querySelector("span.rounded-full")).toBeNull();
		expect(container.textContent).toContain("Hardening Crew");
		expect(container.querySelector("span[title]")?.getAttribute("title")).toBe("QA & Test Engineering");
	});

	it("renders the persona tagline as a subtitle only in the header variant", () => {
		render(<LanePersonaBadge thread={PERSONA_THREAD} threadId="qa-lane" variant="header" showTagline />);
		expect(container.textContent).toContain("Hardening Crew");
		expect(container.textContent).toContain("Verification-first: repro, cover, regress.");
	});

	it("falls back to a color dot and the lane name for a custom (persona-less) lane", () => {
		render(<LanePersonaBadge thread={CUSTOM_THREAD} threadId="sprint-default" variant="header" showTagline />);
		expect(container.querySelector("svg")).toBeNull();
		const dot = container.querySelector("span.rounded-full");
		expect(dot).not.toBeNull();
		expect((dot as HTMLElement).style.backgroundColor).toBeTruthy();
		expect(container.textContent).toContain("Frontend");
	});

	it("hides the name text when showTitle is false but keeps the indicator", () => {
		render(<LanePersonaBadge thread={PERSONA_THREAD} threadId="qa-lane" variant="tab" showTitle={false} />);
		expect(container.querySelector("svg")).not.toBeNull();
		expect(container.textContent).not.toContain("Hardening Crew");
	});

	it("degrades to the threadId when no thread record is available", () => {
		render(<LanePersonaBadge thread={null} threadId="orphan-lane" variant="tab" />);
		expect(container.textContent).toContain("orphan-lane");
		expect(container.querySelector("span.rounded-full")).not.toBeNull();
	});
});
