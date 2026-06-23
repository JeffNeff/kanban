// Bounded in-memory transcript for the Jarvis widget. Holds three kinds of rows:
// streamed user speech, streamed Jarvis speech, and "action" rows describing what
// a tool call did (e.g. "Started task 'X'"). Streamed rows accumulate their text
// across incremental transport deltas until the turn is final; the store keeps at
// most `MAX_ENTRIES` rows so a long session can't grow unbounded.
import { useCallback, useRef, useState } from "react";
import type { JarvisRealtimeTranscriptDelta } from "@/jarvis/realtime/jarvis-realtime-transport";
import type { JarvisToolActionRow, JarvisToolActionStatus } from "@/jarvis/tools/jarvis-tool-dispatcher";

export type JarvisTranscriptRole = "user" | "jarvis" | "action";

export interface JarvisTranscriptEntry {
	id: string;
	role: JarvisTranscriptRole;
	text: string;
	at: number;
	/** Present only for action rows: the dispatcher's classification of the call. */
	status?: JarvisToolActionStatus;
}

export interface JarvisTranscriptStore {
	entries: JarvisTranscriptEntry[];
	pushTranscriptDelta: (delta: JarvisRealtimeTranscriptDelta) => void;
	pushAction: (row: JarvisToolActionRow) => void;
	clear: () => void;
}

const MAX_ENTRIES = 100;

function capEntries(entries: JarvisTranscriptEntry[]): JarvisTranscriptEntry[] {
	return entries.length > MAX_ENTRIES ? entries.slice(entries.length - MAX_ENTRIES) : entries;
}

export function useJarvisTranscript(): JarvisTranscriptStore {
	const [entries, setEntries] = useState<JarvisTranscriptEntry[]>([]);
	const nextIdRef = useRef(0);
	// The id of the still-streaming entry per streamed role, so successive deltas
	// append to one row instead of creating a row per fragment.
	const openIdByRoleRef = useRef<{ user: string | null; jarvis: string | null }>({ user: null, jarvis: null });

	const nextId = useCallback((): string => {
		nextIdRef.current += 1;
		return `jt-${nextIdRef.current}`;
	}, []);

	const pushTranscriptDelta = useCallback(
		(delta: JarvisRealtimeTranscriptDelta) => {
			const role: Exclude<JarvisTranscriptRole, "action"> = delta.role === "user" ? "user" : "jarvis";
			const text = delta.text;
			if (text.length > 0) {
				const openId = openIdByRoleRef.current[role];
				if (openId) {
					setEntries((current) =>
						current.map((entry) => (entry.id === openId ? { ...entry, text: entry.text + text } : entry)),
					);
				} else {
					const id = nextId();
					openIdByRoleRef.current[role] = id;
					setEntries((current) => capEntries([...current, { id, role, text, at: Date.now() }]));
				}
			}
			if (delta.final) {
				openIdByRoleRef.current[role] = null;
			}
		},
		[nextId],
	);

	const pushAction = useCallback(
		(row: JarvisToolActionRow) => {
			const id = nextId();
			setEntries((current) =>
				capEntries([...current, { id, role: "action", text: row.message, at: row.at, status: row.status }]),
			);
		},
		[nextId],
	);

	const clear = useCallback(() => {
		openIdByRoleRef.current = { user: null, jarvis: null };
		setEntries([]);
	}, []);

	return { entries, pushTranscriptDelta, pushAction, clear };
}
