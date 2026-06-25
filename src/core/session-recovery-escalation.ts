// Pure escalation logic for automatically recovering unhealthy in-progress agent
// sessions.
//
// This module consumes the health state produced by the detection half
// (src/core/session-health.ts → `RuntimeTaskSessionSummary.health`) and decides
// the next recovery action for a session. It deliberately holds NO side effects:
// `decideSessionRecoveryAction` is a deterministic function of (summary, clock,
// config), so the bounded escalation can be unit-tested directly. The acting layer
// (src/cline-sdk/cline-session-recovery-monitor.ts) is the only place that runs the
// chosen action and persists the returned `autoRecovery` binding.
//
// Escalation, bounded so it can never loop forever:
//   1. continue  — inject a "continue" message to nudge the session past a
//                  transient API error / stall (up to `maxContinueAttempts`).
//   2. replace   — tear the wedged session down and respawn a fresh agent seeded
//                  with the saved conversation, in the same worktree (up to
//                  `maxReplaceAttempts`).
//   3. mark_failed — both budgets are spent; surface a needs-attention state and
//                  stop. There is no further action.
//
// An initial grace window lets genuinely transient blips self-resolve before the
// first action, and an exponential backoff spaces successive actions out.
import type {
	RuntimeTaskSessionAutoRecovery,
	RuntimeTaskSessionHealthStatus,
	RuntimeTaskSessionSummary,
} from "./api-contract";

// Message injected when automatically resuming a session that hit a transient API
// error, stall, or rate/session limit. Kept neutral so it does not mislead a session
// that is actually still live (the nudge is queued for the next turn in that case).
// Shared by the Cline SDK recovery path and the terminal/PTY recovery path so the
// auto-continue wording stays consistent across agent runtimes.
export const RECOVERY_CONTINUE_PROMPT =
	"Continue with the task. If you just hit a transient API error or stalled, recover and keep making progress.";

export const DEFAULT_RECOVERY_MAX_CONTINUE_ATTEMPTS = 2;
export const DEFAULT_RECOVERY_MAX_REPLACE_ATTEMPTS = 1;
// Hold this long after first detecting an unhealthy session before taking any
// action, so a transient API blip or a slow tool call resolves on its own.
export const DEFAULT_RECOVERY_INITIAL_GRACE_MS = 8_000;
// Base wait after a recovery action before escalating to the next one. Gives the
// health monitor time to re-evaluate whether the action restored progress.
export const DEFAULT_RECOVERY_ACTION_SETTLE_MS = 45_000;
// Each successive action waits `settle * backoffFactor^(actionsTaken-1)`.
export const DEFAULT_RECOVERY_BACKOFF_FACTOR = 2;
export const DEFAULT_RECOVERY_MAX_SETTLE_MS = 240_000;
// How long a session must stay continuously healthy after a recovery episode
// before the attempt counters reset and a fresh episode may use the full budget.
// MUST exceed the stuck threshold: a `continue` optimistically resets the activity
// clock, so a still-hung session reads healthy for one stuck window before being
// re-flagged — the counters have to survive that blip to stay bounded.
export const DEFAULT_RECOVERY_STABLE_RESET_MS = 300_000;
// Sweep cadence for the recovery monitor. Matches the health check cadence so an
// unhealthy session is acted on shortly after it is surfaced.
export const DEFAULT_RECOVERY_CHECK_INTERVAL_MS = 5_000;

export interface SessionRecoveryConfig {
	enabled: boolean;
	intervalMs: number;
	maxContinueAttempts: number;
	maxReplaceAttempts: number;
	initialGraceMs: number;
	actionSettleMs: number;
	backoffFactor: number;
	maxSettleMs: number;
	stableResetMs: number;
}

