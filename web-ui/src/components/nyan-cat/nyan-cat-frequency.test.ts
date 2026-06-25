import { describe, expect, it } from "vitest";

import {
	DEFAULT_NYAN_CAT_FREQUENCY,
	isNyanCatFrequency,
	NYAN_CAT_FREQUENCIES,
	NYAN_CAT_SPAWN_CONFIG,
} from "@/components/nyan-cat/nyan-cat-frequency";

describe("nyan-cat-frequency", () => {
	it("exposes a spawn config for every preset except 'off'", () => {
		for (const preset of NYAN_CAT_FREQUENCIES) {
			if (preset.id === "off") {
				expect(preset.id in NYAN_CAT_SPAWN_CONFIG).toBe(false);
				continue;
			}
			const timing = NYAN_CAT_SPAWN_CONFIG[preset.id];
			expect(timing.firstDelayMinMs).toBeGreaterThan(0);
			expect(timing.gapMinMs).toBeGreaterThan(0);
			expect(timing.firstDelayJitterMs).toBeGreaterThanOrEqual(0);
			expect(timing.gapJitterMs).toBeGreaterThanOrEqual(0);
		}
	});

	it("orders presets from off → slowest → fastest cadence", () => {
		expect(NYAN_CAT_FREQUENCIES.map((preset) => preset.id)).toEqual([
			"off",
			"rare",
			"occasional",
			"frequent",
			"chaos",
		]);
		// Smaller gap = more frequent: gaps strictly decrease from rare → chaos.
		expect(NYAN_CAT_SPAWN_CONFIG.rare.gapMinMs).toBeGreaterThan(NYAN_CAT_SPAWN_CONFIG.occasional.gapMinMs);
		expect(NYAN_CAT_SPAWN_CONFIG.occasional.gapMinMs).toBeGreaterThan(NYAN_CAT_SPAWN_CONFIG.frequent.gapMinMs);
		expect(NYAN_CAT_SPAWN_CONFIG.frequent.gapMinMs).toBeGreaterThan(NYAN_CAT_SPAWN_CONFIG.chaos.gapMinMs);
	});

	it("preserves the original cadence as the default ('occasional')", () => {
		expect(DEFAULT_NYAN_CAT_FREQUENCY).toBe("occasional");
		expect(NYAN_CAT_SPAWN_CONFIG.occasional).toEqual({
			firstDelayMinMs: 2_000,
			firstDelayJitterMs: 3_000,
			gapMinMs: 7_000,
			gapJitterMs: 16_000,
		});
	});

	it("recognizes valid frequency ids and rejects everything else", () => {
		expect(isNyanCatFrequency("occasional")).toBe(true);
		expect(isNyanCatFrequency("off")).toBe(true);
		expect(isNyanCatFrequency(DEFAULT_NYAN_CAT_FREQUENCY)).toBe(true);
		expect(isNyanCatFrequency("")).toBe(false);
		expect(isNyanCatFrequency("turbo")).toBe(false);
		expect(isNyanCatFrequency("OCCASIONAL")).toBe(false);
	});
});
