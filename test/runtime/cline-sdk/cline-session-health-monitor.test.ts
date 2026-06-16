import { describe, expect, it, vi } from "vitest";
import { SessionHealthMonitor } from "../../../src/cline-sdk/cline-session-health-monitor";
import type {
	RuntimeTaskHookActivity,
	RuntimeTaskSessionHealth,
	RuntimeTaskSessionSummary,
} from "../../../src/core/api-contract";
import { DEFAULT_SESSION_STUCK_THRESHOLD_MS } from "../../../src/core/session-health";

const NOW = 2_000_000_000_000;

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

interface Harness {
	monitor: SessionHealthMonitor;
	applied: Array<{ taskId: string; health: RuntimeTaskSessionHealth }>;
}

function createHarness(summaries: RuntimeTaskSessionSummary[], stuckThresholdMs?: number): Harness {
	const applied: Array<{ taskId: string; health: RuntimeTaskSessionHealth }> = [];
	const monitor = new SessionHealthMonitor({
		listSummaries: () => summaries.map((summary) => ({ ...summary })),
		applyHealth: (taskId, health) => {
			applied.push({ taskId, health });
		},
		now: () => NOW,
		stuckThresholdMs,
	});
	return { monitor, applied };
}

describe("SessionHealthMonitor.runOnce", () => {
	it("does not write health for healthy sessions with no prior health", () => {
		const { monitor, applied } = createHarness([makeSummary()]);
		monitor.runOnce();
		expect(applied).toEqual([]);
	});

	it("writes api_error health for a session showing an agent error", () => {
		const { monitor, applied } = createHarness([
			makeSummary({
				latestHookActivity: hookActivity({ hookEventName: "agent_error", finalMessage: "529 overloaded" }),
			}),
		]);
		monitor.runOnce();
		expect(applied).toHaveLength(1);
		expect(applied[0]?.taskId).toBe("task-1");
		expect(applied[0]?.health.status).toBe("api_error");
		expect(applied[0]?.health.lastError).toBe("529 overloaded");
	});

	it("writes stuck health for a running session idle past the threshold", () => {
		const idle = NOW - (DEFAULT_SESSION_STUCK_THRESHOLD_MS + 10_000);
		const { monitor, applied } = createHarness([
			makeSummary({ startedAt: idle, lastOutputAt: idle, lastHookAt: idle }),
		]);
		monitor.runOnce();
		expect(applied).toHaveLength(1);
		expect(applied[0]?.health.status).toBe("stuck");
	});

	it("clears prior unhealthy health back to healthy once the session recovers", () => {
		const priorHealth: RuntimeTaskSessionHealth = {
			status: "api_error",
			lastError: "boom",
			lastErrorAt: NOW - 5_000,
			lastActivityAt: NOW - 5_000,
			checkedAt: NOW - 5_000,
		};
		const { monitor, applied } = createHarness([
			makeSummary({
				health: priorHealth,
				latestHookActivity: hookActivity({ hookEventName: "tool_result", activityText: "Completed read_file" }),
			}),
		]);
		monitor.runOnce();
		expect(applied).toHaveLength(1);
		expect(applied[0]?.health.status).toBe("healthy");
	});

	it("does not re-write an unchanged unhealthy status", () => {
		const priorHealth: RuntimeTaskSessionHealth = {
			status: "api_error",
			lastError: "529 overloaded",
			lastErrorAt: NOW - 1_000,
			lastActivityAt: NOW - 1_000,
			checkedAt: NOW - 1_000,
		};
		const { monitor, applied } = createHarness([
			makeSummary({
				health: priorHealth,
				latestHookActivity: hookActivity({ hookEventName: "agent_error", finalMessage: "529 overloaded" }),
			}),
		]);
		monitor.runOnce();
		expect(applied).toEqual([]);
	});

	it("evaluates every session in the list independently", () => {
		const idle = NOW - (DEFAULT_SESSION_STUCK_THRESHOLD_MS + 10_000);
		const { monitor, applied } = createHarness([
			makeSummary({ taskId: "healthy-task" }),
			makeSummary({
				taskId: "error-task",
				latestHookActivity: hookActivity({ hookEventName: "agent_error", finalMessage: "boom" }),
			}),
			makeSummary({ taskId: "stuck-task", startedAt: idle, lastOutputAt: idle, lastHookAt: idle }),
		]);
		monitor.runOnce();
		const byTask = new Map(applied.map((entry) => [entry.taskId, entry.health.status]));
		expect(byTask.get("healthy-task")).toBeUndefined();
		expect(byTask.get("error-task")).toBe("api_error");
		expect(byTask.get("stuck-task")).toBe("stuck");
	});
});

describe("SessionHealthMonitor start/stop", () => {
	it("sweeps on the configured interval and stops cleanly", () => {
		vi.useFakeTimers();
		try {
			const listSummaries = vi.fn(() => [] as RuntimeTaskSessionSummary[]);
			const monitor = new SessionHealthMonitor({
				listSummaries,
				applyHealth: () => {},
				intervalMs: 1_000,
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
