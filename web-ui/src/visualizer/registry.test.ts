import { describe, expect, it } from "vitest";

import { DEFAULT_VISUALIZER_ID, getVisualizer, isVisualizerId, VISUALIZERS } from "@/visualizer/registry";
import type { VisualizerId } from "@/visualizer/types";

const ALL_IDS: readonly VisualizerId[] = ["bars-and-waves", "ambience", "battery"];

describe("visualizer registry", () => {
	it("has exactly one definition per id with a draw function", () => {
		expect(VISUALIZERS).toHaveLength(ALL_IDS.length);
		for (const id of ALL_IDS) {
			const matches = VISUALIZERS.filter((visualizer) => visualizer.id === id);
			expect(matches).toHaveLength(1);
			expect(typeof matches[0]?.draw).toBe("function");
			expect((matches[0]?.label ?? "").length).toBeGreaterThan(0);
		}
	});

	it("recognizes valid ids and rejects others", () => {
		for (const id of ALL_IDS) {
			expect(isVisualizerId(id)).toBe(true);
		}
		expect(isVisualizerId("nope")).toBe(false);
		expect(isVisualizerId(null)).toBe(false);
	});

	it("falls back to the default for unknown ids", () => {
		expect(getVisualizer(DEFAULT_VISUALIZER_ID).id).toBe(DEFAULT_VISUALIZER_ID);
		expect(getVisualizer("ambience").id).toBe("ambience");
		expect(getVisualizer("does-not-exist" as VisualizerId).id).toBe(DEFAULT_VISUALIZER_ID);
	});
});