function readPositiveIntEnv(name: string, fallback: number): number {
	const raw = process.env[name]?.trim();
	if (!raw) {
		return fallback;
	}
	const parsed = Number.parseInt(raw, 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function readNonNegativeIntEnv(name: string, fallback: number): number {
	const raw = process.env[name]?.trim();
	if (!raw) {
		return fallback;
	}
	const parsed = Number.parseInt(raw, 10);
	return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function readBooleanEnv(name: string, fallback: boolean): boolean {
	const raw = process.env[name]?.trim().toLowerCase();
	if (!raw) {
		return fallback;
	}
	if (raw === "0" || raw === "false" || raw === "no" || raw === "off") {
		return false;
	}
	if (raw === "1" || raw === "true" || raw === "yes" || raw === "on") {
		return true;
	}
	return fallback;
}

// Single source of truth for the recovery cadence, budgets, and timing. All
// values are env-overridable so behaviour can be tuned (or disabled outright)
// without code changes.
export function resolveSessionRecoveryConfig(): SessionRecoveryConfig {
	return {
		enabled: readBooleanEnv("KANBAN_AUTO_RECOVERY_ENABLED", true),
		intervalMs: readPositiveIntEnv("KANBAN_RECOVERY_CHECK_INTERVAL_MS", DEFAULT_RECOVERY_CHECK_INTERVAL_MS),
		maxContinueAttempts: readNonNegativeIntEnv(
			"KANBAN_RECOVERY_MAX_CONTINUE_ATTEMPTS",
			DEFAULT_RECOVERY_MAX_CONTINUE_ATTEMPTS,
		),
		maxReplaceAttempts: readNonNegativeIntEnv(
			"KANBAN_RECOVERY_MAX_REPLACE_ATTEMPTS",
			DEFAULT_RECOVERY_MAX_REPLACE_ATTEMPTS,
		),
		initialGraceMs: readNonNegativeIntEnv("KANBAN_RECOVERY_INITIAL_GRACE_MS", DEFAULT_RECOVERY_INITIAL_GRACE_MS),
		actionSettleMs: readPositiveIntEnv("KANBAN_RECOVERY_ACTION_SETTLE_MS", DEFAULT_RECOVERY_ACTION_SETTLE_MS),
		backoffFactor: readPositiveIntEnv("KANBAN_RECOVERY_BACKOFF_FACTOR", DEFAULT_RECOVERY_BACKOFF_FACTOR),
		maxSettleMs: readPositiveIntEnv("KANBAN_RECOVERY_MAX_SETTLE_MS", DEFAULT_RECOVERY_MAX_SETTLE_MS),
		stableResetMs: readPositiveIntEnv("KANBAN_RECOVERY_STABLE_RESET_MS", DEFAULT_RECOVERY_STABLE_RESET_MS),
	};
}

// The recovery action the monitor should perform this sweep. "none" means leave
// the session alone (healthy, settling, in grace, or already terminal).
export type RecoveryActionKind = "none" | "continue" | "replace" | "mark_failed";

export interface SessionRecoveryDecision {
	action: RecoveryActionKind;
	// The next `autoRecovery` binding to persist, or null when nothing should be
	// written (avoids broadcast churn on no-op sweeps).
	next: RuntimeTaskSessionAutoRecovery | null;
}

export interface SessionRecoveryDecisionInput {
	summary: Pick<RuntimeTaskSessionSummary, "state" | "health" | "autoRecovery">;
	now: number;
	config: SessionRecoveryConfig;
}

// Only sessions that are actually running are recovery candidates: a session that
// has left "running" (e.g. errored into awaiting_review) has been auto-moved to
// the Review column and is the user's to handle, not ours to respawn.
function isRecoveryCandidateState(state: RuntimeTaskSessionSummary["state"]): boolean {
	return state === "running";
}

export function isRecoverableHealthStatus(status: RuntimeTaskSessionHealthStatus): boolean {
	return status === "api_error" || status === "stuck" || status === "rate_limited";
}

function describeStatus(status: RuntimeTaskSessionHealthStatus): string {
	if (status === "stuck") {
		return "a stall";
	}
	if (status === "rate_limited") {
		return "a rate limit";
	}
	return "an API error";
}

// Backoff window before the next action, given how many actions have already been
// taken this episode. Grows geometrically and is capped.
function settleWindowMs(actionsTaken: number, config: SessionRecoveryConfig): number {
	const exponent = Math.max(0, actionsTaken - 1);
	const scaled = config.actionSettleMs * config.backoffFactor ** exponent;
	return Math.min(scaled, config.maxSettleMs);
}

function emptyEpisode(now: number, unhealthySince: number): RuntimeTaskSessionAutoRecovery {
	return {
		phase: "pending",
		continueAttempts: 0,
		replaceAttempts: 0,
		lastAction: null,
		lastActionAt: null,
		unhealthySince,
		lastReason: null,
		updatedAt: now,
	};
}

// Decide the next recovery step for a single session. Pure and deterministic.
export function decideSessionRecoveryAction(input: SessionRecoveryDecisionInput): SessionRecoveryDecision {
	const { summary, now, config } = input;
	const current = summary.autoRecovery ?? null;
	const status = summary.health?.status ?? "healthy";

	// --- Healthy path: wind the episode down. ---
	if (!isRecoverableHealthStatus(status)) {
		if (!current || current.phase === "idle") {
			return { action: "none", next: null };
		}
		if (current.phase === "recovered") {
			// Reset the budget only after the session has stayed healthy for a full
			// stable window since the last action — a genuine recovery, not a blip.
			const since = current.lastActionAt ?? current.updatedAt;
			if (now - since >= config.stableResetMs) {
				return {
					action: "none",
					next: {
						phase: "idle",
						continueAttempts: 0,
						replaceAttempts: 0,
						lastAction: null,
						lastActionAt: null,
						unhealthySince: null,
						lastReason: null,
						updatedAt: now,
					},
				};
			}
			return { action: "none", next: null };
		}
		// Was pending / recovering / failed and is now healthy → recovered.
		const recoveredVia = current.lastAction === "replace" ? "replacement" : "resume";
		return {
			action: "none",
			next: {
				...current,
				phase: "recovered",
				lastReason: current.lastAction
					? `Recovered after automatic ${recoveredVia}`
					: "Recovered without intervention",
				updatedAt: now,
			},
		};
	}

	// --- Unhealthy path. ---
	// Terminal failure already declared: never act again until a human intervenes
	// (clearing the unhealthy status flips us back to the healthy path above).
	if (current?.phase === "failed") {
		return { action: "none", next: null };
	}

	// Only running sessions are ours to recover; otherwise stand down and let the
	// existing review/attention surface handle it.
	if (!isRecoveryCandidateState(summary.state)) {
		return { action: "none", next: null };
	}

	const unhealthySince = current?.unhealthySince ?? now;
	const continueAttempts = current?.continueAttempts ?? 0;
	const replaceAttempts = current?.replaceAttempts ?? 0;
	const actionsTaken = continueAttempts + replaceAttempts;

	if (actionsTaken === 0) {
		// Hold through the initial grace so transient blips resolve untouched.
		if (now - unhealthySince < config.initialGraceMs) {
			if (current?.phase === "pending" && current.unhealthySince === unhealthySince) {
				return { action: "none", next: null };
			}
			return { action: "none", next: emptyEpisode(now, unhealthySince) };
		}
	} else if (current?.lastActionAt != null) {
		// Respect the backoff window between successive actions.
		if (now - current.lastActionAt < settleWindowMs(actionsTaken, config)) {
			return { action: "none", next: null };
		}
	}

	// Rate limits are transient and provider-wide: respawning the agent (replace) just
	// hits the same shared limit, and giving up is wrong for a condition that clears on
	// its own. So a rate-limited session is continue-only and never gives up — it keeps
	// nudging "continue" indefinitely (the backoff below is capped, so the cadence
	// plateaus rather than growing without bound). Every other status keeps the bounded
	// continue → replace → mark_failed escalation.
	if (status === "rate_limited" || continueAttempts < config.maxContinueAttempts) {
		const nextAttempt = continueAttempts + 1;
		return {
			action: "continue",
			next: {
				phase: "recovering",
				continueAttempts: nextAttempt,
				replaceAttempts,
				lastAction: "continue",
				lastActionAt: now,
				unhealthySince,
				lastReason: `Auto-resumed after ${describeStatus(status)} (attempt ${nextAttempt})`,
				updatedAt: now,
			},
		};
	}

	if (replaceAttempts < config.maxReplaceAttempts) {
		const nextAttempt = replaceAttempts + 1;
		return {
			action: "replace",
			next: {
				phase: "recovering",
				continueAttempts,
				replaceAttempts: nextAttempt,
				lastAction: "replace",
				lastActionAt: now,
				unhealthySince,
				lastReason: `Replaced unhealthy agent (attempt ${nextAttempt})`,
				updatedAt: now,
			},
		};
	}

	return {
		action: "mark_failed",
		next: {
			phase: "failed",
			continueAttempts,
			replaceAttempts,
			lastAction: current?.lastAction ?? null,
			lastActionAt: now,
			unhealthySince,
			lastReason: `Automatic recovery failed after ${continueAttempts} resume + ${replaceAttempts} replacement ${
				replaceAttempts === 1 ? "attempt" : "attempts"
			} — needs attention`,
			updatedAt: now,
		},
	};
}
