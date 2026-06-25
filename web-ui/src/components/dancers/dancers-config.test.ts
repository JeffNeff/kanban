import { describe, expect, it } from "vitest";

import {
	areDancersConfigsEqual,
	DANCE_SPEEDS,
	DANCERS_MAX_COUNT,
	DANCERS_MAX_SIZE,
	DANCERS_MIN_COUNT,
	DANCERS_MIN_SIZE,
	danceSpeedDurationMs,
	DEFAULT_DANCERS_CONFIG,
	isDanceSpeed,
	isHexColor,
	normalizeDancersConfig,
} from "@/components/dancers/dancers-config";

describe("dancers-config", () => {
	it("ships a default that is already valid (a no-op through normalize)", () => {
		expect(normalizeDancersConfig(DEFAULT_DANCERS_CONFIG)).toEqual(DEFAULT_DANCERS_CONFIG);
		expect(DEFAULT_DANCERS_CONFIG.count).toBeGreaterThanOrEqual(DANCERS_MIN_COUNT);
		expect(DEFAULT_DANCERS_CONFIG.count).toBeLessThanOrEqual(DANCERS_MAX_COUNT);
		expect(DEFAULT_DANCERS_CONFIG.size).toBeGreaterThanOrEqual(DANCERS_MIN_SIZE);
		expect(DEFAULT_DANCERS_CONFIG.size).toBeLessThanOrEqual(DANCERS_MAX_SIZE);
		expect(isDanceSpeed(DEFAULT_DANCERS_CONFIG.speed)).toBe(true);
		expect(isHexColor(DEFAULT_DANCERS_CONFIG.color)).toBe(true);
		// Opt-in: nothing renders until the user turns it on.
		expect(DEFAULT_DANCERS_CONFIG.enabled).toBe(false);
	});

	it("orders tempo presets slowest → fastest (durations strictly decrease)", () => {
		expect(DANCE_SPEEDS.map((preset) => preset.id)).toEqual(["chill", "groovy", "hyper"]);
		expect(danceSpeedDurationMs("chill")).toBeGreaterThan(danceSpeedDurationMs("groovy"));
		expect(danceSpeedDurationMs("groovy")).toBeGreaterThan(danceSpeedDurationMs("hyper"));
		for (const preset of DANCE_SPEEDS) {
			expect(danceSpeedDurationMs(preset.id)).toBe(preset.durationMs);
			expect(preset.durationMs).toBeGreaterThan(0);
		}
	});

	it("clamps count and size into range and rounds the count", () => {
		expect(normalizeDancersConfig({ count: 999 }).count).toBe(DANCERS_MAX_COUNT);
		expect(normalizeDancersConfig({ count: -4 }).count).toBe(DANCERS_MIN_COUNT);
		expect(normalizeDancersConfig({ count: 3.7 }).count).toBe(4);
		expect(normalizeDancersConfig({ size: 99 }).size).toBe(DANCERS_MAX_SIZE);
		expect(normalizeDancersConfig({ size: 0 }).size).toBe(DANCERS_MIN_SIZE);
	});

	it("falls back to defaults for invalid colour / speed / non-finite numbers", () => {
		expect(normalizeDancersConfig({ color: "not-a-color" }).color).toBe(DEFAULT_DANCERS_CONFIG.color);
		expect(normalizeDancersConfig({ color: "#abc" }).color).toBe("#abc");
		expect(normalizeDancersConfig({ speed: "turbo" }).speed).toBe(DEFAULT_DANCERS_CONFIG.speed);
		expect(normalizeDancersConfig({ count: Number.NaN }).count).toBe(DEFAULT_DANCERS_CONFIG.count);
		expect(normalizeDancersConfig({ size: Number.POSITIVE_INFINITY }).size).toBe(DEFAULT_DANCERS_CONFIG.size);
	});

	it("normalizes malformed / partial / nullish input into a full config", () => {
		expect(normalizeDancersConfig(null)).toEqual(DEFAULT_DANCERS_CONFIG);
		expect(normalizeDancersConfig(undefined)).toEqual(DEFAULT_DANCERS_CONFIG);
		expect(normalizeDancersConfig("garbage")).toEqual(DEFAULT_DANCERS_CONFIG);
		expect(normalizeDancersConfig(42)).toEqual(DEFAULT_DANCERS_CONFIG);
		expect(normalizeDancersConfig({ enabled: true })).toEqual({ ...DEFAULT_DANCERS_CONFIG, enabled: true });
	});

	it("validates hex colours and dance-speed ids", () => {
		expect(isHexColor("#FF3DA5")).toBe(true);
		expect(isHexColor("#abc")).toBe(true);
		expect(isHexColor("FF3DA5")).toBe(false);
		expect(isHexColor("#GGGGGG")).toBe(false);
		expect(isHexColor("#1234")).toBe(false);
		expect(isHexColor(123)).toBe(false);

		expect(isDanceSpeed("groovy")).toBe(true);
		expect(isDanceSpeed("HYPER")).toBe(false);
		expect(isDanceSpeed("")).toBe(false);
		expect(isDanceSpeed(null)).toBe(false);
	});

	it("compares configs field-by-field", () => {
		expect(areDancersConfigsEqual(DEFAULT_DANCERS_CONFIG, { ...DEFAULT_DANCERS_CONFIG })).toBe(true);
		expect(areDancersConfigsEqual(DEFAULT_DANCERS_CONFIG, { ...DEFAULT_DANCERS_CONFIG, count: 8 })).toBe(false);
		expect(areDancersConfigsEqual(DEFAULT_DANCERS_CONFIG, { ...DEFAULT_DANCERS_CONFIG, color: "#000000" })).toBe(
			false,
		);
	});
});
