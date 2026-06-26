import { drawAmbience } from "@/visualizer/draws/ambience";
import { drawBarsAndWaves } from "@/visualizer/draws/bars-and-waves";
import { drawBattery } from "@/visualizer/draws/battery";
import type { VisualizerDefinition, VisualizerId } from "@/visualizer/types";

// The catalog of available visualizers. Mirrors the `THEMES` registry shape in
// `use-theme.ts` so the settings picker can enumerate them the same way.
const BARS_AND_WAVES: VisualizerDefinition = {
	id: "bars-and-waves",
	label: "Bars and Waves",
	description: "Spectrum analyzer bars with an oscilloscope trace — the classic.",
	draw: drawBarsAndWaves,
};

const AMBIENCE: VisualizerDefinition = {
	id: "ambience",
	label: "Ambience",
	description: "Slow, drifting color blobs that glow and swell with activity.",
	draw: drawAmbience,
};

const BATTERY: VisualizerDefinition = {
	id: "battery",
	label: "Battery",
	description: "Radial plasma flares firing from a beating core.",
	draw: drawBattery,
};

export const VISUALIZERS: readonly VisualizerDefinition[] = [BARS_AND_WAVES, AMBIENCE, BATTERY] as const;

export const DEFAULT_VISUALIZER_ID: VisualizerId = "bars-and-waves";

const VISUALIZER_IDS = new Set<string>(VISUALIZERS.map((visualizer) => visualizer.id));

export function isVisualizerId(value: string | null): value is VisualizerId {
	return value !== null && VISUALIZER_IDS.has(value);
}

/** Look up a visualizer, falling back to the default if the id is unknown. */
export function getVisualizer(id: VisualizerId): VisualizerDefinition {
	return VISUALIZERS.find((visualizer) => visualizer.id === id) ?? BARS_AND_WAVES;
}
