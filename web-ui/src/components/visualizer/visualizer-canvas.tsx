import { type RefObject, useEffect, useRef } from "react";

import { cn } from "@/components/ui/cn";
import { useTheme } from "@/hooks/use-theme";
import { useMeasure, useMedia } from "@/utils/react-use";
import { readVisualizerPalette } from "@/visualizer/palette";
import { getVisualizer } from "@/visualizer/registry";
import { createSignalState, sampleSignal } from "@/visualizer/signal";
import type { VisualizerDims, VisualizerId, VisualizerPalette } from "@/visualizer/types";

interface VisualizerCanvasProps {
	readonly visualizerId: VisualizerId;
	/** Live activity energy (0..1), read every frame without re-rendering. */
	readonly energyRef: RefObject<number>;
	readonly className?: string;
	/** Cap on device-pixel-ratio for the backing store (perf). */
	readonly dprCap?: number;
}

/**
 * The reusable host: owns the canvas and the single requestAnimationFrame loop,
 * and delegates painting to the selected visualizer. Drawing is imperative —
 * React never re-renders per frame. The loop pauses (and draws one calm static
 * frame) when the user prefers reduced motion; hidden tabs are handled by the
 * browser throttling rAF automatically.
 */
export function VisualizerCanvas({
	visualizerId,
	energyRef,
	className,
	dprCap = 2,
}: VisualizerCanvasProps): React.ReactElement {
	const canvasRef = useRef<HTMLCanvasElement | null>(null);
	const [measureRef, { width, height }] = useMeasure<HTMLDivElement>();
	const { themeId } = useTheme();
	const reducedMotion = useMedia("(prefers-reduced-motion: reduce)", false);

	// State that must survive a pause/resume cycle so the animation phase and
	// palette don't reset jarringly.
	const signalStateRef = useRef(createSignalState());
	const paletteRef = useRef<VisualizerPalette>(readVisualizerPalette(themeId));
	const dimsRef = useRef<VisualizerDims>({ width: 0, height: 0, dpr: 1 });
	const rafRef = useRef<number>(0);

	// Recompute the palette when the theme changes — no loop teardown, no flicker.
	useEffect(() => {
		paletteRef.current = readVisualizerPalette(themeId);
	}, [themeId]);

	// Resize the backing store on measured-size changes only (never per frame).
	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas || width <= 0 || height <= 0) {
			return;
		}
		const deviceRatio = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
		const dpr = Math.min(deviceRatio, dprCap);
		canvas.width = Math.round(width * dpr);
		canvas.height = Math.round(height * dpr);
		const ctx = canvas.getContext("2d");
		ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
		dimsRef.current = { width, height, dpr };
	}, [width, height, dprCap]);

	// The single animation loop. Re-runs (cancelling the prior rAF first) whenever
	// the visualizer or reduced-motion preference changes, so there is never more
	// than one loop in flight.
	useEffect(() => {
		if (reducedMotion) {
			return;
		}
		const ctx = canvasRef.current?.getContext("2d");
		if (!ctx) {
			return;
		}
		let active = true;
		const frame = (tMs: number): void => {
			if (!active) {
				return;
			}
			const dims = dimsRef.current;
			if (dims.width > 0 && dims.height > 0) {
				const signalFrame = sampleSignal(signalStateRef.current, tMs, energyRef.current ?? 0);
				getVisualizer(visualizerId).draw(ctx, signalFrame, paletteRef.current, dims, tMs);
			}
			rafRef.current = requestAnimationFrame(frame);
		};
		rafRef.current = requestAnimationFrame(frame);
		return () => {
			active = false;
			cancelAnimationFrame(rafRef.current);
		};
	}, [visualizerId, reducedMotion, energyRef]);

	// While paused (reduced motion), paint one calm static frame instead of a
	// frozen mid-animation image or a blank canvas.
	useEffect(() => {
		if (!reducedMotion) {
			return;
		}
		const ctx = canvasRef.current?.getContext("2d");
		const dims = dimsRef.current;
		if (!ctx || dims.width <= 0 || dims.height <= 0) {
			return;
		}
		const staticFrame = sampleSignal(createSignalState(), 0, 0);
		getVisualizer(visualizerId).draw(ctx, staticFrame, paletteRef.current, dims, 0);
	}, [reducedMotion, visualizerId, width, height, themeId]);

	return (
		<div ref={measureRef} className={cn("relative overflow-hidden", className)}>
			<canvas ref={canvasRef} className="block h-full w-full" />
		</div>
	);
}
