// Periodic health check over all in-progress task agent sessions.
//
// Owns the interval loop required to catch problems that have no triggering
// event — chiefly stalls (a "running" session that has gone silent) and the
// clearing/escalation of error states over time. On each sweep it re-derives
// each session's health via the pure `evaluateSessionHealth` (src/core/session-health.ts)
// and persists the result only when the status meaningfully changes, so a healthy
// board produces no broadcast churn.
//
// The monitor is the single writer of `RuntimeTaskSessionSummary.health`; every
// other summary mutation just carries the last-written value forward. That keeps
// the surfaced state consistent and gives the follow-on recovery task one place to
// read from (`summary.health`) without re-detecting.
import type { RuntimeTaskSessionHealth, RuntimeTaskSessionSummary } from "../core/api-contract";
import { evaluateSessionHealth, resolveSessionHealthConfig, shouldPersistSessionHealth } from "../core/session-health";

export interface SessionHealthMonitorOptions {
	/** Snapshot of every known session summary (clones are fine — read-only here). */
	listSummaries: () => RuntimeTaskSessionSummary[];
	/** Persist + broadcast a newly-evaluated health state for a session. */
	applyHealth: (taskId: string, health: RuntimeTaskSessionHealth) => void;
	/** Sweep cadence. Defaults to the resolved KANBAN_HEALTH_CHECK_INTERVAL_MS config. */
	intervalMs?: number;
	/** Idle threshold for stuck detection. Defaults to the resolved config. */
	stuckThresholdMs?: number;
	/** Clock injection for deterministic tests. */
	now?: () => number;
}

export class SessionHealthMonitor {
	private readonly listSummaries: () => RuntimeTaskSessionSummary[];
	private readonly applyHealth: (taskId: string, health: RuntimeTaskSessionHealth) => void;
	private readonly intervalMs: number;
	private readonly stuckThresholdMs: number;
	private readonly now: () => number;
	private timer: ReturnType<typeof setInterval> | null = null;

	constructor(options: SessionHealthMonitorOptions) {
		const config = resolveSessionHealthConfig();
		this.listSummaries = options.listSummaries;
		this.applyHealth = options.applyHealth;
		this.intervalMs = options.intervalMs ?? config.intervalMs;
		this.stuckThresholdMs = options.stuckThresholdMs ?? config.stuckThresholdMs;
		this.now = options.now ?? Date.now;
	}

	start(): void {
		if (this.timer) {
			return;
		}
		this.timer = setInterval(() => {
			this.runOnce();
		}, this.intervalMs);
		// Never keep the process alive purely for the health sweep.
		this.timer.unref?.();
	}

	stop(): void {
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = null;
		}
	}

	// One sweep over all sessions. Exposed for tests so the detection + persistence
	// decision can be exercised without fake timers.
	runOnce(): void {
		const nowMs = this.now();
		for (const summary of this.listSummaries()) {
			const next = evaluateSessionHealth(summary, nowMs, this.stuckThresholdMs);
			if (shouldPersistSessionHealth(summary.health, next)) {
				this.applyHealth(summary.taskId, next);
			}
		}
	}
}
