// Periodic driver that automatically recovers unhealthy in-progress agent
// sessions.
//
// This is the acting half of automatic recovery: it owns the interval loop,
// reads each session's already-computed `health` (written by SessionHealthMonitor),
// runs the pure escalation in src/core/session-recovery-escalation.ts, persists the
// resulting `autoRecovery` binding, and performs the chosen side-effecting action
// (continue / replace / mark_failed). It never re-derives health and is the single
// writer of `RuntimeTaskSessionSummary.autoRecovery`.
//
// Like SessionHealthMonitor it persists only when something changes, so a board
// with no unhealthy sessions produces no broadcast churn. An in-flight guard keeps
// a slow recovery action (a session respawn can take a while) from being
// re-triggered by the next sweep.
import type { RuntimeTaskSessionAutoRecovery, RuntimeTaskSessionSummary } from "../core/api-contract";
import {
	decideSessionRecoveryAction,
	isRecoverableHealthStatus,
	type RecoveryActionKind,
	resolveSessionRecoveryConfig,
	type SessionRecoveryConfig,
} from "../core/session-recovery-escalation";

export interface SessionRecoveryMonitorOptions {
	/** Snapshot of every known session summary (clones are fine — read-only here). */
	listSummaries: () => RuntimeTaskSessionSummary[];
	/** Persist + broadcast the next escalation state for a session. */
	applyAutoRecovery: (taskId: string, autoRecovery: RuntimeTaskSessionAutoRecovery) => void;
	/**
	 * Perform a recovery action. `reason` is the human-facing summary already
	 * recorded on the persisted binding, forwarded so terminal-failure handling can
	 * surface it. Implementations own their own error handling; a rejection here is
	 * swallowed so one bad action cannot kill the sweep loop.
	 */
	performAction: (taskId: string, action: Exclude<RecoveryActionKind, "none">, reason: string) => Promise<void>;
	/** Overrides the resolved KANBAN_RECOVERY_* config (chiefly for tests). */
	config?: Partial<SessionRecoveryConfig>;
	/** Clock injection for deterministic tests. */
	now?: () => number;
}

export class SessionRecoveryMonitor {
	private readonly listSummaries: () => RuntimeTaskSessionSummary[];
	private readonly applyAutoRecovery: (taskId: string, autoRecovery: RuntimeTaskSessionAutoRecovery) => void;
	private readonly performAction: (
		taskId: string,
		action: Exclude<RecoveryActionKind, "none">,
		reason: string,
	) => Promise<void>;
	private readonly config: SessionRecoveryConfig;
	private readonly now: () => number;
	private readonly inFlight = new Set<string>();
	private timer: ReturnType<typeof setInterval> | null = null;

	constructor(options: SessionRecoveryMonitorOptions) {
		this.config = { ...resolveSessionRecoveryConfig(), ...options.config };
		this.listSummaries = options.listSummaries;
		this.applyAutoRecovery = options.applyAutoRecovery;
		this.performAction = options.performAction;
		this.now = options.now ?? Date.now;
	}

	start(): void {
		if (this.timer || !this.config.enabled) {
			return;
		}
		this.timer = setInterval(() => {
			this.runOnce();
		}, this.config.intervalMs);
		// Never keep the process alive purely for the recovery sweep.
		this.timer.unref?.();
	}

	stop(): void {
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = null;
		}
	}

	// One sweep over all sessions. Exposed for tests so the decision + action
	// dispatch can be exercised without fake timers.
	runOnce(): void {
		if (!this.config.enabled) {
			return;
		}
		const nowMs = this.now();
		for (const summary of this.listSummaries()) {
			const status = summary.health?.status ?? "healthy";
			const phase = summary.autoRecovery?.phase ?? "idle";
			// Cheap pre-filter: only unhealthy sessions, or ones with an episode still
			// winding down (so the binding can transition to recovered / reset to idle).
			if (!isRecoverableHealthStatus(status) && phase === "idle") {
				continue;
			}
			// A recovery action for this task is still running; don't pile on.
			if (this.inFlight.has(summary.taskId)) {
				continue;
			}
			const decision = decideSessionRecoveryAction({ summary, now: nowMs, config: this.config });
			if (decision.next) {
				this.applyAutoRecovery(summary.taskId, decision.next);
			}
			if (decision.action === "none") {
				continue;
			}
			const reason = decision.next?.lastReason ?? "";
			const taskId = summary.taskId;
			this.inFlight.add(taskId);
			void Promise.resolve(this.performAction(taskId, decision.action, reason))
				.catch(() => {
					// performAction owns its own failure surfacing; swallow so a single
					// failed action can never tear down the sweep loop.
				})
				.finally(() => {
					this.inFlight.delete(taskId);
				});
		}
	}
}
