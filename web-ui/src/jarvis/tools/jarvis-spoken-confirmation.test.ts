import { describe, expect, it } from "vitest";

import { createJarvisSpokenConfirmation, isAffirmativeConfirmation } from "./jarvis-spoken-confirmation";

describe("isAffirmativeConfirmation", () => {
	it("recognizes spoken yes variants", () => {
		for (const text of ["yes", "Yeah", "yep, go for it", "Sure.", "okay do it", "Confirmed", "please proceed"]) {
			expect(isAffirmativeConfirmation(text)).toBe(true);
		}
	});

	it("rejects negations and unrelated speech, even with an affirmative word present", () => {
		for (const text of ["no", "don't", "cancel that", "no, wait", "yes — actually no, don't", "what's on my board"]) {
			expect(isAffirmativeConfirmation(text)).toBe(false);
		}
	});
});

describe("createJarvisSpokenConfirmation", () => {
	it("consumes a fresh affirmative once, then requires a new one", () => {
		const confirmation = createJarvisSpokenConfirmation({ ttlMs: 10_000 });
		confirmation.recordUserSpeech("yes", 1_000);

		expect(confirmation.consume(1_500)).toBe(true);
		// Single-use: the same "yes" cannot authorize a second action.
		expect(confirmation.consume(1_600)).toBe(false);
	});

	it("does not confirm without a spoken affirmative (blocks hallucinated calls)", () => {
		const confirmation = createJarvisSpokenConfirmation();
		expect(confirmation.consume(1_000)).toBe(false);

		confirmation.recordUserSpeech("what's the status of the parser task", 1_000);
		expect(confirmation.consume(1_100)).toBe(false);
	});

	it("expires a stale confirmation past the TTL", () => {
		const confirmation = createJarvisSpokenConfirmation({ ttlMs: 5_000 });
		confirmation.recordUserSpeech("yes", 1_000);
		expect(confirmation.consume(7_000)).toBe(false);
	});

	it("lets a later negation veto an earlier affirmative in the same utterance", () => {
		const confirmation = createJarvisSpokenConfirmation();
		confirmation.recordUserSpeech("yes", 1_000);
		confirmation.recordUserSpeech("no wait, don't", 1_100);
		expect(confirmation.consume(1_200)).toBe(false);
	});

	it("starts a fresh buffer after the assistant turn, so a stale yes can't carry over", () => {
		const confirmation = createJarvisSpokenConfirmation();
		// User confirmed a previous action, which was consumed.
		confirmation.recordUserSpeech("yes", 1_000);
		expect(confirmation.consume(1_100)).toBe(true);

		// Jarvis asks again; a NEW user turn begins.
		confirmation.endAssistantTurn();
		confirmation.recordUserSpeech("delete the cache files in the repo", 2_000);
		// Not an affirmative on its own, and the old "yes" buffer was cleared.
		expect(confirmation.consume(2_100)).toBe(false);
	});

	it("reset() drops any pending confirmation", () => {
		const confirmation = createJarvisSpokenConfirmation();
		confirmation.recordUserSpeech("yes", 1_000);
		confirmation.reset();
		expect(confirmation.consume(1_100)).toBe(false);
	});
});
