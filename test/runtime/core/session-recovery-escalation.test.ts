import { describe, expect, it } from "vitest";
import type {
	RuntimeTaskSessionAutoRecovery,
	RuntimeTaskSessionHealth,
	RuntimeTaskSessionHealthStatus,
	RuntimeTaskSessionState,
	RuntimeTaskSessionSummary,
} from "../../../src/core/api-contract";
import {
	decideSessionRecoveryAction,
	resolveSessionRecoveryConfig,
	type SessionRecoveryConfig,
} from "../../../src/core/session-recovery-escalation";

const NOW = 2_000_000_000_000;

const CONFIG: SessionRecoveryConfig = {
	enabled: true,
	intervalMs: 5_000,
	maxContinueAttempts: 2,
	maxReplaceAttempts: 1,
	initialGraceMs: 8_000,
	actionSettleMs: 45_000,
	backoffFactor: 2,
	maxSettleMs: 240_000,
	stableResetMs: 300_000,
};

function health(status: RuntimeTaskSessionHealthStatus, lastError: string | null = null): RuntimeTaskSessionHealth {
	return { status, lastError, lastErrorAt: null, lastActivityAt: null, checkedAt: NOW };
}

function autoRecovery(overrides: Partial<RuntimeTaskSessionAutoRecovery> = {}): RuntimeTaskSessionAutoRecovery {
	return {
		phase: "pending",
		continueAttempts: 0,
		replaceAttempts: 0,
		lastAction: null,
		lastActionAt: null,
		unhealthySince: NOW,
		lastReason: null,
		updatedAt: NOW,
		...overrides,
	};
}

function summary(overrides: {
	state?: RuntimeTaskSessionState;
	health?: RuntimeTaskSessionHealth | null;
	autoRecovery?: RuntimeTaskSessionAutoRecovery | null;
}): Pick<RuntimeTaskSessionSummary, "state" | "health" | "autoRecovery"> {
	return {
		state: overrides.state ?? "running",
		health: overrides.health ?? null,
		autoRecovery: overrides.autoRecovery ?? null,
	};
}

function decide(input: Parameters<typeof summary>[0], now: number = NOW, config: SessionRecoveryConfig = CONFIG) {
	return decideSessionRecoveryAction({ summary: summary(input), now, config });
}

