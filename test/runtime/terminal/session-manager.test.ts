import { describe, expect, it, vi } from "vitest";

import type { RuntimeTaskSessionSummary } from "../../../src/core/api-contract";
import { RECOVERY_CONTINUE_PROMPT } from "../../../src/core/session-recovery-escalation";
import { buildShellCommandLine } from "../../../src/core/shell";
import { TerminalSessionManager } from "../../../src/terminal/session-manager";

function createSummary(overrides: Partial<RuntimeTaskSessionSummary> = {}): RuntimeTaskSessionSummary {
	return {
		taskId: "task-1",
		state: "running",
		agentId: "claude",
		workspacePath: "/tmp/worktree",
		pid: 1234,
		startedAt: Date.now(),
		updatedAt: Date.now(),
		lastOutputAt: Date.now(),
		reviewReason: null,
		exitCode: null,
		lastHookAt: null,
		latestHookActivity: null,
		...overrides,
	};
}

describe("TerminalSessionManager", () => {
	it("clears trust prompt state when transitioning to review", () => {
		const manager = new TerminalSessionManager();
		const entry = {
			summary: createSummary({ state: "running", reviewReason: null }),
			active: {
				workspaceTrustBuffer: "trust this folder",
				awaitingCodexPromptAfterEnter: true,
			},
			listenerIdCounter: 1,
			listeners: new Map(),
		};
		const applySessionEvent = (
			manager as unknown as {
				applySessionEvent: (sessionEntry: unknown, event: { type: "hook.to_review" }) => RuntimeTaskSessionSummary;
			}
		).applySessionEvent;
		const nextSummary = applySessionEvent(entry, { type: "hook.to_review" });
		expect(nextSummary.state).toBe("awaiting_review");
		expect(entry.active.workspaceTrustBuffer).toBe("");
	});

	it("builds shell kickoff command lines with quoted arguments", () => {
		const commandLine = buildShellCommandLine("cline", ["--auto-approve-all", "hello world"]);
		expect(commandLine).toContain("cline");
		expect(commandLine).toContain("--auto-approve-all");
		expect(commandLine).toContain("hello world");
	});

	it("stores hook activity metadata on sessions", () => {
		const manager = new TerminalSessionManager();
		manager.hydrateFromRecord({
			"task-1": createSummary({ state: "running" }),
		});

		const updated = manager.applyHookActivity("task-1", {
			source: "claude",
			activityText: "Using Read",
			toolName: "Read",
		});

		expect(updated?.latestHookActivity?.source).toBe("claude");
		expect(updated?.latestHookActivity?.activityText).toBe("Using Read");
		expect(updated?.latestHookActivity?.toolName).toBe("Read");
		expect(typeof updated?.lastHookAt).toBe("number");
	});

	it("resets stale running sessions without active processes", () => {
		const manager = new TerminalSessionManager();
		manager.hydrateFromRecord({
			"task-1": createSummary({ state: "running" }),
		});

		const recovered = manager.recoverStaleSession("task-1");

		expect(recovered?.state).toBe("idle");
		expect(recovered?.pid).toBeNull();
		expect(recovered?.agentId).toBe("claude");
		expect(recovered?.workspacePath).toBeNull();
		expect(recovered?.reviewReason).toBeNull();
	});

	it("marks hydrated running sessions interrupted-but-resumable on startup (#411)", () => {
		const manager = new TerminalSessionManager();
		manager.hydrateFromRecord({
			"task-1": createSummary({ state: "running", pid: 4321 }),
		});

		const recovered = manager.recoverInterruptedSessionsOnStartup();

		expect(recovered.map((summary) => summary.taskId)).toEqual(["task-1"]);
		const summary = manager.getSummary("task-1");
		expect(summary?.state).toBe("interrupted");
		expect(summary?.reviewReason).toBe("interrupted");
		expect(summary?.pid).toBeNull();
		expect(summary?.agentId).toBe("claude");
		expect(summary?.recovery).toMatchObject({ resumeColumn: "in_progress", restoreResult: "pending" });
		expect(manager.hasActiveSession("task-1")).toBe(false);
	});

	it("keeps hydrated review sessions in review with a recovery binding on startup (#411)", () => {
		const manager = new TerminalSessionManager();
		manager.hydrateFromRecord({
			"task-1": createSummary({ state: "awaiting_review", reviewReason: "hook", pid: 4321 }),
		});

		const recovered = manager.recoverInterruptedSessionsOnStartup();

		expect(recovered.map((summary) => summary.taskId)).toEqual(["task-1"]);
		const summary = manager.getSummary("task-1");
		expect(summary?.state).toBe("awaiting_review");
		expect(summary?.reviewReason).toBe("hook");
		expect(summary?.pid).toBeNull();
		expect(summary?.recovery).toMatchObject({ resumeColumn: "review", restoreResult: "pending" });
	});

	it("leaves idle/failed sessions untouched during startup recovery", () => {
		const manager = new TerminalSessionManager();
		manager.hydrateFromRecord({
			"idle-task": createSummary({ taskId: "idle-task", state: "idle", pid: null }),
			"failed-task": createSummary({ taskId: "failed-task", state: "failed", reviewReason: "error" }),
		});

		const recovered = manager.recoverInterruptedSessionsOnStartup();

		expect(recovered).toHaveLength(0);
		expect(manager.getSummary("idle-task")?.state).toBe("idle");
		expect(manager.getSummary("idle-task")?.recovery ?? null).toBeNull();
		expect(manager.getSummary("failed-task")?.state).toBe("failed");
	});

	it("preserves a restored review session when recovering a stale reconnect", () => {
		const manager = new TerminalSessionManager();
		manager.hydrateFromRecord({
			"task-1": createSummary({ state: "awaiting_review", reviewReason: "hook" }),
		});
		manager.recoverInterruptedSessionsOnStartup();

		const recovered = manager.recoverStaleSession("task-1");

		expect(recovered?.state).toBe("awaiting_review");
		expect(recovered?.reviewReason).toBe("hook");
		expect(recovered?.recovery).toMatchObject({ resumeColumn: "review" });
	});

	it("renders a recovery placeholder snapshot for interrupted sessions without a PTY mirror (#411)", async () => {
		const manager = new TerminalSessionManager();
		manager.hydrateFromRecord({
			"task-1": createSummary({ state: "running" }),
		});
		manager.recoverInterruptedSessionsOnStartup();

		const snapshot = await manager.getRestoreSnapshot("task-1");

		expect(snapshot?.snapshot).toContain("interrupted when Kanban restarted");
		expect(snapshot?.snapshot).toContain("Resume to reconnect");
		expect(snapshot?.cols).toBeGreaterThan(0);
		expect(snapshot?.rows).toBeGreaterThan(0);
	});

	it("tracks only the latest two turn checkpoints", () => {
		const manager = new TerminalSessionManager();
		manager.hydrateFromRecord({
			"task-1": createSummary({ state: "running" }),
		});

		manager.applyTurnCheckpoint("task-1", {
			turn: 1,
			ref: "refs/kanban/checkpoints/task-1/turn/1",
			commit: "1111111",
			createdAt: 1,
		});
		manager.applyTurnCheckpoint("task-1", {
			turn: 2,
			ref: "refs/kanban/checkpoints/task-1/turn/2",
			commit: "2222222",
			createdAt: 2,
		});

		const summary = manager.getSummary("task-1");
		expect(summary?.latestTurnCheckpoint?.turn).toBe(2);
		expect(summary?.previousTurnCheckpoint?.turn).toBe(1);
	});

	it("does not replay raw PTY history when attaching an output listener", () => {
		const manager = new TerminalSessionManager();
		const onOutput = vi.fn();
		const entry = {
			summary: createSummary({ taskId: "task-probe", state: "running" }),
			active: {
				session: {},
				terminalProtocolFilter: {
					pendingChunk: null,
					interceptOscColorQueries: true,
					suppressDeviceAttributeQueries: false,
				},
			},
			terminalStateMirror: null,
			listenerIdCounter: 1,
			listeners: new Map(),
		};
		(
			manager as unknown as {
				entries: Map<string, typeof entry>;
			}
		).entries.set("task-probe", entry);

		manager.attach("task-probe", {
			onOutput,
		});

		expect(onOutput).not.toHaveBeenCalled();
		expect(entry.active.terminalProtocolFilter.interceptOscColorQueries).toBe(false);
	});

	it("keeps the startup probe filter enabled when only a non-output listener attaches", () => {
		const manager = new TerminalSessionManager();
		const entry = {
			summary: createSummary({ taskId: "task-control-first", state: "running" }),
			active: {
				session: {
					write: vi.fn(),
				},
				terminalProtocolFilter: {
					pendingChunk: null,
					interceptOscColorQueries: true,
					suppressDeviceAttributeQueries: false,
				},
			},
			terminalStateMirror: null,
			listenerIdCounter: 1,
			listeners: new Map(),
		};
		(
			manager as unknown as {
				entries: Map<string, typeof entry>;
			}
		).entries.set("task-control-first", entry);

		manager.attach("task-control-first", {
			onState: vi.fn(),
			onExit: vi.fn(),
		});

		expect(entry.active.terminalProtocolFilter.interceptOscColorQueries).toBe(true);
		expect(entry.active.terminalProtocolFilter.pendingChunk).toBeNull();
	});

	it("forwards pixel dimensions through resize when provided", () => {
		const manager = new TerminalSessionManager();
		const resizeSpy = vi.fn();
		const resizeMirrorSpy = vi.fn();
		const entry = {
			summary: createSummary({ taskId: "task-resize", state: "running" }),
			active: {
				session: {
					resize: resizeSpy,
				},
				cols: 80,
				rows: 24,
			},
			terminalStateMirror: {
				resize: resizeMirrorSpy,
			},
			listenerIdCounter: 1,
			listeners: new Map(),
		};
		(
			manager as unknown as {
				entries: Map<string, typeof entry>;
			}
		).entries.set("task-resize", entry);

		const resized = manager.resize("task-resize", 100, 30, 1200, 720);
		expect(resized).toBe(true);
		expect(resizeSpy).toHaveBeenCalledWith(100, 30, 1200, 720);
		expect(resizeMirrorSpy).toHaveBeenCalledWith(100, 30);
	});

	it("returns the latest terminal restore snapshot when available", async () => {
		const manager = new TerminalSessionManager();
		const getSnapshotSpy = vi.fn(async () => ({
			snapshot: "serialized terminal",
			cols: 120,
			rows: 40,
		}));
		const entry = {
			summary: createSummary({ taskId: "task-restore", state: "running" }),
			active: null,
			terminalStateMirror: {
				getSnapshot: getSnapshotSpy,
			},
			listenerIdCounter: 1,
			listeners: new Map(),
		};
		(
			manager as unknown as {
				entries: Map<string, typeof entry>;
			}
		).entries.set("task-restore", entry);

		const snapshot = await manager.getRestoreSnapshot("task-restore");

		expect(snapshot).toEqual({
			snapshot: "serialized terminal",
			cols: 120,
			rows: 40,
		});
		expect(getSnapshotSpy).toHaveBeenCalledTimes(1);
	});
});

