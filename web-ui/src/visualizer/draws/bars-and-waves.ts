import { rgba } from "@/visualizer/draws/draw-utils";
import type { VisualizerDraw } from "@/visualizer/types";

// "Bars and Waves" — the signature WMP visualizer: a bottom-anchored spectrum
// analyzer (aqua→teal gradient bars with bright caps) plus an oscilloscope trace
// of the waveform across the upper third.
export const drawBarsAndWaves: VisualizerDraw = (ctx, frame, palette, dims) => {
	const { width: w, height: h } = dims;
	if (w <= 0 || h <= 0) {
		return;
	}

	// Solid clear (this visualizer reads best crisp, not trailed).
	ctx.fillStyle = palette.surface0;
	ctx.fillRect(0, 0, w, h);

	const bins = frame.spectrum;
	const n = bins.length;
	const barW = w / n;
	const gap = Math.min(barW * 0.28, 2);
	const maxBarH = h * 0.78;

	const grad = ctx.createLinearGradient(0, h, 0, h - maxBarH);
	grad.addColorStop(0, palette.accent);
	grad.addColorStop(1, palette.accent2);

	ctx.save();
	if (palette.glossy) {
		ctx.shadowColor = rgba(palette.accentRgb, 0.5);
		ctx.shadowBlur = Math.max(2, h * 0.04);
	}
	ctx.fillStyle = grad;
	for (let i = 0; i < n; i++) {
		const barH = (bins[i] ?? 0) * maxBarH;
		if (barH <= 0.5) {
			continue;
		}
		ctx.fillRect(i * barW + gap * 0.5, h - barH, barW - gap, barH);
	}
	ctx.restore();

	// Bright caps sitting just above each bar top.
	ctx.fillStyle = rgba(palette.accent2Rgb, 0.95);
	const capH = Math.max(1, h * 0.02);
	for (let i = 0; i < n; i++) {
		const barH = (bins[i] ?? 0) * maxBarH;
		if (barH <= 0.5) {
			continue;
		}
		ctx.fillRect(i * barW + gap * 0.5, h - barH - capH - 1, barW - gap, capH);
	}

	// Oscilloscope across the upper third.
	const wave = frame.waveform;
	const samples = wave.length;
	const midY = h * 0.3;
	const amp = h * 0.22;
	ctx.beginPath();
	for (let k = 0; k < samples; k++) {
		const x = (k / (samples - 1)) * w;
		const y = midY + (wave[k] ?? 0) * amp;
		if (k === 0) {
			ctx.moveTo(x, y);
		} else {
			ctx.lineTo(x, y);
		}
	}
	ctx.lineWidth = Math.max(1, h * 0.012);
	ctx.strokeStyle = rgba(palette.accent2Rgb, 0.9);
	if (palette.glossy) {
		ctx.shadowColor = rgba(palette.accent2Rgb, 0.6);
		ctx.shadowBlur = Math.max(2, h * 0.03);
	}
	ctx.stroke();
};