describe("decideSessionRecoveryAction", () => {
	it("does nothing for a healthy session with no recovery episode", () => {
		const decision = decide({ health: health("healthy") });
		expect(decision.action).toBe("none");
		expect(decision.next).toBeNull();
	});

	it("does nothing for a healthy session with no health field at all", () => {
		const decision = decide({ health: null });
		expect(decision.action).toBe("none");
		expect(decision.next).toBeNull();
	});

	it("holds an unhealthy session in the initial grace window before acting", () => {
		const decision = decide({ health: health("api_error", "529 overloaded") });
		expect(decision.action).toBe("none");
		expect(decision.next?.phase).toBe("pending");
		expect(decision.next?.unhealthySince).toBe(NOW);
		expect(decision.next?.continueAttempts).toBe(0);
	});

	it("does not re-write the pending binding while still in grace", () => {
		const pending = autoRecovery({ phase: "pending", unhealthySince: NOW - 2_000 });
		const decision = decide({ health: health("api_error"), autoRecovery: pending });
		expect(decision.action).toBe("none");
		expect(decision.next).toBeNull();
	});

	it("injects the first continue once the grace window elapses", () => {
		const pending = autoRecovery({ phase: "pending", unhealthySince: NOW - 10_000 });
		const decision = decide({ health: health("api_error"), autoRecovery: pending });
		expect(decision.action).toBe("continue");
		expect(decision.next?.phase).toBe("recovering");
		expect(decision.next?.lastAction).toBe("continue");
		expect(decision.next?.continueAttempts).toBe(1);
		expect(decision.next?.lastActionAt).toBe(NOW);
		expect(decision.next?.lastReason).toContain("Auto-resumed");
		expect(decision.next?.lastReason).toContain("API error");
	});

	it("describes a stall when the unhealthy status is stuck", () => {
		const pending = autoRecovery({ phase: "pending", unhealthySince: NOW - 10_000 });
		const decision = decide({ health: health("stuck"), autoRecovery: pending });
		expect(decision.action).toBe("continue");
		expect(decision.next?.lastReason).toContain("stall");
	});

	it("treats a session that recovers after a continue as recovered (continue success)", () => {
		const recovering = autoRecovery({
			phase: "recovering",
			continueAttempts: 1,
			lastAction: "continue",
			lastActionAt: NOW - 10_000,
		});
		const decision = decide({ health: health("healthy"), autoRecovery: recovering });
		expect(decision.action).toBe("none");
		expect(decision.next?.phase).toBe("recovered");
		expect(decision.next?.lastReason).toContain("resume");
	});

	it("waits out the backoff window before escalating again", () => {
		const recovering = autoRecovery({
			phase: "recovering",
			continueAttempts: 1,
			lastAction: "continue",
			lastActionAt: NOW - 10_000, // < settle window (45s)
		});
		const decision = decide({ health: health("api_error"), autoRecovery: recovering });
		expect(decision.action).toBe("none");
		expect(decision.next).toBeNull();
	});

	it("spends a second continue when the first did not restore health", () => {
		const recovering = autoRecovery({
			phase: "recovering",
			continueAttempts: 1,
			lastAction: "continue",
			lastActionAt: NOW - 50_000, // > settle window (45s)
		});
		const decision = decide({ health: health("api_error"), autoRecovery: recovering });
		expect(decision.action).toBe("continue");
		expect(decision.next?.continueAttempts).toBe(2);
	});

	it("escalates to a replace once the continue budget is spent (continue-fails-then-respawn)", () => {
		const recovering = autoRecovery({
			phase: "recovering",
			continueAttempts: 2,
			lastAction: "continue",
			lastActionAt: NOW - 100_000, // > settle window for 2 actions (90s)
		});
		const decision = decide({ health: health("stuck"), autoRecovery: recovering });
		expect(decision.action).toBe("replace");
		expect(decision.next?.phase).toBe("recovering");
		expect(decision.next?.replaceAttempts).toBe(1);
		expect(decision.next?.continueAttempts).toBe(2);
		expect(decision.next?.lastReason).toContain("Replaced");
	});

	it("treats a session that recovers after a replace as recovered", () => {
		const recovering = autoRecovery({
			phase: "recovering",
			continueAttempts: 2,
			replaceAttempts: 1,
			lastAction: "replace",
			lastActionAt: NOW - 10_000,
		});
		const decision = decide({ health: health("healthy"), autoRecovery: recovering });
		expect(decision.action).toBe("none");
		expect(decision.next?.phase).toBe("recovered");
		expect(decision.next?.lastReason).toContain("replacement");
	});

	it("marks the task failed once the continue + replace budget is exhausted (respawn budget exhausted)", () => {
		const recovering = autoRecovery({
			phase: "recovering",
			continueAttempts: 2,
			replaceAttempts: 1,
			lastAction: "replace",
			lastActionAt: NOW - 200_000, // > settle window for 3 actions (180s)
		});
		const decision = decide({ health: health("api_error"), autoRecovery: recovering });
		expect(decision.action).toBe("mark_failed");
		expect(decision.next?.phase).toBe("failed");
		expect(decision.next?.lastReason).toContain("needs attention");
	});

	it("never acts again once the episode is terminal (failed)", () => {
		const failed = autoRecovery({
			phase: "failed",
			continueAttempts: 2,
			replaceAttempts: 1,
			lastAction: "replace",
			lastActionAt: NOW - 500_000,
		});
		const decision = decide({ health: health("api_error"), autoRecovery: failed });
		expect(decision.action).toBe("none");
		expect(decision.next).toBeNull();
	});

	it("recovers a previously-failed episode if health returns to healthy", () => {
		const failed = autoRecovery({ phase: "failed", continueAttempts: 2, replaceAttempts: 1, lastAction: "replace" });
		const decision = decide({ health: health("healthy"), autoRecovery: failed });
		expect(decision.action).toBe("none");
		expect(decision.next?.phase).toBe("recovered");
	});

	it("does not act on an unhealthy session that has left the running state", () => {
		const decision = decide({ state: "awaiting_review", health: health("api_error") });
		expect(decision.action).toBe("none");
		expect(decision.next).toBeNull();
	});

	it("resets the budget after a recovered session stays healthy for the stable window", () => {
		const recovered = autoRecovery({
			phase: "recovered",
			continueAttempts: 2,
			replaceAttempts: 1,
			lastAction: "replace",
			lastActionAt: NOW - (CONFIG.stableResetMs + 1_000),
		});
		const decision = decide({ health: health("healthy"), autoRecovery: recovered });
		expect(decision.action).toBe("none");
		expect(decision.next?.phase).toBe("idle");
		expect(decision.next?.continueAttempts).toBe(0);
		expect(decision.next?.unhealthySince).toBeNull();
	});

	it("keeps the recovered budget intact during the stable window (no premature reset)", () => {
		const recovered = autoRecovery({
			phase: "recovered",
			continueAttempts: 2,
			replaceAttempts: 1,
			lastAction: "replace",
			lastActionAt: NOW - 10_000,
		});
		const decision = decide({ health: health("healthy"), autoRecovery: recovered });
		expect(decision.action).toBe("none");
		expect(decision.next).toBeNull();
	});

	it("respawns immediately when the continue budget is configured to zero", () => {
		const zeroContinueConfig: SessionRecoveryConfig = { ...CONFIG, maxContinueAttempts: 0 };
		const pending = autoRecovery({ phase: "pending", unhealthySince: NOW - 10_000 });
		const decision = decide({ health: health("api_error"), autoRecovery: pending }, NOW, zeroContinueConfig);
		expect(decision.action).toBe("replace");
		expect(decision.next?.replaceAttempts).toBe(1);
	});

	it("marks failed immediately when both budgets are configured to zero", () => {
		const zeroConfig: SessionRecoveryConfig = { ...CONFIG, maxContinueAttempts: 0, maxReplaceAttempts: 0 };
		const pending = autoRecovery({ phase: "pending", unhealthySince: NOW - 10_000 });
		const decision = decide({ health: health("api_error"), autoRecovery: pending }, NOW, zeroConfig);
		expect(decision.action).toBe("mark_failed");
	});

	// Rate limits are transient and provider-wide: the policy is continue-only and
	// never gives up (no replace, no mark_failed), since respawning hits the same
	// shared limit and the limit clears on its own.
	describe("rate-limited sessions (continue-only, never give up)", () => {
		it("injects the first continue after grace and labels it a rate limit", () => {
			const pending = autoRecovery({ phase: "pending", unhealthySince: NOW - 10_000 });
			const decision = decide({ health: health("rate_limited", "429 too many requests"), autoRecovery: pending });
			expect(decision.action).toBe("continue");
			expect(decision.next?.continueAttempts).toBe(1);
			expect(decision.next?.lastReason).toContain("rate limit");
		});

		it("holds a fresh rate-limited episode through the initial grace window", () => {
			const decision = decide({ health: health("rate_limited") });
			expect(decision.action).toBe("none");
			expect(decision.next?.phase).toBe("pending");
		});

		it("respects the backoff window between rate-limit continues", () => {
			const recovering = autoRecovery({
				phase: "recovering",
				continueAttempts: 1,
				lastAction: "continue",
				lastActionAt: NOW - 10_000, // < settle window (45s)
			});
			const decision = decide({ health: health("rate_limited"), autoRecovery: recovering });
			expect(decision.action).toBe("none");
			expect(decision.next).toBeNull();
		});

		it("keeps injecting continue past the normal continue budget (never escalates to replace)", () => {
			const recovering = autoRecovery({
				phase: "recovering",
				continueAttempts: CONFIG.maxContinueAttempts, // budget already spent for a normal status
				lastAction: "continue",
				lastActionAt: NOW - 200_000, // > settle window for 2 actions (90s)
			});
			const decision = decide({ health: health("rate_limited"), autoRecovery: recovering });
			expect(decision.action).toBe("continue");
			expect(decision.next?.continueAttempts).toBe(CONFIG.maxContinueAttempts + 1);
			expect(decision.next?.replaceAttempts).toBe(0);
		});

		it("never marks a rate-limited session failed, even after many attempts (capped backoff)", () => {
			const recovering = autoRecovery({
				phase: "recovering",
				continueAttempts: 50,
				lastAction: "continue",
				lastActionAt: NOW - (CONFIG.maxSettleMs + 10_000), // past the capped backoff
			});
			const decision = decide({ health: health("rate_limited"), autoRecovery: recovering });
			expect(decision.action).toBe("continue");
			expect(decision.next?.continueAttempts).toBe(51);
		});

		it("ignores a zero continue budget for rate limits (still continues, never respawns)", () => {
			const zeroContinueConfig: SessionRecoveryConfig = { ...CONFIG, maxContinueAttempts: 0 };
			const pending = autoRecovery({ phase: "pending", unhealthySince: NOW - 10_000 });
			const decision = decide({ health: health("rate_limited"), autoRecovery: pending }, NOW, zeroContinueConfig);
			expect(decision.action).toBe("continue");
		});

		it("winds down to recovered once the rate limit clears", () => {
			const recovering = autoRecovery({
				phase: "recovering",
				continueAttempts: 5,
				lastAction: "continue",
				lastActionAt: NOW - 10_000,
			});
			const decision = decide({ health: health("healthy"), autoRecovery: recovering });
			expect(decision.action).toBe("none");
			expect(decision.next?.phase).toBe("recovered");
			expect(decision.next?.lastReason).toContain("resume");
		});
	});
});

