import { type CSSProperties, useCallback, useEffect, useState } from "react";

import { NyanCat } from "@/components/nyan-cat/nyan-cat";
import { useMedia } from "@/utils/react-use";

/**
 * Easter egg: every so often a Nyan Cat soars across the screen, left→right, at
 * a random height/speed/size, then removes itself. Pointer-events are disabled
 * so it never interferes with the board, and it bails out entirely when the user
 * prefers reduced motion — re-checked live, so toggling the OS setting
 * mid-session immediately stops (or resumes) the cats.
 */
interface FlyingCat {
	readonly id: number;
	/** Vertical position as a viewport-height percentage. */
	readonly top: number;
	readonly durationMs: number;
	readonly scale: number;
}

const FIRST_DELAY_MIN_MS = 2_000;
const FIRST_DELAY_JITTER_MS = 3_000;
const GAP_MIN_MS = 7_000;
const GAP_JITTER_MS = 16_000;
const FLIGHT_MIN_MS = 5_000;
const FLIGHT_JITTER_MS = 4_000;

export function NyanCatOverlay(): React.ReactElement | null {
	const [cats, setCats] = useState<readonly FlyingCat[]>([]);
	const reducedMotion = useMedia("(prefers-reduced-motion: reduce)", false);

	useEffect(() => {
		if (typeof window === "undefined") {
			return;
		}
		// Re-runs whenever reduced-motion toggles: when it turns on, stop
		// spawning and clear any cats currently in flight.
		if (reducedMotion) {
			setCats([]);
			return;
		}

		let cancelled = false;
		let timer = 0;
		let nextId = 0;

		const spawn = (): void => {
			if (cancelled) {
				return;
			}
			setCats((current) => [
				...current,
				{
					id: nextId++,
					top: 6 + Math.random() * 80,
					durationMs: FLIGHT_MIN_MS + Math.random() * FLIGHT_JITTER_MS,
					scale: 0.6 + Math.random() * 0.6,
				},
			]);
			timer = window.setTimeout(spawn, GAP_MIN_MS + Math.random() * GAP_JITTER_MS);
		};

		timer = window.setTimeout(spawn, FIRST_DELAY_MIN_MS + Math.random() * FIRST_DELAY_JITTER_MS);
		return () => {
			cancelled = true;
			window.clearTimeout(timer);
		};
	}, [reducedMotion]);

	const remove = useCallback((id: number) => {
		setCats((current) => current.filter((cat) => cat.id !== id));
	}, []);

	if (cats.length === 0) {
		return null;
	}

	return (
		<div aria-hidden="true" className="nyan-overlay">
			{cats.map((cat) => (
				<div
					key={cat.id}
					className="nyan-flyer"
					style={
						{
							top: `${cat.top}vh`,
							animationDuration: `${cat.durationMs}ms`,
							"--nyan-scale": cat.scale,
						} as CSSProperties
					}
					onAnimationEnd={(event) => {
						// The sprite's bob/gallop loops are infinite, so only the
						// finite cross-screen flight ends — but guard by name in case
						// a child ever emits a finite animationend that bubbles up.
						if (event.animationName === "nyan-fly") {
							remove(cat.id);
						}
					}}
				>
					<NyanCat className="nyan-cat-sprite" />
				</div>
			))}
		</div>
	);
}
