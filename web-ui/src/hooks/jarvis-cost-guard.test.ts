import { describe, expect, it } from "vitest";

import { evaluateJarvisCostGuard } from "./jarvis-cost-guard";

const IDLE_MS = 5 * 60_000;
const MAX_SESSION_MS = 60 * 60_000;

function evaluate(overrides: Partial<Parameters<typeof evaluateJarvisCostGuard>[0]>) {
	return evaluateJarvisCostGuard({
		now: 0,
		sessionStartedAt: 0,
		lastUserActivityAt: 0,
		lastJarvisActivityAt: 0,
		idleMs: IDLE_MS,
		maxSessionMs: MAX_SESSION_MS,
		...overrides,
	});
}

describe("evaluateJarvisCostGuard", () => {
	it("returns null while the session is active and recently spoken", () => {
		const sessionStartedAt = 1_000;
		expect(
			evaluate({
				sessionStartedAt,
				now: sessionStartedAt + IDLE_MS - 1,
				lastUserActivityAt: sessionStartedAt + IDLE_MS - 1_000,
			}),
		).toBeNull();
	});

	it("disconnects for inactivity once both sides have been silent past the idle cap", () => {
		const sessionStartedAt = 1_000;
		const lastUserActivityAt = sessionStartedAt + 10_000;
		const lastJarvisActivityAt = sessionStartedAt + 20_000;
		// now sits just past idleMs after the most recent (Jarvis) activity.
		expect(
			evaluate({
				sessionStartedAt,
				lastUserActivityAt,
				lastJarvisActivityAt,
				now: lastJarvisActivityAt + IDLE_MS,
			}),
		).toBe("idle");
	});

	it("keeps the session while either side is still speaking within the idle window", () => {
		const sessionStartedAt = 1_000;
		const lastJarvisActivityAt = sessionStartedAt + 30 * 60_000;
		// Long-running but Jarvis spoke 1 minute ago: not idle, not yet at the cap.
		expect(
			evaluate({
				sessionStartedAt,
				lastUserActivityAt: 0,
				lastJarvisActivityAt,
				now: lastJarvisActivityAt + 60_000,
			}),
		).toBeNull();
	});

	it("pauses a session that connected but where nobody ever spoke (start is the baseline)", () => {
		const sessionStartedAt = 5_000;
		expect(
			evaluate({
				sessionStartedAt,
				lastUserActivityAt: 0,
				lastJarvisActivityAt: 0,
				now: sessionStartedAt + IDLE_MS,
			}),
		).toBe("idle");
	});

	it("enforces the hard session cap even when speech is still active", () => {
		const sessionStartedAt = 1_000;
		const now = sessionStartedAt + MAX_SESSION_MS;
		// Fresh activity right now would defeat idle, but the hard cap wins.
		expect(
			evaluate({
				sessionStartedAt,
				now,
				lastUserActivityAt: now,
				lastJarvisActivityAt: now,
			}),
		).toBe("max-session");
	});
});
