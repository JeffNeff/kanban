import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import { VisualizerCanvas } from "@/components/visualizer/visualizer-canvas";
import { useVisualizerEnergyRef } from "@/hooks/use-activity-energy";
import { useVisualizerPreferences } from "@/hooks/use-visualizer-preferences";
import { useMedia, useWindowEvent } from "@/utils/react-use";
import { getVisualizer, VISUALIZERS } from "@/visualizer/registry";

interface NowPlayingOverlayProps {
	readonly open: boolean;
	readonly onClose: () => void;
}

/**
 * The full-screen "Now Playing" visualization, summoned from the top-bar strip.
 * Mounted at the app root (like the Nyan Cat overlay) but with pointer events so
 * its controls work. `Esc`, the close button, and a backdrop click all dismiss
 * it; the inline picker swaps (and persists) the active visualizer.
 */
export function NowPlayingOverlay({ open, onClose }: NowPlayingOverlayProps): React.ReactElement | null {
	const { prefs, setPrefs } = useVisualizerPreferences();
	const energyRef = useVisualizerEnergyRef();
	const reducedMotion = useMedia("(prefers-reduced-motion: reduce)", false);

	useWindowEvent(
		"keydown",
		open
			? (event) => {
					if (event.key === "Escape") {
						onClose();
					}
				}
			: null,
	);

	if (!open || !prefs.enabled) {
		return null;
	}

	const active = getVisualizer(prefs.visualizerId);

	return (
		<div
			className="kb-now-playing-overlay"
			role="dialog"
			aria-modal="true"
			aria-label="Now Playing visualizer"
			onClick={(event) => {
				if (event.target === event.currentTarget) {
					onClose();
				}
			}}
		>
			<div className="flex max-w-[1100px] flex-col gap-3 rounded-xl bg-surface-1 p-4 shadow-2xl">
				<div className="flex items-center justify-between gap-4">
					<div className="flex flex-col">
						<span className="text-sm font-semibold text-text-primary">Now Playing — {active.label}</span>
						<span className="text-xs text-text-secondary">{active.description}</span>
					</div>
					<Button
						variant="ghost"
						size="sm"
						icon={<X size={16} />}
						aria-label="Close visualizer"
						onClick={onClose}
					/>
				</div>

				<VisualizerCanvas
					visualizerId={prefs.visualizerId}
					energyRef={energyRef}
					className="h-[60vh] w-[80vw] max-w-[1100px] rounded-lg border border-border bg-surface-0"
				/>

				<div className="flex flex-wrap items-center gap-2">
					{VISUALIZERS.map((visualizer) => (
						<Button
							key={visualizer.id}
							size="sm"
							variant={visualizer.id === prefs.visualizerId ? "primary" : "default"}
							onClick={() => setPrefs({ ...prefs, visualizerId: visualizer.id })}
						>
							{visualizer.label}
						</Button>
					))}
					{reducedMotion ? (
						<span className={cn("ml-auto text-xs text-text-secondary")}>
							Visualizations paused (reduced motion).
						</span>
					) : null}
				</div>
			</div>
		</div>
	);
}
