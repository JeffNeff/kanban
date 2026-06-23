// Pure decision logic for the Jarvis realtime cost guards. Kept separate from the
// session hook so the time math is unit-testable without React or timers.
//
// Two independent caps protect against a mic that streams indefinitely to a paid
// realtime API: a hard per-session cap and an idle cap (no user AND no Jarvis
// speech). The hard cap takes precedence. Idle is measured against the most
// recent speech on either side, with the session start as the baseline so a
// session where nobody ever spoke still pauses.

export type JarvisCostGuardAction = "idle" | "max-session" | null;

export interface JarvisCostGuardInput {
	/** Current wall-clock time (ms). */
	now: number;
	/** When the (whole) session connected — held across transparent reconnects. */
	sessionStartedAt: number;
	/** Last time user speech was detected (0 if never). */
	lastUserActivityAt: number;
	/** Last time Jarvis speech was detected (0 if never). */
	lastJarvisActivityAt: number;
	/** Idle disconnect threshold (ms). */
	idleMs: number;
	/** Hard session cap (ms). */
	maxSessionMs: number;
}

export function evaluateJarvisCostGuard(input: JarvisCostGuardInput): JarvisCostGuardAction {
	if (input.now - input.sessionStartedAt >= input.maxSessionMs) {
		return "max-session";
	}
	const lastActivityAt = Math.max(input.lastUserActivityAt, input.lastJarvisActivityAt, input.sessionStartedAt);
	if (input.now - lastActivityAt >= input.idleMs) {
		return "idle";
	}
	return null;
}
