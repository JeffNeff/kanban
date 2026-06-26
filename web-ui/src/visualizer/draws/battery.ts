import { rgba, trailFade } from "@/visualizer/draws/draw-utils";
import type { VisualizerDraw } from "@/visualizer/types";

// "Battery" — radial plasma flares shooting from a pulsing core. Each ray's
// length tracks a spectrum bin, the whole fan slowly rotates, and the core
// throbs on the beat. Additive blending gives the hot, glowing WMP look.
export const drawBattery: VisualizerDraw = (ctx, frame, palette, dims, tMs) => {
	const { width: w, height: h } = dims;
	if (w <= 0 || h <= 0) {
		return;
	}

	trailFade(ctx, dims, palette.surface0, 0.22);

	const cx = w * 0.5;
	const cy = h * 0.5;
	const baseLen = Math.min(w, h) * 0.46;
	const bins = frame.spectrum;
	const n = bins.length;
	const rot = tMs * 0.0004;

	ctx.save();
	ctx.globalCompositeOperation = "lighter";
	ctx.lineWidth = Math.max(1, Math.min(w, h) * 0.01);
	ctx.lineCap = "round";
	for (let i = 0; i < n; i++) {
		const angle = (i / n) * Math.PI * 2 + rot;
		const len = baseLen * (0.1 + (bins[i] ?? 0));
		const x2 = cx + Math.cos(angle) * len;
		const y2 = cy + Math.sin(angle) * len;
		const rgb = i % 2 === 0 ? palette.accentRgb : palette.accent2Rgb;
		const grad = ctx.createLinearGradient(cx, cy, x2, y2);
		grad.addColorStop(0, rgba(rgb, 0.7));
		grad.addColorStop(1, rgba(rgb, 0));
		ctx.strokeStyle = grad;
		ctx.beginPath();
		ctx.moveTo(cx, cy);
		ctx.lineTo(x2, y2);
		ctx.stroke();
	}

	// Throbbing core.
	const pulse = 0.5 + 0.5 * Math.sin(frame.beatPhase * Math.PI * 2);
	const coreR = baseLen * (0.06 + 0.08 * pulse + 0.06 * frame.energy);
	const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, coreR);
	core.addColorStop(0, rgba(palette.accent2Rgb, 0.9));
	core.addColorStop(1, rgba(palette.accent2Rgb, 0));
	ctx.fillStyle = core;
	ctx.beginPath();
	ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
	ctx.fill();
	ctx.restore();
};