describe("TerminalSessionManager rate/session-limit auto-continue", () => {
	const SESSION_LIMIT_BANNER = "You've hit your session limit · resets 3pm";

	interface FakeEntryOptions {
		state?: RuntimeTaskSessionSummary["state"];
		reviewReason?: RuntimeTaskSessionSummary["reviewReason"];
		recentOutput?: string;
		health?: RuntimeTaskSessionSummary["health"];
		rateLimitParkSuppressed?: boolean;
		lastOutputAt?: number | null;
	}

	function registerEntry(manager: TerminalSessionManager, taskId: string, options: FakeEntryOptions = {}) {
		const writeSpy = vi.fn();
		const entry = {
			summary: createSummary({
				taskId,
				state: options.state ?? "running",
				reviewReason: options.reviewReason ?? null,
				health: options.health ?? null,
				lastOutputAt: options.lastOutputAt ?? Date.now(),
			}),
			active: { session: { write: writeSpy } },
			terminalStateMirror: {
				getRecentOutput: vi.fn(async () => options.recentOutput ?? ""),
			},
			listenerIdCounter: 1,
			listeners: new Map(),
			rateLimitParkSuppressed: options.rateLimitParkSuppressed ?? false,
		};
		(manager as unknown as { entries: Map<string, typeof entry> }).entries.set(taskId, entry);
		return { entry, writeSpy };
	}

	it("marks a session-limited terminal agent rate_limited and keeps it In Progress", async () => {
		const manager = new TerminalSessionManager({ autoStartRateLimitRecovery: false });
		const { entry } = registerEntry(manager, "task-1", {
			state: "running",
			recentOutput: `Working on the task…\n${SESSION_LIMIT_BANNER}`,
		});

		await manager.runRateLimitScanOnce();

		expect(entry.summary.state).toBe("running");
		expect(entry.summary.health?.status).toBe("rate_limited");
		expect(entry.summary.health?.lastError).toContain("session limit");
		expect(entry.summary.latestHookActivity?.notificationType).toBe("rate_limit");
	});

	it("pulls a freshly-parked session back to In Progress when the limit banner appears", async () => {
		const manager = new TerminalSessionManager({ autoStartRateLimitRecovery: false });
		const { entry } = registerEntry(manager, "task-1", {
			state: "awaiting_review",
			reviewReason: "hook",
			recentOutput: SESSION_LIMIT_BANNER,
		});

		await manager.runRateLimitScanOnce();

		expect(entry.summary.state).toBe("running");
		expect(entry.summary.health?.status).toBe("rate_limited");
	});

	it("auto-continues a rate-limited terminal session through the recovery monitor", async () => {
		const manager = new TerminalSessionManager({
			autoStartRateLimitRecovery: false,
			// Skip the grace window so a single recovery sweep performs the continue.
			rateLimitRecoveryConfig: { enabled: true, initialGraceMs: 0 },
		});
		const { entry, writeSpy } = registerEntry(manager, "task-1", {
			state: "running",
			recentOutput: SESSION_LIMIT_BANNER,
		});

		await manager.runRateLimitScanOnce();
		expect(entry.summary.health?.status).toBe("rate_limited");

		manager.runRateLimitRecoveryOnce();

		expect(writeSpy).toHaveBeenCalledTimes(1);
		const written = (writeSpy.mock.calls[0]?.[0] as Buffer).toString("utf8");
		expect(written).toContain(RECOVERY_CONTINUE_PROMPT);
		expect(entry.summary.autoRecovery?.lastAction).toBe("continue");
	});

	it("suppresses the Stop-hook review transition while rate-limited", () => {
		const manager = new TerminalSessionManager({ autoStartRateLimitRecovery: false });
		const { entry } = registerEntry(manager, "task-1", {
			state: "running",
			health: {
				status: "rate_limited",
				lastError: "Session limit reached",
				lastErrorAt: null,
				lastActivityAt: null,
				checkedAt: 0,
			},
		});

		manager.transitionToReview("task-1", "hook");

		expect(entry.summary.state).toBe("running");
		expect(entry.rateLimitParkSuppressed).toBe(true);
	});

	it("clears rate-limited once the banner leaves the recent output", async () => {
		const manager = new TerminalSessionManager({ autoStartRateLimitRecovery: false });
		const { entry } = registerEntry(manager, "task-1", {
			state: "running",
			health: {
				status: "rate_limited",
				lastError: "Session limit reached",
				lastErrorAt: null,
				lastActivityAt: null,
				checkedAt: 0,
			},
			recentOutput: "Back to making real progress on the task.",
		});

		await manager.runRateLimitScanOnce();

		expect(entry.summary.health?.status).toBe("healthy");
		expect(entry.summary.latestHookActivity?.notificationType ?? null).toBeNull();
	});
});
