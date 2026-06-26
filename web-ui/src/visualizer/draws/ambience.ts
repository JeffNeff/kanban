import { rgba, trailFade } from "@/visualizer/draws/draw-utils";
import type { VisualizerDraw } from "@/visualizer/types";

// "Ambience" — slow, overlapping radial color blobs drifting along Lissajous
// paths and blending additively, leaving soft trails. Calm when idle, swelling
// and brightening with energy.
interface Blob {
	readonly ax: number;
	readonly ay: number;
	readonly px: number;
	readonly py: number;
	readonly bin: number;
	readonly useAccent2: boolean;
}

const BLOBS: readonly Blob[] = [
	{ ax: 0.00021, ay: 0.00017, px: 0.0, py: 1.3, bin: 2, useAccent2: false },
	{ ax: 0.00013, ay: 0.00024, px: 2.1, py: 0.4, bin: 6, useAccent2: true },
	{ ax: 0.00027, ay: 0.00011, px: 4.0, py: 3.1, bin: 11, useAccent2: false },
	{ ax: 0.00018, ay: 0.0002, px: 1.0, py: 5.2, bin: 18, useAccent2: true },
];

export const drawAmbience: VisualizerDraw = (ctx, frame, palette, dims, tMs) => {
	const { width: w, height: h } = dims;
	if (w <= 0 || h <= 0) {
		return;
	}

	// Fade the previous frame instead of clearing → trails.
	trailFade(ctx, dims, palette.surface0, 0.14);

	const minSide = Math.min(w, h);
	ctx.save();
	ctx.globalCompositeOperation = "lighter";
	for (const blob of BLOBS) {
		const cx = w * 0.5 + Math.sin(tMs * blob.ax + blob.px) * w * 0.34;
		const cy = h * 0.5 + Math.sin(tMs * blob.ay + blob.py) * h * 0.34;
		const spectrum = frame.spectrum[blob.bin % frame.spectrum.length] ?? 0;
		const radius = minSide * (0.18 + 0.22 * frame.energy + 0.18 * spectrum);
		if (radius <= 0) {
			continue;
		}
		const rgb = blob.useAccent2 ? palette.accent2Rgb : palette.accentRgb;
		const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
		grad.addColorStop(0, rgba(rgb, 0.45));
		grad.addColorStop(0.6, rgba(rgb, 0.14));
		grad.addColorStop(1, rgba(rgb, 0));
		ctx.fillStyle = grad;
		ctx.beginPath();
		ctx.arc(cx, cy, radius, 0, Math.PI * 2);
		ctx.fill();
	}
	ctx.restore();
};
