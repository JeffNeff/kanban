// The authoritative browser-side safety check for Jarvis destructive actions.
//
// Jarvis must announce a destructive action out loud ("I'm about to delete X —
// are you sure?") and the user must verbally confirm ("yes") before the
// dispatcher will run it. This tracker watches the user's spoken transcript and
// records whether the user's most recent utterance was an affirmative
// confirmation. The dispatcher consumes that confirmation (single-use) right
// before dispatching a destructive tool, so a hallucinated tool call with no
// real spoken "yes" can never fire one.
//
// It is deliberately a heuristic backstop, not the primary interpreter: the
// realtime model decides what "yes" means in context. The tracker only
// guarantees that a genuine, recent, affirmative user turn preceded the action.

/** Whole-word affirmative tokens/phrases that count as a spoken "yes". */
const AFFIRMATIVE_PATTERNS: readonly RegExp[] = [
	/\byes\b/,
	/\byeah\b/,
	/\byep\b/,
	/\byup\b/,
	/\byofcourse\b/, // guard against transcribers dropping the space in "of course"
	/\bof course\b/,
	/\bsure\b/,
	/\bokay\b/,
	/\bok\b/,
	/\bconfirm(ed|s)?\b/,
	/\bdo it\b/,
	/\bgo ahead\b/,
	/\bgo for it\b/,
	/\bplease do\b/,
	/\baffirmative\b/,
	/\bcorrect\b/,
	/\bproceed\b/,
];

/**
 * Negations that VETO a confirmation. If the user's utterance contains any of
 * these it is never treated as affirmative, even if it also contains a "yes"
 * (e.g. "yes — no wait, don't").
 */
const NEGATIVE_PATTERNS: readonly RegExp[] = [
	/\bno\b/,
	/\bnope\b/,
	/\bnah\b/,
	/\bdon'?t\b/,
	/\bcancel\b/,
	/\bstop\b/,
	/\bwait\b/,
	/\bnot\b/,
	/\bnever\b/,
	/\bnegative\b/,
];

/** True when `text` reads as an explicit spoken confirmation ("yes"). */
export function isAffirmativeConfirmation(text: string): boolean {
	const normalized = text.toLowerCase();
	if (NEGATIVE_PATTERNS.some((pattern) => pattern.test(normalized))) {
		return false;
	}
	return AFFIRMATIVE_PATTERNS.some((pattern) => pattern.test(normalized));
}

export interface JarvisSpokenConfirmation {
	/**
	 * Append a streamed user-transcript fragment. Fragments accumulate into the
	 * current utterance buffer; the buffer is re-evaluated for an affirmative on
	 * every fragment so a confirmation is recognized as soon as it is spoken.
	 */
	recordUserSpeech: (text: string, at: number) => void;
	/**
	 * Mark the end of the assistant's turn, starting a fresh user-utterance buffer
	 * so the next thing the user says is judged on its own (not concatenated with
	 * stale text from a previous turn).
	 */
	endAssistantTurn: () => void;
	/**
	 * Consume a fresh affirmative confirmation. Returns true at most once per
	 * spoken "yes" and only within `ttlMs` of it, then clears it — so one "yes"
	 * authorizes exactly one destructive action.
	 */
	consume: (now: number) => boolean;
	/** Drop any buffered text and pending confirmation (e.g. on disconnect). */
	reset: () => void;
}

export interface CreateJarvisSpokenConfirmationOptions {
	/** How long a spoken confirmation stays valid after it was heard. */
	ttlMs?: number;
}

// A confirmation older than this is stale — the user must re-confirm. Generous
// enough to cover the gap between "yes" and the model emitting the tool call.
const DEFAULT_CONFIRMATION_TTL_MS = 30_000;

export function createJarvisSpokenConfirmation(
	options: CreateJarvisSpokenConfirmationOptions = {},
): JarvisSpokenConfirmation {
	const ttlMs = options.ttlMs ?? DEFAULT_CONFIRMATION_TTL_MS;
	let buffer = "";
	let confirmedAt: number | null = null;

	return {
		recordUserSpeech: (text, at) => {
			if (!text) {
				return;
			}
			buffer = `${buffer} ${text}`.trim();
			// The latest user utterance governs: a negation anywhere in it vetoes,
			// otherwise an affirmative (re)arms the confirmation at this timestamp.
			confirmedAt = isAffirmativeConfirmation(buffer) ? at : null;
		},
		endAssistantTurn: () => {
			buffer = "";
		},
		consume: (now) => {
			if (confirmedAt === null) {
				return false;
			}
			const fresh = now - confirmedAt <= ttlMs;
			confirmedAt = null;
			buffer = "";
			return fresh;
		},
		reset: () => {
			buffer = "";
			confirmedAt = null;
		},
	};
}
