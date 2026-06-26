import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NowPlayingOverlay } from "@/components/visualizer/now-playing-overlay";
import { NowPlayingStrip } from "@/components/visualizer/now-playing-strip";
import { VisualizerActivityProvider } from "@/hooks/use-activity-energy";
import {
	previewVisualizerPreferences,
	readStoredVisualizerPreferences,
	saveVisualizerPreferences,
} from "@/hooks/use-visualizer-preferences";

// Mount-level smoke tests: jsdom implements neither ResizeObserver nor a canvas
// 2D context, so we stub just enough for the canvas host to mount. The rAF loop
// is stubbed to a no-op (it never runs, so no drawing happens) — we only assert
// the surfaces render and respond without throwing, which tsc/build can't catch.

let container: HTMLDivElement;
let root: Root;
let originalGetContext: typeof HTMLCanvasElement.prototype.getContext;
const originalResizeObserver = globalThis.ResizeObserver;

beforeEach(() => {
	window.localStorage.clear();
	// Reset the module-level preferences store to defaults regardless of order.
	previewVisualizerPreferences(readStoredVisualizerPreferences());

	globalThis.ResizeObserver = class {
		observe(): void {}
		unobserve(): void {}
		disconnect(): void {}
	} as unknown as typeof ResizeObserver;
	vi.stubGlobal("requestAnimationFrame", () => 0);
	vi.stubGlobal("cancelAnimationFrame", () => {});
	originalGetContext = HTMLCanvasElement.prototype.getContext;
	HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
		setTransform: vi.fn(),
	})) as unknown as typeof HTMLCanvasElement.prototype.getContext;

	container = document.createElement("div");
	document.body.appendChild(container);
	root = createRoot(container);
});

afterEach(() => {
	act(() => root.unmount());
	container.remove();
	HTMLCanvasElement.prototype.getContext = originalGetContext;
	globalThis.ResizeObserver = originalResizeObserver;
	vi.unstubAllGlobals();
});

describe("Now Playing surfaces", () => {
	it("renders the top-bar strip as a button when enabled", () => {
		act(() => {
			root.render(
				<VisualizerActivityProvider sessions={{}} laneStatuses={{}}>
					<NowPlayingStrip onExpand={() => {}} />
				</VisualizerActivityProvider>,
			);
		});
		expect(container.querySelector('button[aria-label="Open Now Playing visualizer"]')).not.toBeNull();
	});

	it("hides the strip when the visualizer is disabled", () => {
		saveVisualizerPreferences({ enabled: false, visualizerId: "bars-and-waves", surface: "both" });
		act(() => {
			root.render(
				<VisualizerActivityProvider sessions={{}} laneStatuses={{}}>
					<NowPlayingStrip onExpand={() => {}} />
				</VisualizerActivityProvider>,
			);
		});
		expect(container.querySelector('button[aria-label="Open Now Playing visualizer"]')).toBeNull();
	});

	it("hides the strip in overlay-only mode", () => {
		saveVisualizerPreferences({ enabled: true, visualizerId: "bars-and-waves", surface: "overlay" });
		act(() => {
			root.render(
				<VisualizerActivityProvider sessions={{}} laneStatuses={{}}>
					<NowPlayingStrip onExpand={() => {}} />
				</VisualizerActivityProvider>,
			);
		});
		expect(container.querySelector('button[aria-label="Open Now Playing visualizer"]')).toBeNull();
	});

	it("renders the full-screen overlay with a picker when open", () => {
		act(() => {
			root.render(
				<VisualizerActivityProvider sessions={{}} laneStatuses={{}}>
					<NowPlayingOverlay open onClose={() => {}} />
				</VisualizerActivityProvider>,
			);
		});
		expect(container.querySelector('[role="dialog"][aria-label="Now Playing visualizer"]')).not.toBeNull();
		// Close button + one button per visualizer.
		expect(container.querySelectorAll("button").length).toBeGreaterThanOrEqual(3);
	});

	it("does not render the overlay when closed", () => {
		act(() => {
			root.render(
				<VisualizerActivityProvider sessions={{}} laneStatuses={{}}>
					<NowPlayingOverlay open={false} onClose={() => {}} />
				</VisualizerActivityProvider>,
			);
		});
		expect(container.querySelector('[role="dialog"]')).toBeNull();
	});
});
