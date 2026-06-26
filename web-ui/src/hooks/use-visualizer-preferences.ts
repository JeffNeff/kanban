import { useCallback, useSyncExternalStore } from "react";

import { LocalStorageKey, readLocalStorageItem, writeLocalStorageItem } from "@/storage/local-storage-store";
import { DEFAULT_VISUALIZER_ID, isVisualizerId } from "@/visualizer/registry";
import type { VisualizerPreferences, VisualizerSurface } from "@/visualizer/types";

// Reactive store for the visualizer preferences, cloned from the `use-theme.ts`
// module-store pattern (useSyncExternalStore + listener set + cross-tab `storage`
// sync). `preview` mutates in memory only (for live settings preview); `save`
// persists. Defaults are ON — the default theme is the WMP one this was built for.

const DEFAULT_PREFERENCES: VisualizerPreferences = {
	enabled: true,
	visualizerId: DEFAULT_VISUALIZER_ID,
	surface: "both",
};

const VISUALIZER_KEYS = new Set<string>([
	LocalStorageKey.VisualizerEnabled,
	LocalStorageKey.VisualizerId,
	LocalStorageKey.VisualizerSurface,
]);

const SURFACES: readonly VisualizerSurface[] = ["strip", "overlay", "both"];

function isVisualizerSurface(value: string | null): value is VisualizerSurface {
	return value !== null && SURFACES.includes(value as VisualizerSurface);
}

const preferenceStoreListeners = new Set<() => void>();
let storageSyncInstalled = false;
let currentPreferences: VisualizerPreferences = readStoredVisualizerPreferences();

export function readStoredVisualizerPreferences(): VisualizerPreferences {
	const enabledRaw = readLocalStorageItem(LocalStorageKey.VisualizerEnabled);
	const idRaw = readLocalStorageItem(LocalStorageKey.VisualizerId);
	const surfaceRaw = readLocalStorageItem(LocalStorageKey.VisualizerSurface);
	return {
		enabled: enabledRaw === null ? DEFAULT_PREFERENCES.enabled : enabledRaw === "true",
		visualizerId: isVisualizerId(idRaw) ? idRaw : DEFAULT_PREFERENCES.visualizerId,
		surface: isVisualizerSurface(surfaceRaw) ? surfaceRaw : DEFAULT_PREFERENCES.surface,
	};
}

function preferencesEqual(a: VisualizerPreferences, b: VisualizerPreferences): boolean {
	return a.enabled === b.enabled && a.visualizerId === b.visualizerId && a.surface === b.surface;
}

function notifyPreferenceStoreListeners(): void {
	for (const listener of preferenceStoreListeners) {
		listener();
	}
}

function readPreferencesSnapshot(): VisualizerPreferences {
	return currentPreferences;
}

function subscribePreferenceStore(listener: () => void): () => void {
	installStorageSyncListener();
	preferenceStoreListeners.add(listener);
	return () => {
		preferenceStoreListeners.delete(listener);
	};
}

function installStorageSyncListener(): void {
	if (storageSyncInstalled || typeof window === "undefined") {
		return;
	}
	storageSyncInstalled = true;
	window.addEventListener("storage", (event) => {
		if (event.key !== null && !VISUALIZER_KEYS.has(event.key)) {
			return;
		}
		const next = readStoredVisualizerPreferences();
		if (preferencesEqual(next, currentPreferences)) {
			return;
		}
		currentPreferences = next;
		notifyPreferenceStoreListeners();
	});
}

function applyPreferenceChange(next: VisualizerPreferences): void {
	if (preferencesEqual(next, currentPreferences)) {
		return;
	}
	currentPreferences = next;
	notifyPreferenceStoreListeners();
}

/** Apply preferences in memory only (live preview) — does not persist. */
export function previewVisualizerPreferences(prefs: VisualizerPreferences): void {
	applyPreferenceChange(prefs);
}

/** Persist preferences to localStorage and apply them. */
export function saveVisualizerPreferences(prefs: VisualizerPreferences): void {
	writeLocalStorageItem(LocalStorageKey.VisualizerEnabled, prefs.enabled ? "true" : "false");
	writeLocalStorageItem(LocalStorageKey.VisualizerId, prefs.visualizerId);
	writeLocalStorageItem(LocalStorageKey.VisualizerSurface, prefs.surface);
	applyPreferenceChange(prefs);
}

export interface UseVisualizerPreferencesResult {
	prefs: VisualizerPreferences;
	setPrefs: (prefs: VisualizerPreferences) => void;
}

export function useVisualizerPreferences(): UseVisualizerPreferencesResult {
	const prefs = useSyncExternalStore(subscribePreferenceStore, readPreferencesSnapshot, readPreferencesSnapshot);
	const setPrefs = useCallback((next: VisualizerPreferences) => {
		saveVisualizerPreferences(next);
	}, []);
	return { prefs, setPrefs };
}
