// Single source of truth for the Nyan Cat easter-egg cadence. Shared by the
// overlay (which reads the spawn timings) and the settings dialog (which renders
// the preset picker), so the two can never drift.

export type NyanCatFrequency = "off" | "rare" | "occasional" | "frequent" | "chaos";

export const DEFAULT_NYAN_CAT_FREQUENCY: NyanCatFrequency = "occasional";

/** Spawn timings for a frequency preset (everything but `off`, which never spawns). */
export interface NyanCatSpawnConfig {
	/** Minimum delay before the first cat after the overlay mounts. */
	readonly firstDelayMinMs: number;
	/** Random extra delay added on top of `firstDelayMinMs`. */
	readonly firstDelayJitterMs: number;
	/** Minimum gap between consecutive cats. */
	readonly gapMinMs: number;
	/** Random extra gap added on top of `gapMinMs`. */
	readonly gapJitterMs: number;
}

// `occasional` holds the exact constants the overlay shipped with (~7–23s gap).
export const NYAN_CAT_SPAWN_CONFIG: Record<Exclude<NyanCatFrequency, "off">, NyanCatSpawnConfig> = {
	rare: { firstDelayMinMs: 5_000, firstDelayJitterMs: 5_000, gapMinMs: 30_000, gapJitterMs: 30_000 },
	occasional: { firstDelayMinMs: 2_000, firstDelayJitterMs: 3_000, gapMinMs: 7_000, gapJitterMs: 16_000 },
	frequent: { firstDelayMinMs: 1_000, firstDelayJitterMs: 2_000, gapMinMs: 3_000, gapJitterMs: 5_000 },
	chaos: { firstDelayMinMs: 500, firstDelayJitterMs: 1_000, gapMinMs: 1_000, gapJitterMs: 2_000 },
};

/** Presets in display order, with the labels/hints shown in the settings picker. */
export const NYAN_CAT_FREQUENCIES: readonly { id: NyanCatFrequency; label: string; description: string }[] = [
	{ id: "off", label: "Off", description: "No cats" },
	{ id: "rare", label: "Rare", description: "Every ~30–60s" },
	{ id: "occasional", label: "Occasional", description: "Every ~7–23s" },
	{ id: "frequent", label: "Frequent", description: "Every ~3–8s" },
	{ id: "chaos", label: "Chaos", description: "Every ~1–3s" },
] as const;

const NYAN_CAT_FREQUENCY_IDS = new Set<string>(NYAN_CAT_FREQUENCIES.map((preset) => preset.id));

export function isNyanCatFrequency(value: string): value is NyanCatFrequency {
	return NYAN_CAT_FREQUENCY_IDS.has(value);
}
