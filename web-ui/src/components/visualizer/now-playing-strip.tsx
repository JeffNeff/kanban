import { VisualizerCanvas } from "@/components/visualizer/visualizer-canvas";
import { useVisualizerEnergyRef } from "@/hooks/use-activity-energy";
import { useVisualizerPreferences } from "@/hooks/use-visualizer-preferences";

interface NowPlayingStripProps {
	/** Expand into the full-screen "Now Playing" overlay. */
	readonly onExpand: () => void;
}

/**
 * The always-on mini visualizer docked in the WMP top bar. Renders nothing when
 * the visualizer is disabled or set to overlay-only. Click (or Enter) expands it
 * into the full-screen overlay, just like opening WMP's Now Playing view.
 */
export function NowPlayingStrip({ onExpand }: NowPlayingStripProps): React.ReactElement | null {
	const { prefs } = useVisualizerPreferences();
	const energyRef = useVisualizerEnergyRef();

	if (!prefs.enabled || prefs.surface === "overlay") {
		return null;
	}

	return (
		<button
			type="button"
			onClick={onExpand}
			title="Now Playing — expand visualizer"
			aria-label="Open Now Playing visualizer"
			className="kb-now-playing-strip relative h-6 w-28 shrink-0 overflow-hidden rounded border border-border bg-surface-0 transition-colors hover:border-border-bright focus:outline-none focus:ring-2 focus:ring-border-focus"
		>
			<VisualizerCanvas
				visualizerId={prefs.visualizerId}
				energyRef={energyRef}
				className="h-full w-full"
				dprCap={1.5}
			/>
		</button>
	);
}
