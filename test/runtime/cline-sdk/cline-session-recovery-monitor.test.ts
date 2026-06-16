import { describe, expect, it, vi } from "vitest";
import { SessionRecoveryMonitor } from "../../../src/cline-sdk/cline-session-recovery-monitor";
import type {
	RuntimeTaskSessionAutoRecovery,
	RuntimeTaskSessionHealth,
	RuntimeTaskSessionHealthStatus,
	RuntimeTaskSessionSummary,
} from "../../../src/core/api-contract";
import type { SessionRecoveryConfig } from "../../../src/core/session-recovery-escalation";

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

function health(status: RuntimeTaskSessionHealthStatus): RuntimeTaskSessionHealth {
	return { status, lastError: null, lastErrorAt: null, lastActivityAt: NOW - 1_000, checkedAt: NOW };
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
		autoRecovery: null,
		...overrides,
	};
}

interface Harness {
	monitor: SessionRecoveryMonitor;
	applied: Array<{ taskId: string; autoRecovery: RuntimeTaskSessionAutoRecovery }>;
	actions: Array<{ taskId: string; action: string; reason: string }>;
}

function createHarness(
	summaries: RuntimeTaskSessionSummary[],
	options: {
		config?: Partial<SessionRecoveryConfig>;
		performAction?: (taskId: string, action: string, reason: string) => Promise<void>;
	} = {},
): Harness {
	const applied: Array<{ taskId: string; autoRecovery: RuntimeTaskSessionAutoRecovery }> = [];
	const actions: Array<{ taskId: string; action: string; reason: string }> = [];
	const monitor = new SessionRecoveryMonitor({
		listSummaries: () => summaries.map((summary) => ({ ...summary })),
		applyAutoRecovery: (taskId, nextAutoRecovery) => {
			applied.push({ taskId, autoRecovery: nextAutoRecovery });
			const index = summaries.findIndex((summary) => summary.taskId === taskId);
			if (index >= 0) {
				summaries[index] = { ...summaries[index], autoRecovery: nextAutoRecovery } as RuntimeTaskSessionSummary;
			}
		},
		performAction: async (taskId, action, reason) => {
			actions.push({ taskId, action, reason });
			await options.performAction?.(taskId, action, reason);
		},
		now: () => NOW,
		config: { ...CONFIG, ...options.config },
	});
	return { monitor, applied, actions };
}

