import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { DancersOverlay } from "@/components/dancers/dancers-overlay";
import { DEFAULT_DANCERS_CONFIG, type DancersConfig } from "@/components/dancers/dancers-config";

function config(overrides: Partial<DancersConfig>): DancersConfig {
	return { ...DEFAULT_DANCERS_CONFIG, ...overrides };
}

/** Temporarily make `prefers-reduced-motion: reduce` match for one render. */
function withReducedMotion(run: () => void): void {
	const original = window.matchMedia;
	window.matchMedia = ((query: string) =>
		({
			matches: query.includes("prefers-reduced-motion"),
			media: query,
			onchange: null,
			addListener: () => {},
			removeListener: () => {},
			addEventListener: () => {},
			removeEventListener: () => {},
			dispatchEvent: () => false,
		}) as MediaQueryList) as typeof window.matchMedia;
	try {
		run();
	} finally {
		window.matchMedia = original;
	}
}

describe("DancersOverlay", () => {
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
		document.body.innerHTML = "";
		if (previousActEnvironment === undefined) {
			delete (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
		} else {
			(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
				previousActEnvironment;
		}
	});

	function render(value: DancersConfig): void {
		act(() => {
			root.render(<DancersOverlay config={value} />);
		});
	}

	it("renders nothing when disabled", () => {
		render(config({ enabled: false, count: 5 }));
		expect(container.querySelector(".dancers-overlay")).toBeNull();
	});

	it("renders one sprite per dancer when enabled", () => {
		render(config({ enabled: true, count: 5 }));
		expect(container.querySelector(".dancers-overlay")).not.toBeNull();
		expect(container.querySelectorAll(".dancer-stage")).toHaveLength(5);
		expect(container.querySelectorAll(".dancer-sprite")).toHaveLength(5);
	});

	it("clamps the dancer count into range", () => {
		render(config({ enabled: true, count: 999 }));
		expect(container.querySelectorAll(".dancer-stage")).toHaveLength(12);
	});

	it("applies the configured colour and size to each dancer", () => {
		render(config({ enabled: true, count: 2, color: "#3FB950", size: 1.5 }));
		const stage = container.querySelector<HTMLElement>(".dancer-stage");
		expect(stage).not.toBeNull();
		expect(stage?.style.getPropertyValue("--dancer-color")).toBe("#3FB950");
		expect(stage?.style.transform).toContain("scale(1.5)");
	});

	it("hides the troupe under prefers-reduced-motion", () => {
		withReducedMotion(() => {
			render(config({ enabled: true, count: 4 }));
		});
		expect(container.querySelector(".dancers-overlay")).toBeNull();
	});
});
