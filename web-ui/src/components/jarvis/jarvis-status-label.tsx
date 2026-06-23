// The Jarvis status line. Announces the current phase to screen readers via an
// aria-live region and uses the shimmer treatment while Jarvis is actively
// thinking or speaking so the transition reads as "working", not stuck.
import type { ReactElement } from "react";

import { ShimmeringText } from "@/components/ui/text-shimmer";
import type { JarvisWidgetPhase } from "@/hooks/use-jarvis-session";

interface JarvisStatusLabelProps {
	phase: JarvisWidgetPhase;
	micMuted: boolean;
	paused: boolean;
	errorMessage: string | null;
}

function resolveLabel(props: JarvisStatusLabelProps): { text: string; shimmer: boolean } {
	const { phase, micMuted, paused, errorMessage } = props;
	if (phase === "error") {
		return { text: errorMessage ?? "Jarvis ran into a problem.", shimmer: false };
	}
	if (paused) {
		return { text: "Paused", shimmer: false };
	}
	switch (phase) {
		case "connecting":
			return { text: "Connecting…", shimmer: true };
		case "user-speaking":
			return { text: micMuted ? "Mic muted" : "Listening to you…", shimmer: false };
		case "thinking":
			return { text: "Thinking…", shimmer: true };
		case "jarvis-speaking":
			return { text: "Speaking…", shimmer: true };
		case "listening":
			return { text: micMuted ? "Mic muted" : "Listening", shimmer: false };
		default:
			return { text: micMuted ? "Mic muted" : "Idle", shimmer: false };
	}
}

export function JarvisStatusLabel(props: JarvisStatusLabelProps): ReactElement {
	const { text, shimmer } = resolveLabel(props);
	return (
		<div role="status" aria-live="polite" className="text-sm font-medium text-text-primary">
			{shimmer ? <ShimmeringText text={text} className="text-sm font-medium" /> : <span>{text}</span>}
		</div>
	);
}
