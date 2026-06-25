import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { LaneStatusIndicator } from "@/components/lane-status-indicator";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { LaneStatus } from "@/state/lane-health";

function laneStatus(overrides: Partial<LaneStatus>): LaneStatus {
	return {
		threadId: "qa",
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

describe("LaneStatusIndicator", () => {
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

	function render(status: LaneStatus | undefined, compact = false): void {
		act(() => {
			root.render(
				<TooltipProvider>
					<LaneStatusIndicator status={status} compact={compact} />
				</TooltipProvider>,
			);
		});
	}

	it("renders nothing for an undefined or all-zero status", () => {
		render(undefined);
		expect(container.querySelector("svg")).toBeNull();
		expect(container.querySelector("span.bg-status-red")).toBeNull();

		render(laneStatus({}));
		expect(container.querySelector("svg")).toBeNull();
		expect(container.querySelector("span.bg-status-red")).toBeNull();
	});

	it("shows a busy spinner when the lane has running work", () => {
		render(laneStatus({ running: 2, inProgress: 2 }));
		expect(container.querySelector("svg.animate-spin")).toBeTruthy();
	});

	it("shows an escalation count pill when escalated", () => {
		render(laneStatus({ escalated: 3, attention: true }));
		const pill = container.querySelector("span.bg-status-red");
		expect(pill?.textContent).toBe("3");
	});

	it("renders every applicable health glyph in the full (non-compact) variant", () => {
		render(laneStatus({ running: 1, apiError: 1, stuck: 1, rateLimited: 1, unhealthy: 2, attention: true }));
		expect(container.querySelector("svg.animate-spin")).toBeTruthy();
		expect(container.querySelector("svg.text-status-red")).toBeTruthy();
		expect(container.querySelector("svg.text-status-orange")).toBeTruthy();
		expect(container.querySelector("svg.text-status-gold")).toBeTruthy();
	});

	it("collapses to the single highest-priority glyph (plus the escalation pill) in compact mode", () => {
		render(laneStatus({ running: 1, apiError: 1, stuck: 1, escalated: 2, unhealthy: 2, attention: true }), true);
		// Running is the highest-priority primary glyph, so it is the only one shown…
		expect(container.querySelector("svg.animate-spin")).toBeTruthy();
		expect(container.querySelector("svg.text-status-red")).toBeNull();
		expect(container.querySelector("svg.text-status-orange")).toBeNull();
		// …and the escalation pill is always kept.
		expect(container.querySelector("span.bg-status-red")?.textContent).toBe("2");
	});

	it("falls back to the next priority glyph in compact mode when there is no running work", () => {
		render(laneStatus({ apiError: 1, stuck: 1, rateLimited: 1, unhealthy: 2, attention: true }), true);
		// api_error outranks stuck and rate_limited.
		expect(container.querySelector("svg.text-status-red")).toBeTruthy();
		expect(container.querySelector("svg.text-status-orange")).toBeNull();
		expect(container.querySelector("svg.text-status-gold")).toBeNull();
	});

	it("shows a low-key green ready-for-review count", () => {
		render(laneStatus({ readyForReview: 4 }));
		const ready = container.querySelector("span.text-status-green");
		expect(ready?.textContent).toBe("4");
	});
});
