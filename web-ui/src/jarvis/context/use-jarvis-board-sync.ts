// Keeps the realtime model's board context fresh. The transport injects the
// initial digest at setup; this hook injects an updated digest on debounced
// board/session deltas (~1.5s) so the model's view tracks reality without a
// `get_board_state` round-trip on every question. Identical digests are skipped,
// and the first post-connect digest is suppressed (the transport already sent it).
import { useRef } from "react";

import { useDebouncedEffect } from "@/utils/react-use";
import type { JarvisRealtimeTransport } from "../realtime/jarvis-realtime-transport";
import { buildBoardContextItem, type JarvisBoardSnapshot } from "./build-board-context";

const BOARD_SYNC_DEBOUNCE_MS = 1_500;

export interface UseJarvisBoardSyncOptions {
	/** The live transport, or null while disconnected. */
	transport: Pick<JarvisRealtimeTransport, "injectContextItem"> | null;
	snapshot: JarvisBoardSnapshot;
	/** Only sync while the session is active (connected and not paused). */
	active: boolean;
}

export function useJarvisBoardSync({ transport, snapshot, active }: UseJarvisBoardSyncOptions): void {
	const lastInjectedRef = useRef<string | null>(null);

	useDebouncedEffect(
		() => {
			if (!transport || !active) {
				lastInjectedRef.current = null;
				return;
			}
			const item = buildBoardContextItem(snapshot);
			if (lastInjectedRef.current === null) {
				// First digest since connect was already sent by the transport at setup.
				lastInjectedRef.current = item;
				return;
			}
			if (item === lastInjectedRef.current) {
				return;
			}
			lastInjectedRef.current = item;
			transport.injectContextItem(item);
		},
		BOARD_SYNC_DEBOUNCE_MS,
		[transport, active, snapshot],
	);
}
