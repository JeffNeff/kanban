// Pure detection logic for task-agent session health.
//
// A health-check loop (see src/cline-sdk/cline-session-health-monitor.ts) runs
// periodically over every in-progress task session and uses `evaluateSessionHealth`
// to derive a structured { status, lastError, lastErrorAt, lastActivityAt } health
// state, which is persisted on the session summary (RuntimeTaskSessionSummary.health).
//
// Why detect from the summary instead of re-parsing raw SDK events:
// The cline-event-adapter is the single place that translates the typed Cline SDK
// error surfaces into normalized summary fields, so this module consumes those
// normalized fields rather than duplicating SDK-shape parsing (which would risk
// drifting from the adapter). The SDK error surfaces the adapter normalizes are:
//   - AgentErrorEvent      (`type: "error"`, `error: Error`, `recoverable: boolean`)
//   - AgentDoneEvent       (`type: "done"`, `reason: "error"`)
//   - run-finished/run-failed terminal failures
//   - start/send failures thrown by the SDK host
// All of those set either `latestHookActivity.hookEventName === "agent_error"` or
// `reviewReason === "error"` on the summary. Credit-limit (402) errors are flagged
// by `notificationType === "credit_limit"` and are excluded here because they have
// their own dedicated UI + auto-abort handling.
import type { RuntimeTaskSessionHealth, RuntimeTaskSessionSummary } from "./api-contract";

// How often the health monitor sweeps in-progress sessions. Kept short so an API
// error or stall surfaces on the board within a few seconds. Configurable via
// KANBAN_HEALTH_CHECK_INTERVAL_MS.
export const DEFAULT_SESSION_HEALTH_CHECK_INTERVAL_MS = 5_000;

// How long a "running" session may go without any activity (tokens, tool calls,
// hooks) before it is considered stuck. Conservative by default to avoid flagging
// legitimately long-running tool calls / model thinking. Configurable via
// KANBAN_SESSION_STUCK_THRESHOLD_MS.
export const DEFAULT_SESSION_STUCK_THRESHOLD_MS = 120_000;

export interface SessionHealthConfig {
	intervalMs: number;
	stuckThresholdMs: number;
}

