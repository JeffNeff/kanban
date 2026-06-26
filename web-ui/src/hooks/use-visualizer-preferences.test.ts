import { beforeEach, describe, expect, it } from "vitest";
import {
	previewVisualizerPreferences,
	readStoredVisualizerPreferences,
	saveVisualizerPreferences,
} from "@/hooks/use-visualizer-preferences";
import { LocalStorageKey } from "@/storage/local-storage-store";

describe("visualizer preferences store", () => {
	beforeEach(() => {
		window.localStorage.clear();
	});

	it("returns defaults (enabled, bars-and-waves, both) when nothing is stored", () => {
		expect(readStoredVisualizerPreferences()).toEqual({
			enabled: true,
			visualizerId: "bars-and-waves",
			surface: "both",
		});
	});

	it("falls back to defaults for invalid stored values", () => {
		window.localStorage.setItem(LocalStorageKey.VisualizerEnabled, "false");
		window.localStorage.setItem(LocalStorageKey.VisualizerId, "garbage");
		window.localStorage.setItem(LocalStorageKey.VisualizerSurface, "garbage");
		expect(readStoredVisualizerPreferences()).toEqual({
			enabled: false,
			visualizerId: "bars-and-waves",
			surface: "both",
		});
	});

	it("persists all three keys on save and round-trips them", () => {
		saveVisualizerPreferences({ enabled: false, visualizerId: "battery", surface: "overlay" });
		expect(window.localStorage.getItem(LocalStorageKey.VisualizerEnabled)).toBe("false");
		expect(window.localStorage.getItem(LocalStorageKey.VisualizerId)).toBe("battery");
		expect(window.localStorage.getItem(LocalStorageKey.VisualizerSurface)).toBe("overlay");
		expect(readStoredVisualizerPreferences()).toEqual({
			enabled: false,
			visualizerId: "battery",
			surface: "overlay",
		});
	});

	it("preview does not persist", () => {
		previewVisualizerPreferences({ enabled: false, visualizerId: "ambience", surface: "strip" });
		expect(window.localStorage.getItem(LocalStorageKey.VisualizerId)).toBeNull();
		expect(readStoredVisualizerPreferences().visualizerId).toBe("bars-and-waves");
	});
});
