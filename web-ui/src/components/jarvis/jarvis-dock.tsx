// The fixed bottom-right Jarvis dock. The always-visible orb is the trigger; a
// Radix Popover holds the expanded card (status, controls, transcript). Radix
// gives us focus management + escape-to-close for free. When Jarvis isn't
// configured or hit an error, the card swaps in a setup/recovery affordance
// instead of the live controls.
import * as RadixPopover from "@radix-ui/react-popover";
import { ChevronDown, ChevronRight, Settings } from "lucide-react";
import type { ReactElement } from "react";
import { useState } from "react";

import { JarvisControlsBar } from "@/components/jarvis/jarvis-controls-bar";
import { JarvisOrb } from "@/components/jarvis/jarvis-orb";
import { JarvisStatusLabel } from "@/components/jarvis/jarvis-status-label";
import { JarvisTranscript } from "@/components/jarvis/jarvis-transcript";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import type { JarvisWidgetPhase } from "@/hooks/use-jarvis-session";
import type { JarvisTranscriptEntry } from "@/hooks/use-jarvis-transcript";
import type { JarvisRealtimeAudioLevels } from "@/jarvis/realtime/jarvis-realtime-transport";

interface JarvisDockProps {
	phase: JarvisWidgetPhase;
	/** Forwarded to the orb, which owns the per-frame level state. */
	subscribeLevels: (listener: (levels: JarvisRealtimeAudioLevels) => void) => () => void;
	proactivePending: boolean;
	micMuted: boolean;
	paused: boolean;
	proactiveMuted: boolean;
	errorMessage: string | null;
	micDenied: boolean;
	hasAudioOutput: boolean;
	/** Whether the feature is enabled + credential-configured in settings. */
	configured: boolean;
	transcriptEntries: JarvisTranscriptEntry[];
	transcriptCollapsed: boolean;
	onToggleTranscriptCollapsed: () => void;
	onToggleMicMute: () => void;
	onTogglePause: () => void;
	onToggleProactiveMute: () => void;
	onEnd: () => void;
	onRetry: () => void;
	onOpenSettings: () => void;
}

export function JarvisDock(props: JarvisDockProps): ReactElement {
	const {
		phase,
		subscribeLevels,
		proactivePending,
		micMuted,
		paused,
		proactiveMuted,
		errorMessage,
		micDenied,
		configured,
		hasAudioOutput,
		transcriptEntries,
		transcriptCollapsed,
		onToggleTranscriptCollapsed,
		onToggleMicMute,
		onTogglePause,
		onToggleProactiveMute,
		onEnd,
		onRetry,
		onOpenSettings,
	} = props;
	const [open, setOpen] = useState(true);

	const connected = configured && phase !== "error";
	const readOnlyNotice = !hasAudioOutput ? "No audio output detected — read Jarvis here." : null;

	return (
		<div className="fixed bottom-4 right-4 z-50">
			<RadixPopover.Root open={open} onOpenChange={setOpen}>
				<RadixPopover.Trigger asChild>
					<button
						type="button"
						aria-label="Jarvis voice assistant"
						className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-border-focus"
					>
						<JarvisOrb
							phase={phase}
							subscribeLevels={subscribeLevels}
							micMuted={micMuted}
							proactivePending={proactivePending}
						/>
					</button>
				</RadixPopover.Trigger>
				<RadixPopover.Portal>
					<RadixPopover.Content
						side="top"
						align="end"
						sideOffset={10}
						className="z-50 w-80 rounded-xl border border-border bg-surface-1 p-3 shadow-xl"
						style={{ animation: "kb-tooltip-show 100ms ease" }}
					>
						<div className="flex items-center justify-between gap-2">
							<span className="text-sm font-semibold text-text-primary">Jarvis</span>
							<RadixPopover.Close asChild>
								<Button
									variant="ghost"
									size="sm"
									aria-label="Collapse Jarvis"
									icon={<ChevronDown size={16} />}
								/>
							</RadixPopover.Close>
						</div>

						{!configured ? (
							<div className="mt-2 flex flex-col gap-2">
								<p className="m-0 text-[13px] text-text-secondary">
									Jarvis voice mode isn't set up yet. Add a realtime credential and enable it in Settings.
								</p>
								<Button variant="primary" size="sm" icon={<Settings size={14} />} onClick={onOpenSettings}>
									Open Jarvis settings
								</Button>
							</div>
						) : micDenied || phase === "error" ? (
							<div className="mt-2 flex flex-col gap-2">
								<p className="m-0 text-[13px] text-status-red">
									{errorMessage ?? "Jarvis ran into a problem."}
								</p>
								<div className="flex gap-2">
									<Button variant="primary" size="sm" onClick={onRetry}>
										Try again
									</Button>
									{micDenied ? (
										<Button variant="ghost" size="sm" icon={<Settings size={14} />} onClick={onOpenSettings}>
											Settings
										</Button>
									) : null}
								</div>
							</div>
						) : (
							<>
								<div className="mt-2 flex items-center justify-between gap-2">
									<JarvisStatusLabel
										phase={phase}
										micMuted={micMuted}
										paused={paused}
										errorMessage={errorMessage}
									/>
									<JarvisControlsBar
										micMuted={micMuted}
										paused={paused}
										proactiveMuted={proactiveMuted}
										disabled={!connected}
										onToggleMicMute={onToggleMicMute}
										onTogglePause={onTogglePause}
										onToggleProactiveMute={onToggleProactiveMute}
										onEnd={onEnd}
									/>
								</div>
								<div className="mt-3 border-t border-border pt-2">
									<button
										type="button"
										onClick={onToggleTranscriptCollapsed}
										className={cn(
											"flex w-full items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-text-tertiary",
											"hover:text-text-secondary",
										)}
										aria-expanded={!transcriptCollapsed}
									>
										{transcriptCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
										Transcript
									</button>
									{!transcriptCollapsed ? (
										<div className="mt-2">
											<JarvisTranscript entries={transcriptEntries} readOnlyNotice={readOnlyNotice} />
										</div>
									) : null}
								</div>
							</>
						)}
					</RadixPopover.Content>
				</RadixPopover.Portal>
			</RadixPopover.Root>
		</div>
	);
}