describe("resolveSessionRecoveryConfig", () => {
	it("returns the documented defaults when no env overrides are set", () => {
		const previous = {
			enabled: process.env.KANBAN_AUTO_RECOVERY_ENABLED,
			maxContinue: process.env.KANBAN_RECOVERY_MAX_CONTINUE_ATTEMPTS,
			maxReplace: process.env.KANBAN_RECOVERY_MAX_REPLACE_ATTEMPTS,
		};
		delete process.env.KANBAN_AUTO_RECOVERY_ENABLED;
		delete process.env.KANBAN_RECOVERY_MAX_CONTINUE_ATTEMPTS;
		delete process.env.KANBAN_RECOVERY_MAX_REPLACE_ATTEMPTS;
		try {
			const config = resolveSessionRecoveryConfig();
			expect(config.enabled).toBe(true);
			expect(config.maxContinueAttempts).toBe(2);
			expect(config.maxReplaceAttempts).toBe(1);
		} finally {
			if (previous.enabled !== undefined) process.env.KANBAN_AUTO_RECOVERY_ENABLED = previous.enabled;
			if (previous.maxContinue !== undefined)
				process.env.KANBAN_RECOVERY_MAX_CONTINUE_ATTEMPTS = previous.maxContinue;
			if (previous.maxReplace !== undefined) process.env.KANBAN_RECOVERY_MAX_REPLACE_ATTEMPTS = previous.maxReplace;
		}
	});

	it("honours an explicit disable flag", () => {
		const previous = process.env.KANBAN_AUTO_RECOVERY_ENABLED;
		process.env.KANBAN_AUTO_RECOVERY_ENABLED = "false";
		try {
			expect(resolveSessionRecoveryConfig().enabled).toBe(false);
		} finally {
			if (previous === undefined) delete process.env.KANBAN_AUTO_RECOVERY_ENABLED;
			else process.env.KANBAN_AUTO_RECOVERY_ENABLED = previous;
		}
	});
});
