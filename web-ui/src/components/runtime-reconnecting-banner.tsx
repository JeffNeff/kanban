import type { ReactElement } from "react";

import { Spinner } from "@/components/ui/spinner";

/**
 * Non-blocking banner shown while the runtime websocket is auto-reconnecting.
 * It floats above the board without unmounting it, so a transient disconnect
 * (laptop sleep, idle tunnel drop, brief server hiccup) no longer drops the user
 * into a full-screen dead end while the stream hook backs off and retries.
 */
export function RuntimeReconnectingBanner(): ReactElement {
	return (
		<div
			role="status"
			aria-live="polite"
			className="pointer-events-none fixed inset-x-0 top-0 z-50 flex justify-center px-4 py-2"
		>
			<div className="pointer-events-auto flex items-center gap-2 rounded-md border border-border-bright bg-surface-2 px-3 py-1.5 text-[13px] text-text-secondary shadow-lg">
				<Spinner size={14} />
				<span>Reconnecting to VibeMoggingMaxxer5000…</span>
			</div>
		</div>
	);
}
