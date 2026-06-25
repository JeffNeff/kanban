import { type CSSProperties, useMemo } from "react";

import { Dancer } from "@/components/dancers/dancer";
import { danceSpeedDurationMs, DANCERS_MAX_COUNT, DANCERS_MIN_COUNT, type DancersConfig } from "@/components/dancers/dancers-config";
import { useMedia } from "@/utils/react-use";

/**
 * Easter egg: a configurable troupe of silhouette dancers stands along the
 * bottom of the screen and grooves in place. Pointer-events are disabled so it
 * never interferes with the board, and it bails out entirely when the user
 * prefers reduced motion — re-checked live, so toggling the OS setting
 * mid-session immediately stops (or resumes) the dancers. Count/size/colour/tempo
 * come from the {@link DancersConfig} preference; `enabled === false` behaves
 * exactly like reduced motion.
 *
 * Placement is fully deterministic (spread evenly across the width with an
 * index-based wobble), so changing colour/size/speed live never makes the
 * dancers jump — only changing the count re-lays them out.
 */
interface DancerInstance {
	readonly id: number;
	/** Horizontal centre as a viewport-width percentage. */
	readonly leftPct: number;
	/** Negative animation delay (ms) so each dancer is at a different phase. */
	readonly delayMs: number;
	/** Mirror every other dancer for visual variety. */
	readonly flip: boolean;
}

interface DancersOverlayProps {
	readonly config: DancersConfig;
}

export function DancersOverlay({ config }: DancersOverlayProps): React.ReactElement | null {
	const { enabled, count, size, color, speed } = config;
	const reducedMotion = useMedia("(prefers-reduced-motion: reduce)", false);

	const dancers = useMemo<readonly DancerInstance[]>(() => {
		const clampedCount = Math.min(DANCERS_MAX_COUNT, Math.max(DANCERS_MIN_COUNT, Math.round(count)));
		return Array.from({ length: clampedCount }, (_, index) => {
			// Even spacing across the width plus a deterministic wobble so the
			// line never looks robotic, clamped away from the very edges.
			const base = ((index + 0.5) / clampedCount) * 100;
			const wobble = Math.sin(index * 1.7) * 3;
			return {
				id: index,
				leftPct: Math.min(96, Math.max(4, base + wobble)),
				delayMs: -index * 173,
				flip: index % 2 === 1,
			};
		});
	}, [count]);

	if (!enabled || reducedMotion || dancers.length === 0) {
		return null;
	}

	const durationMs = danceSpeedDurationMs(speed);

	return (
		<div aria-hidden="true" className="dancers-overlay">
			{dancers.map((dancer) => (
				<div
					key={dancer.id}
					className="dancer-stage"
					style={
						{
							left: `${dancer.leftPct}%`,
							transform: `translateX(-50%) scale(${size}) scaleX(${dancer.flip ? -1 : 1})`,
							"--dancer-color": color,
							"--dance-duration": `${durationMs}ms`,
							"--dance-delay": `${dancer.delayMs}ms`,
						} as CSSProperties
					}
				>
					<Dancer className="dancer-sprite" />
				</div>
			))}
		</div>
	);
}
