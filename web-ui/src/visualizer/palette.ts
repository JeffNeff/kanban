import type { ThemeId } from "@/hooks/use-theme";
import type { VisualizerPalette } from "@/visualizer/types";

// Visualizer colors are read from the active theme's CSS custom properties so
// the bars/blobs/flares match the theme accents everywhere. The glossy WMP
// treatment is gated on the VibeMogMaxxer theme via `glossy`.

const FALLBACK_ACCENT = "#2FB7FF"; // WMP aqua
const FALLBACK_ACCENT2 = "#44E0B0"; // visualizer teal-green
const FALLBACK_SURFACE0 = "#0A1326";
const FALLBACK_TEXT = "#EAF4FF";

function hexToRgb(hex: string): readonly [number, number, number] | null {
	const raw = hex.trim().replace(/^#/, "");
	// Expand a 3-digit shorthand to the full 6-digit form (no indexed access so
	// `noUncheckedIndexedAccess` stays happy).
	const full =
		raw.length === 3
			? raw
					.split("")
					.map((char) => char + char)
					.join("")
			: raw;
	if (full.length !== 6) {
		return null;
	}
	const r = Number.parseInt(full.slice(0, 2), 16);
	const g = Number.parseInt(full.slice(2, 4), 16);
	const b = Number.parseInt(full.slice(4, 6), 16);
	return Number.isNaN(r + g + b) ? null : [r, g, b];
}

function readCssVar(styles: CSSStyleDeclaration, name: string, fallback: string): string {
	const raw = styles.getPropertyValue(name).trim();
	return raw === "" ? fallback : raw;
}

/** Read the visualizer palette from the document's computed styles. */
export function readVisualizerPalette(themeId: ThemeId): VisualizerPalette {
	const glossy = themeId === "vibemogmaxxer";
	if (typeof document === "undefined" || typeof getComputedStyle !== "function") {
		return {
			accent: FALLBACK_ACCENT,
			accent2: FALLBACK_ACCENT2,
			accentRgb: hexToRgb(FALLBACK_ACCENT) ?? [47, 183, 255],
			accent2Rgb: hexToRgb(FALLBACK_ACCENT2) ?? [68, 224, 176],
			surface0: FALLBACK_SURFACE0,
			textPrimary: FALLBACK_TEXT,
			glossy,
		};
	}

	const styles = getComputedStyle(document.documentElement);
	const accent = readCssVar(styles, "--color-accent", FALLBACK_ACCENT);
	const accent2 = readCssVar(styles, "--color-accent-2", FALLBACK_ACCENT2);
	const surface0 = readCssVar(styles, "--color-surface-0", FALLBACK_SURFACE0);
	const textPrimary = readCssVar(styles, "--color-text-primary", FALLBACK_TEXT);

	return {
		accent,
		accent2,
		accentRgb: hexToRgb(accent) ?? hexToRgb(FALLBACK_ACCENT) ?? [47, 183, 255],
		accent2Rgb: hexToRgb(accent2) ?? hexToRgb(FALLBACK_ACCENT2) ?? [68, 224, 176],
		surface0,
		textPrimary,
		glossy,
	};
}
