// Scrollable Jarvis transcript. Renders the bounded turn list and keeps the view
// pinned to the newest row as speech streams in.

import type { ReactElement } from "react";
import { useEffect, useRef } from "react";

import { JarvisTranscriptTurn } from "@/components/jarvis/jarvis-transcript-turn";
import type { JarvisTranscriptEntry } from "@/hooks/use-jarvis-transcript";

interface JarvisTranscriptProps {
	entries: JarvisTranscriptEntry[];
	/** Shown when no output device was detected (transcript is the only surface). */
	readOnlyNotice?: string | null;
}

export function JarvisTranscript({ entries, readOnlyNotice }: JarvisTranscriptProps): ReactElement {
	const bottomRef = useRef<HTMLDivElement>(null);
	const lastEntryId = entries[entries.length - 1]?.id ?? null;

	useEffect(() => {
		bottomRef.current?.scrollIntoView({ block: "end" });
	}, [lastEntryId]);

	return (
		<div
			role="region"
			aria-label="Jarvis conversation transcript"
			className="flex max-h-64 flex-col gap-2.5 overflow-y-auto pr-1"
		>
			{readOnlyNotice ? (
				<p className="m-0 rounded-md border border-status-orange/30 bg-status-orange/10 px-2 py-1.5 text-xs text-status-orange">
					{readOnlyNotice}
				</p>
			) : null}
			{entries.length === 0 ? (
				<p className="m-0 text-xs text-text-tertiary">
					Say something like “what's on my board?” or “start the next task”.
				</p>
			) : (
				entries.map((entry) => <JarvisTranscriptTurn key={entry.id} entry={entry} />)
			)}
			<div ref={bottomRef} />
		</div>
	);
}