function readPositiveIntEnv(name: string, fallback: number): number {
	const raw = process.env[name]?.trim();
	if (!raw) {
		return fallback;
	}
	const parsed = Number.parseInt(raw, 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

// Single source of truth for the health-check cadence and thresholds. Reads env
// overrides so the loop can be tuned without code changes (requirement: pick a
// sensible interval and make it configurable in one place).
export function resolveSessionHealthConfig(): SessionHealthConfig {
	return {
		intervalMs: readPositiveIntEnv("KANBAN_HEALTH_CHECK_INTERVAL_MS", DEFAULT_SESSION_HEALTH_CHECK_INTERVAL_MS),
		stuckThresholdMs: readPositiveIntEnv("KANBAN_SESSION_STUCK_THRESHOLD_MS", DEFAULT_SESSION_STUCK_THRESHOLD_MS),
	};
}

// Sessions in these states are "supposedly running" and therefore candidates for
// stuck detection. Queued sessions are intentionally excluded — they are
// legitimately waiting for a concurrency slot, not stalled.
function isActivelyRunning(state: RuntimeTaskSessionSummary["state"]): boolean {
	return state === "running";
}

// Latest sign of life for a session: the most recent of streamed output, hook
// activity, or session start. Used both for stuck detection and as a field the
// recovery task can read.
export function getSessionLastActivityAt(summary: RuntimeTaskSessionSummary): number | null {
	const candidates = [summary.lastOutputAt, summary.lastHookAt, summary.startedAt].filter(
		(value): value is number => typeof value === "number" && Number.isFinite(value),
	);
	if (candidates.length === 0) {
		return null;
	}
	return Math.max(...candidates);
}

function normalizeErrorText(value: string | null | undefined): string | null {
	if (typeof value !== "string") {
		return null;
	}
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

interface DetectedApiError {
	message: string | null;
	at: number | null;
}

// Detect a transient provider rate-limit / overload from the adapter-normalized
// summary fields. The event adapter tags these with `notificationType: "rate_limit"`
// (and keeps the session running rather than parking it in Review), so detection
// here is a simple marker read. Returns null when the session is not rate-limited.
function detectRateLimit(summary: RuntimeTaskSessionSummary): DetectedApiError | null {
	const hookActivity = summary.latestHookActivity;
	if (hookActivity?.notificationType !== "rate_limit") {
		return null;
	}
	const message =
		normalizeErrorText(hookActivity.finalMessage) ??
		normalizeErrorText(summary.warningMessage) ??
		normalizeErrorText(hookActivity.activityText);
	const at = summary.lastHookAt ?? summary.lastOutputAt ?? summary.updatedAt ?? null;
	return { message, at };
}

// Detect an API/agent error from the adapter-normalized summary fields. Returns
// null when there is no error, when the error is a credit-limit (already surfaced +
// auto-handled elsewhere), or when it is a rate-limit (handled as its own status).
function detectApiError(summary: RuntimeTaskSessionSummary): DetectedApiError | null {
	const hookActivity = summary.latestHookActivity;
	if (hookActivity?.notificationType === "credit_limit" || hookActivity?.notificationType === "rate_limit") {
		return null;
	}
	const hasAgentError = hookActivity?.hookEventName === "agent_error";
	const hasErrorReview = summary.reviewReason === "error";
	if (!hasAgentError && !hasErrorReview) {
		return null;
	}
	// Prefer the structured error text the adapter attaches to the error activity,
	// then the summary-level warning, before falling back to the activity label.
	const message = hasAgentError
		? (normalizeErrorText(hookActivity?.finalMessage) ??
			normalizeErrorText(summary.warningMessage) ??
			normalizeErrorText(hookActivity?.activityText))
		: (normalizeErrorText(summary.warningMessage) ?? normalizeErrorText(hookActivity?.finalMessage));
	const at = summary.lastHookAt ?? summary.lastOutputAt ?? summary.updatedAt ?? null;
	return { message, at };
}

// Derive the health state for a session purely from its summary and the current
// clock. Pure and deterministic so it can be unit-tested directly.
export function evaluateSessionHealth(
	summary: RuntimeTaskSessionSummary,
	nowMs: number,
	stuckThresholdMs: number = DEFAULT_SESSION_STUCK_THRESHOLD_MS,
): RuntimeTaskSessionHealth {
	const lastActivityAt = getSessionLastActivityAt(summary);

	// Rate limits are checked first: they are transient and auto-continued, so they
	// must win over both api_error and stuck (a rate-limited session sits idle
	// between retries and would otherwise read as stuck).
	const rateLimit = detectRateLimit(summary);
	if (rateLimit) {
		return {
			status: "rate_limited",
			lastError: rateLimit.message,
			lastErrorAt: rateLimit.at,
			lastActivityAt,
			checkedAt: nowMs,
		};
	}

	const apiError = detectApiError(summary);
	if (apiError) {
		return {
			status: "api_error",
			lastError: apiError.message,
			lastErrorAt: apiError.at,
			lastActivityAt,
			checkedAt: nowMs,
		};
	}

	if (isActivelyRunning(summary.state) && lastActivityAt !== null && nowMs - lastActivityAt > stuckThresholdMs) {
		return {
			status: "stuck",
			lastError: null,
			lastErrorAt: null,
			lastActivityAt,
			checkedAt: nowMs,
		};
	}

	return {
		status: "healthy",
		lastError: null,
		lastErrorAt: null,
		lastActivityAt,
		checkedAt: nowMs,
	};
}

// Whether a newly-evaluated health state is meaningfully different from the one
// already on the summary. `checkedAt` and `lastActivityAt` always drift, so they
// are deliberately ignored — the monitor should only persist (and broadcast)
// genuine status/error changes to avoid churn.
export function isSessionHealthStatusChanged(
	current: RuntimeTaskSessionHealth | null | undefined,
	next: RuntimeTaskSessionHealth,
): boolean {
	if (!current) {
		return next.status !== "healthy";
	}
	return current.status !== next.status || current.lastError !== next.lastError;
}

// Whether the monitor should write `next` onto the summary. A pure "healthy"
// result for a session that is already healthy (or has no recorded health) is a
// no-op and must not produce a write/broadcast; a recovery back to healthy from a
// prior unhealthy status must be written so the badge clears.
export function shouldPersistSessionHealth(
	current: RuntimeTaskSessionHealth | null | undefined,
	next: RuntimeTaskSessionHealth,
): boolean {
	return isSessionHealthStatusChanged(current, next);
}
