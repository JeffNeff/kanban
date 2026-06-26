// Shared types for the Windows Media Player-style visualizers. The engine is
// split into a pure layer (this file, `signal.ts`, `palette.ts`, `registry.ts`,
// `draws/*`) with no React or DOM ownership, and a React layer under
// `components/visualizer/` that owns the canvas + requestAnimationFrame loop.

/** Identifiers for the iconic visualizers we recreate. */
export type VisualizerId = "bars-and-waves" | "ambience" | "battery";

/** Where the visualizer is shown. */
export type VisualizerSurface = "strip" | "overlay" | "both";

/**
 * A single rendered frame of the synthetic signal. The arrays are reused,
 * mutable buffers owned by the signal state — draw functions must read them
 * during the call and must NOT retain references across frames.
 */
export interface VisualizerFrame {
	/** Per-bin spectrum magnitudes, each in `[0, 1]`. */
	readonly spectrum: Float32Array;
	/** Oscilloscope samples, each in `[-1, 1]`. */
	readonly waveform: Float32Array;
	/** Smoothed overall energy in `[0, 1]` (drives amplitude). */
	readonly energy: number;
	/** Sawtooth in `[0, 1)` used to pulse elements on the "beat". */
	readonly beatPhase: number;
}

/** Colors a draw function paints with, derived from the active theme. */
export interface VisualizerPalette {
	readonly accent: string;
	readonly accent2: string;
	readonly accentRgb: readonly [number, number, number];
	readonly accent2Rgb: readonly [number, number, number];
	readonly surface0: string;
	readonly textPrimary: string;
	/** True only for the VibeMogMaxxer (WMP) theme — enables glossy treatments. */
	readonly glossy: boolean;
}

/** Canvas dimensions in CSS pixels (the host pre-applies the DPR transform). */
export interface VisualizerDims {
	readonly width: number;
	readonly height: number;
	readonly dpr: number;
}

/**
 * Paints one frame. The canvas context is pre-transformed so `(0,0)` is the
 * top-left and `dims.width`/`dims.height` are CSS pixels — draw functions ignore
 * DPR. `tMs` is a monotonic timestamp (milliseconds).
 */
export type VisualizerDraw = (
	ctx: CanvasRenderingContext2D,
	frame: VisualizerFrame,
	palette: VisualizerPalette,
	dims: VisualizerDims,
	tMs: number,
) => void;

/** A registered visualizer: stable id, human label, and its draw function. */
export interface VisualizerDefinition {
	readonly id: VisualizerId;
	readonly label: string;
	readonly description: string;
	readonly draw: VisualizerDraw;
}

/** Persisted user preferences for the visualizer feature. */
export interface VisualizerPreferences {
	readonly enabled: boolean;
	readonly visualizerId: VisualizerId;
	readonly surface: VisualizerSurface;
}