describe("SessionRecoveryMonitor.runOnce", () => {
	it("ignores healthy sessions with no recovery episode", () => {
		const { monitor, applied, actions } = createHarness([makeSummary({ health: health("healthy") })]);
		monitor.runOnce();
		expect(applied).toEqual([]);
		expect(actions).toEqual([]);
	});

	it("records a pending binding without acting while in the grace window", () => {
		const { monitor, applied, actions } = createHarness([makeSummary({ health: health("api_error") })]);
		monitor.runOnce();
		expect(applied).toHaveLength(1);
		expect(applied[0]?.autoRecovery.phase).toBe("pending");
		expect(actions).toEqual([]);
	});

	it("persists the escalation binding and dispatches a continue once past grace", () => {
		const { monitor, applied, actions } = createHarness([
			makeSummary({
				health: health("api_error"),
				autoRecovery: autoRecovery({ phase: "pending", unhealthySince: NOW - 20_000 }),
			}),
		]);
		monitor.runOnce();
		expect(applied).toHaveLength(1);
		expect(applied[0]?.autoRecovery.phase).toBe("recovering");
		expect(actions).toEqual([{ taskId: "task-1", action: "continue", reason: applied[0]?.autoRecovery.lastReason }]);
	});

	it("dispatches mark_failed with the recorded reason when the budget is exhausted", () => {
		const { monitor, applied, actions } = createHarness([
			makeSummary({
				health: health("api_error"),
				autoRecovery: autoRecovery({
					phase: "recovering",
					continueAttempts: 2,
					replaceAttempts: 1,
					lastAction: "replace",
					lastActionAt: NOW - 300_000,
				}),
			}),
		]);
		monitor.runOnce();
		expect(actions).toHaveLength(1);
		expect(actions[0]?.action).toBe("mark_failed");
		expect(actions[0]?.reason).toContain("needs attention");
		expect(applied[0]?.autoRecovery.phase).toBe("failed");
	});

	it("persists a recovered binding without dispatching an action", () => {
		const { monitor, applied, actions } = createHarness([
			makeSummary({
				health: health("healthy"),
				autoRecovery: autoRecovery({ phase: "recovering", continueAttempts: 1, lastAction: "continue" }),
			}),
		]);
		monitor.runOnce();
		expect(applied).toHaveLength(1);
		expect(applied[0]?.autoRecovery.phase).toBe("recovered");
		expect(actions).toEqual([]);
	});

	it("does not re-dispatch while a recovery action for the task is still in flight", async () => {
		let release: () => void = () => {};
		const pending = new Promise<void>((resolve) => {
			release = resolve;
		});
		const { monitor, actions } = createHarness(
			[
				makeSummary({
					health: health("api_error"),
					autoRecovery: autoRecovery({ phase: "pending", unhealthySince: NOW - 20_000 }),
				}),
			],
			{ performAction: () => pending },
		);
		monitor.runOnce();
		monitor.runOnce();
		expect(actions).toHaveLength(1);
		release();
		await pending;
	});

	it("evaluates each session independently in one sweep", () => {
		const { monitor, actions } = createHarness([
			makeSummary({ taskId: "healthy", health: health("healthy") }),
			makeSummary({
				taskId: "erroring",
				health: health("api_error"),
				autoRecovery: autoRecovery({ phase: "pending", unhealthySince: NOW - 20_000 }),
			}),
			makeSummary({
				taskId: "stalled",
				health: health("stuck"),
				autoRecovery: autoRecovery({ phase: "pending", unhealthySince: NOW - 20_000 }),
			}),
		]);
		monitor.runOnce();
		const byTask = new Map(actions.map((entry) => [entry.taskId, entry.action]));
		expect(byTask.get("healthy")).toBeUndefined();
		expect(byTask.get("erroring")).toBe("continue");
		expect(byTask.get("stalled")).toBe("continue");
	});

	it("does nothing when automatic recovery is disabled", () => {
		const { monitor, applied, actions } = createHarness(
			[
				makeSummary({
					health: health("api_error"),
					autoRecovery: autoRecovery({ phase: "pending", unhealthySince: NOW - 20_000 }),
				}),
			],
			{ config: { enabled: false } },
		);
		monitor.runOnce();
		expect(applied).toEqual([]);
		expect(actions).toEqual([]);
	});
});

describe("SessionRecoveryMonitor start/stop", () => {
	it("does not start a timer when disabled", () => {
		vi.useFakeTimers();
		try {
			const listSummaries = vi.fn(() => [] as RuntimeTaskSessionSummary[]);
			const monitor = new SessionRecoveryMonitor({
				listSummaries,
				applyAutoRecovery: () => {},
				performAction: async () => {},
				config: { ...CONFIG, enabled: false },
				now: () => NOW,
			});
			monitor.start();
			vi.advanceTimersByTime(20_000);
			expect(listSummaries).not.toHaveBeenCalled();
			monitor.stop();
		} finally {
			vi.useRealTimers();
		}
	});

	it("sweeps on the configured interval and stops cleanly", () => {
		vi.useFakeTimers();
		try {
			const listSummaries = vi.fn(() => [] as RuntimeTaskSessionSummary[]);
			const monitor = new SessionRecoveryMonitor({
				listSummaries,
				applyAutoRecovery: () => {},
				performAction: async () => {},
				config: { ...CONFIG, intervalMs: 1_000 },
				now: () => NOW,
			});
			monitor.start();
			vi.advanceTimersByTime(3_500);
			expect(listSummaries).toHaveBeenCalledTimes(3);
			monitor.stop();
			vi.advanceTimersByTime(5_000);
			expect(listSummaries).toHaveBeenCalledTimes(3);
		} finally {
			vi.useRealTimers();
		}
	});
});
