import { describe, expect, it } from "vitest";
import type { RuntimeTaskHookActivity, RuntimeTaskSessionSummary } from "../../../src/core/api-contract";
import {
	DEFAULT_SESSION_STUCK_THRESHOLD_MS,
	evaluateSessionHealth,
	getSessionLastActivityAt,
	isSessionHealthStatusChanged,
	resolveSessionHealthConfig,
	shouldPersistSessionHealth,
} from "../../../src/core/session-health";

const NOW = 1_000_000_000_000;

function hookActivity(overrides: Partial<RuntimeTaskHookActivity> = {}): RuntimeTaskHookActivity {
	return {
		activityText: null,
		toolName: null,
		toolInputSummary: null,
		finalMessage: null,
		hookEventName: null,
		notificationType: null,
		source: "cline-sdk",
		...overrides,
	};
}

function makeSummary(overrides: Partial<RuntimeTaskSessionSummary> = {}): RuntimeTaskSessionSummary {
	return {
		taskId: "task-1",
		state: "running",
		mode: "act",
		agentId: "cline",
		workspacePath: "/repo",
		pid: null,
		startedAt: NOW - 1_000,
		updatedAt: NOW - 1_000,
		lastOutputAt: NOW - 1_000,
		reviewReason: null,
		exitCode: null,
		lastHookAt: NOW - 1_000,
		latestHookActivity: null,
		warningMessage: null,
		latestTurnCheckpoint: null,
		previousTurnCheckpoint: null,
		recovery: null,
		health: null,
		...overrides,
	};
}

describe("getSessionLastActivityAt", () => {
	it("returns the most recent of output / hook / start timestamps", () => {
		const summary = makeSummary({ startedAt: 1, lastOutputAt: 50, lastHookAt: 30 });
		expect(getSessionLastActivityAt(summary)).toBe(50);
	});

	it("ignores null timestamps and falls back to whatever exists", () => {
		const summary = makeSummary({ startedAt: 42, lastOutputAt: null, lastHookAt: null });
		expect(getSessionLastActivityAt(summary)).toBe(42);
	});

	it("returns null when there is no activity at all", () => {
		const summary = makeSummary({ startedAt: null, lastOutputAt: null, lastHookAt: null });
		expect(getSessionLastActivityAt(summary)).toBeNull();
	});
});

