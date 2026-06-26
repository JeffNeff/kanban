import type { VisualizerDims } from "@/visualizer/types";

// Tiny shared helpers so each draw function stays small and self-contained.

export function clamp01(value: number): number {
	return value < 0 ? 0 : value > 1 ? 1 : value;
}

export function lerp(a: number, b: number, t: number): number {
	return a + (b - a) * t;
}

export function rgba(rgb: readonly [number, number, number], alpha: number): string {
	return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

/**
 * Paint a low-alpha fill of the background color over the whole canvas to fade
 * the previous frame, leaving motion trails instead of fully clearing. Cheaper
 * and prettier than per-element blur for the flowing visualizers.
 */
export function trailFade(ctx: CanvasRenderingContext2D, dims: VisualizerDims, color: string, alpha: number): void {
	ctx.save();
	ctx.globalAlpha = alpha;
	ctx.fillStyle = color;
	ctx.fillRect(0, 0, dims.width, dims.height);
	ctx.restore();
}
