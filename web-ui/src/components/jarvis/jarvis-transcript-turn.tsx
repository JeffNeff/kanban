// A single Jarvis transcript row. Three variants: user speech, Jarvis speech, and
// "action" rows that describe a tool call's outcome (color-coded by status).
import { AlertCircle, Ban, Check, Clock } from "lucide-react";
import type { ReactElement } from "react";

import { cn } from "@/components/ui/cn";
import type { JarvisTranscriptEntry } from "@/hooks/use-jarvis-transcript";
import type { JarvisToolActionStatus } from "@/jarvis/tools/jarvis-tool-dispatcher";

interface JarvisTranscriptTurnProps {
	entry: JarvisTranscriptEntry;
}

function actionVisual(status: JarvisToolActionStatus | undefined): { icon: ReactElement; className: string } {
	switch (status) {
		case "executed":
			return { icon: <Check size={13} />, className: "text-status-green" };
		case "proposed":
			return { icon: <Clock size={13} />, className: "text-status-orange" };
		case "refused":
			return { icon: <Ban size={13} />, className: "text-status-red" };
		default:
			return { icon: <AlertCircle size={13} />, className: "text-status-red" };
	}
}

export function JarvisTranscriptTurn({ entry }: JarvisTranscriptTurnProps): ReactElement {
	if (entry.role === "action") {
		const visual = actionVisual(entry.status);
		return (
			<div className={cn("flex items-start gap-1.5 text-xs", visual.className)}>
				<span className="mt-0.5 shrink-0">{visual.icon}</span>
				<span className="min-w-0 break-words">{entry.text}</span>
			</div>
		);
	}

	const isUser = entry.role === "user";
	return (
		<div className="flex flex-col gap-0.5">
			<span
				className={cn(
					"text-[10px] font-semibold uppercase tracking-wide",
					isUser ? "text-text-tertiary" : "text-accent",
				)}
			>
				{isUser ? "You" : "Jarvis"}
			</span>
			<p className="m-0 text-[13px] leading-snug text-text-primary break-words">{entry.text}</p>
		</div>
	);
}