describe("evaluateSessionHealth", () => {
	it("reports healthy for a running session with recent activity", () => {
		const summary = makeSummary({ lastOutputAt: NOW - 1_000, lastHookAt: NOW - 1_000 });
		const health = evaluateSessionHealth(summary, NOW);
		expect(health.status).toBe("healthy");
		expect(health.lastError).toBeNull();
		expect(health.lastActivityAt).toBe(NOW - 1_000);
		expect(health.checkedAt).toBe(NOW);
	});

	it("detects an API error while the session is still running (recoverable retry)", () => {
		const summary = makeSummary({
			state: "running",
			latestHookActivity: hookActivity({
				hookEventName: "agent_error",
				activityText: "Retrying after error: stream connection reset",
			}),
		});
		const health = evaluateSessionHealth(summary, NOW);
		expect(health.status).toBe("api_error");
		expect(health.lastError).toBe("Retrying after error: stream connection reset");
	});

	it("detects an API error from a non-recoverable failure (reviewReason error)", () => {
		const summary = makeSummary({
			state: "awaiting_review",
			reviewReason: "error",
			warningMessage: "401 unauthorized",
			latestHookActivity: hookActivity({
				hookEventName: "agent_error",
				finalMessage: "401 unauthorized",
			}),
		});
		const health = evaluateSessionHealth(summary, NOW);
		expect(health.status).toBe("api_error");
		expect(health.lastError).toBe("401 unauthorized");
		expect(health.lastErrorAt).toBe(summary.lastHookAt);
	});

	it("prefers the structured error message over the activity label", () => {
		const summary = makeSummary({
			latestHookActivity: hookActivity({
				hookEventName: "agent_error",
				finalMessage: "model stream failed",
				activityText: "Agent error: model stream failed",
			}),
		});
		expect(evaluateSessionHealth(summary, NOW).lastError).toBe("model stream failed");
	});

	it("does NOT flag credit-limit errors as api_error (handled elsewhere)", () => {
		const summary = makeSummary({
			state: "awaiting_review",
			reviewReason: "error",
			latestHookActivity: hookActivity({
				hookEventName: "agent_error",
				notificationType: "credit_limit",
				finalMessage: "Out of credits",
			}),
		});
		expect(evaluateSessionHealth(summary, NOW).status).toBe("healthy");
	});

	it("flags a rate_limit notificationType as rate_limited and carries the error text", () => {
		const summary = makeSummary({
			state: "running",
			latestHookActivity: hookActivity({
				hookEventName: "agent_error",
				notificationType: "rate_limit",
				finalMessage: "429 too many requests",
				activityText: "Rate limited — auto-retrying: 429 too many requests",
			}),
		});
		const health = evaluateSessionHealth(summary, NOW);
		expect(health.status).toBe("rate_limited");
		expect(health.lastError).toBe("429 too many requests");
	});

	it("prioritizes rate_limited over stuck (a rate-limited session sits idle between retries)", () => {
		const lastActivity = NOW - (DEFAULT_SESSION_STUCK_THRESHOLD_MS + 30_000);
		const summary = makeSummary({
			state: "running",
			startedAt: lastActivity,
			lastOutputAt: lastActivity,
			lastHookAt: lastActivity,
			latestHookActivity: hookActivity({
				hookEventName: "agent_error",
				notificationType: "rate_limit",
				finalMessage: "overloaded",
			}),
		});
		expect(evaluateSessionHealth(summary, NOW).status).toBe("rate_limited");
	});

	it("prioritizes rate_limited over api_error", () => {
		const summary = makeSummary({
			state: "awaiting_review",
			reviewReason: "error",
			latestHookActivity: hookActivity({
				hookEventName: "agent_error",
				notificationType: "rate_limit",
				finalMessage: "529 overloaded",
			}),
		});
		expect(evaluateSessionHealth(summary, NOW).status).toBe("rate_limited");
	});

	it("detects a stuck session: running but idle beyond the threshold", () => {
		const lastActivity = NOW - (DEFAULT_SESSION_STUCK_THRESHOLD_MS + 5_000);
		const summary = makeSummary({
			state: "running",
			startedAt: lastActivity,
			lastOutputAt: lastActivity,
			lastHookAt: lastActivity,
		});
		const health = evaluateSessionHealth(summary, NOW);
		expect(health.status).toBe("stuck");
		expect(health.lastActivityAt).toBe(lastActivity);
	});

	it("does not flag a running session as stuck until the threshold is exceeded", () => {
		const lastActivity = NOW - (DEFAULT_SESSION_STUCK_THRESHOLD_MS - 1_000);
		const summary = makeSummary({
			state: "running",
			startedAt: lastActivity,
			lastOutputAt: lastActivity,
			lastHookAt: lastActivity,
		});
		expect(evaluateSessionHealth(summary, NOW).status).toBe("healthy");
	});

	it("respects a custom stuck threshold", () => {
		const lastActivity = NOW - 10_000;
		const summary = makeSummary({
			state: "running",
			startedAt: lastActivity,
			lastOutputAt: lastActivity,
			lastHookAt: lastActivity,
		});
		expect(evaluateSessionHealth(summary, NOW, 5_000).status).toBe("stuck");
		expect(evaluateSessionHealth(summary, NOW, 60_000).status).toBe("healthy");
	});

	it("prioritizes api_error over stuck", () => {
		const lastActivity = NOW - (DEFAULT_SESSION_STUCK_THRESHOLD_MS + 5_000);
		const summary = makeSummary({
			state: "running",
			startedAt: lastActivity,
			lastOutputAt: lastActivity,
			lastHookAt: lastActivity,
			latestHookActivity: hookActivity({ hookEventName: "agent_error", finalMessage: "boom" }),
		});
		expect(evaluateSessionHealth(summary, NOW).status).toBe("api_error");
	});

	it.each(["queued", "awaiting_review", "idle", "interrupted"] as const)(
		"does not flag a %s session as stuck even when idle",
		(state) => {
			const lastActivity = NOW - (DEFAULT_SESSION_STUCK_THRESHOLD_MS + 60_000);
			const summary = makeSummary({
				state,
				startedAt: lastActivity,
				lastOutputAt: lastActivity,
				lastHookAt: lastActivity,
			});
			expect(evaluateSessionHealth(summary, NOW).status).toBe("healthy");
		},
	);
});

describe("isSessionHealthStatusChanged / shouldPersistSessionHealth", () => {
	const healthy = { status: "healthy" as const, lastError: null, lastErrorAt: null, lastActivityAt: 1, checkedAt: 2 };
	const apiError = {
		status: "api_error" as const,
		lastError: "boom",
		lastErrorAt: 1,
		lastActivityAt: 1,
		checkedAt: 2,
	};

	it("does not persist healthy when there is no prior health", () => {
		expect(shouldPersistSessionHealth(null, healthy)).toBe(false);
		expect(shouldPersistSessionHealth(undefined, healthy)).toBe(false);
	});

	it("does not persist healthy when already healthy", () => {
		expect(shouldPersistSessionHealth(healthy, { ...healthy, checkedAt: 999, lastActivityAt: 999 })).toBe(false);
	});

	it("persists a transition into an unhealthy status", () => {
		expect(shouldPersistSessionHealth(null, apiError)).toBe(true);
		expect(shouldPersistSessionHealth(healthy, apiError)).toBe(true);
	});

	it("persists a recovery back to healthy from an unhealthy status", () => {
		expect(shouldPersistSessionHealth(apiError, healthy)).toBe(true);
	});

	it("persists when the error message changes within the same status", () => {
		expect(isSessionHealthStatusChanged(apiError, { ...apiError, lastError: "different" })).toBe(true);
	});

	it("ignores checkedAt / lastActivityAt drift", () => {
		expect(isSessionHealthStatusChanged(apiError, { ...apiError, checkedAt: 5, lastActivityAt: 5 })).toBe(false);
	});
});

describe("resolveSessionHealthConfig", () => {
	it("returns positive numeric defaults", () => {
		const config = resolveSessionHealthConfig();
		expect(config.intervalMs).toBeGreaterThan(0);
		expect(config.stuckThresholdMs).toBeGreaterThan(0);
	});
});
