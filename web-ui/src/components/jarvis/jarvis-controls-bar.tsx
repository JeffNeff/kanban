// The Jarvis control row: mic-mute (the privacy kill switch) · pause · mute
// proactive announcements · end the session. Presentational only — every action
// is a callback owned by the session/panel hooks.
import { Bell, BellOff, Mic, MicOff, Pause, Play, Power } from "lucide-react";
import type { ReactElement } from "react";

import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";

interface JarvisControlsBarProps {
	micMuted: boolean;
	paused: boolean;
	proactiveMuted: boolean;
	disabled: boolean;
	onToggleMicMute: () => void;
	onTogglePause: () => void;
	onToggleProactiveMute: () => void;
	onEnd: () => void;
}

export function JarvisControlsBar({
	micMuted,
	paused,
	proactiveMuted,
	disabled,
	onToggleMicMute,
	onTogglePause,
	onToggleProactiveMute,
	onEnd,
}: JarvisControlsBarProps): ReactElement {
	return (
		<div className="flex items-center gap-1">
			<Tooltip side="top" content={micMuted ? "Unmute microphone" : "Mute microphone (privacy)"}>
				<Button
					variant={micMuted ? "danger" : "ghost"}
					size="sm"
					icon={micMuted ? <MicOff size={16} /> : <Mic size={16} />}
					onClick={onToggleMicMute}
					disabled={disabled}
					aria-label={micMuted ? "Unmute microphone" : "Mute microphone"}
					aria-pressed={micMuted}
				/>
			</Tooltip>
			<Tooltip side="top" content={paused ? "Resume Jarvis" : "Pause Jarvis"}>
				<Button
					variant={paused ? "primary" : "ghost"}
					size="sm"
					icon={paused ? <Play size={16} /> : <Pause size={16} />}
					onClick={onTogglePause}
					disabled={disabled}
					aria-label={paused ? "Resume Jarvis" : "Pause Jarvis"}
					aria-pressed={paused}
				/>
			</Tooltip>
			<Tooltip
				side="top"
				content={proactiveMuted ? "Enable proactive announcements" : "Mute proactive announcements"}
			>
				<Button
					variant="ghost"
					size="sm"
					icon={proactiveMuted ? <BellOff size={16} /> : <Bell size={16} />}
					onClick={onToggleProactiveMute}
					aria-label={proactiveMuted ? "Enable proactive announcements" : "Mute proactive announcements"}
					aria-pressed={proactiveMuted}
				/>
			</Tooltip>
			<Tooltip side="top" content="End Jarvis session">
				<Button
					variant="ghost"
					size="sm"
					icon={<Power size={16} />}
					onClick={onEnd}
					aria-label="End Jarvis session"
				/>
			</Tooltip>
		</div>
	);
}
