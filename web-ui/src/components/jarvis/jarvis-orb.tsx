// The Jarvis status orb: a single glanceable indicator of the voice session's
// phase. Color maps to a `status-*` design token; a breathing `status-blue` pulse
// is the open-mic privacy cue (always-listening), and a dimmed `MicOff` replaces
// it when the mic is muted. Amplitude (input/output level) drives a subtle scale
// so the orb feels alive while either party speaks. Honors reduced-motion.
import { AlertTriangle, AudioLines, Loader2, Mic, MicOff } from "lucide-react";
import { motion } from "motion/react";
import type { ReactElement } from "react";
import { useEffect, useState } from "react";

import { cn } from "@/components/ui/cn";
import type { JarvisWidgetPhase } from "@/hooks/use-jarvis-session";
import type { JarvisRealtimeAudioLevels } from "@/jarvis/realtime/jarvis-realtime-transport";
import { useMedia } from "@/utils/react-use";

interface JarvisOrbProps {
	phase: JarvisWidgetPhase;
	/**
	 * Subscribe to live audio levels. The orb owns the resulting level state so
	 * only this leaf re-renders on the ~11×/s level stream — never its ancestors.
	 */
	subscribeLevels: (listener: (levels: JarvisRealtimeAudioLevels) => void) => () => void;
	micMuted: boolean;
	/** Briefly true when a proactive announcement is queued/spoken. */
	proactivePending: boolean;
	size?: number;
}

interface OrbVisual {
	colorVar: string;
	tintClass: string;
	icon: ReactElement;
	breathing: boolean;
}

function resolveVisual(phase: JarvisWidgetPhase, micMuted: boolean, iconSize: number): OrbVisual {
	if (micMuted) {
		return {
			colorVar: "var(--color-text-tertiary)",
			tintClass: "text-text-tertiary",
			icon: <MicOff size={iconSize} />,
			breathing: false,
		};
	}
	switch (phase) {
		case "connecting":
			return {
				colorVar: "var(--color-status-blue)",
				tintClass: "text-status-blue",
				icon: <Loader2 size={iconSize} className="animate-spin" />,
				breathing: false,
			};
		case "user-speaking":
			return {
				colorVar: "var(--color-status-blue)",
				tintClass: "text-status-blue",
				icon: <Mic size={iconSize} />,
				breathing: false,
			};
		case "thinking":
			return {
				colorVar: "var(--color-status-purple)",
				tintClass: "text-status-purple",
				icon: <Loader2 size={iconSize} className="animate-spin" />,
				breathing: false,
			};
		case "jarvis-speaking":
			return {
				colorVar: "var(--color-status-green)",
				tintClass: "text-status-green",
				icon: <AudioLines size={iconSize} />,
				breathing: false,
			};
		case "error":
			return {
				colorVar: "var(--color-status-red)",
				tintClass: "text-status-red",
				icon: <AlertTriangle size={iconSize} />,
				breathing: false,
			};
		case "listening":
			return {
				colorVar: "var(--color-status-blue)",
				tintClass: "text-status-blue",
				icon: <Mic size={iconSize} />,
				breathing: true,
			};
		default:
			return {
				colorVar: "var(--color-text-tertiary)",
				tintClass: "text-text-tertiary",
				icon: <Mic size={iconSize} />,
				breathing: false,
			};
	}
}

export function JarvisOrb({
	phase,
	subscribeLevels,
	micMuted,
	proactivePending,
	size = 44,
}: JarvisOrbProps): ReactElement {
	const reducedMotion = useMedia("(prefers-reduced-motion: reduce)", false);
	const [level, setLevel] = useState(0);
	useEffect(() => {
		return subscribeLevels((levels) => {
			setLevel(Math.max(levels.input, levels.output));
		});
	}, [subscribeLevels]);
	const iconSize = Math.round(size * 0.4);
	const visual = resolveVisual(phase, micMuted, iconSize);
	const clampedLevel = Math.max(0, Math.min(1, level));
	// Amplitude lifts the core slightly while speech is flowing.
	const amplitudeScale = reducedMotion ? 1 : 1 + clampedLevel * 0.28;
	const glowStrength = reducedMotion ? 4 : 6 + clampedLevel * 18;

	return (
		<div className="relative inline-flex items-center justify-center" style={{ width: size, height: size }}>
			{/* Breathing privacy halo — present only while the mic is open and idle-listening. */}
			{visual.breathing && !reducedMotion ? (
				<motion.span
					aria-hidden
					className="absolute inset-0 rounded-full"
					style={{ backgroundColor: visual.colorVar }}
					initial={{ opacity: 0.18, scale: 1 }}
					animate={{ opacity: [0.18, 0.34, 0.18], scale: [1, 1.18, 1] }}
					transition={{ duration: 2.4, repeat: Number.POSITIVE_INFINITY, ease: "easeInOut" }}
				/>
			) : null}
			{/* Proactive-pending cue ring (gold flash). */}
			{proactivePending ? (
				<motion.span
					aria-hidden
					className="absolute inset-0 rounded-full"
					style={{ boxShadow: "0 0 0 2px var(--color-status-gold)" }}
					initial={{ opacity: 0 }}
					animate={reducedMotion ? { opacity: 0.9 } : { opacity: [0, 0.9, 0] }}
					transition={{ duration: 1.4, repeat: reducedMotion ? 0 : Number.POSITIVE_INFINITY, ease: "easeInOut" }}
				/>
			) : null}
			<motion.span
				className={cn(
					"relative inline-flex items-center justify-center rounded-full border border-border-bright bg-surface-2",
					visual.tintClass,
				)}
				style={{
					width: size,
					height: size,
					boxShadow: `0 0 ${glowStrength}px ${visual.colorVar}`,
				}}
				animate={{ scale: amplitudeScale }}
				transition={{ type: "spring", stiffness: 320, damping: 22 }}
			>
				{visual.icon}
			</motion.span>
		</div>
	);
}
