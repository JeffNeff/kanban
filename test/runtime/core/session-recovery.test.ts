import { describe, expect, it } from "vitest";

import type { RuntimeTaskSessionSummary } from "../../../src/core/api-contract";
import {
	buildInterruptedRecoveryPatch,
	isResumableInterruptedState,
	resolveResumeColumn,
} from "../../../src/core/session-recovery";

function createSummary(overrides: Partial<RuntimeTaskSessionSummary> = {}): RuntimeTaskSessionSummary {
	return {
		taskId: "task-1",
		state: "running",
		agentId: "claude",
		workspacePath: "/tmp/worktree",
		pid: 1234,
		startedAt: 1,
		updatedAt: 2,
		lastOutputAt: 3,
		reviewReason: null,
		exitCode: null,
		lastHookAt: null,
		latestHookActivity: null,
		recovery: null,
		...overrides,
	};
}

describe("session-recovery", () => {
	it("resolves the resume column from the board column first, then session state", () => {
		expect(resolveResumeColumn(createSummary({ state: "running" }), "review")).toBe("review");
		expect(resolveResumeColumn(createSummary({ state: "awaiting_review" }), "in_progress")).toBe("review");
		expect(resolveResumeColumn(createSummary({ state: "running" }), "in_progress")).toBe("in_progress");
		expect(resolveResumeColumn(createSummary({ state: "running" }), null)).toBe("in_progress");
	});

	it("turns running work into an interrupted resumable session", () => {
		const patch = buildInterruptedRecoveryPatch(createSummary({ state: "running" }), "in_progress", 100);
		expect(patch.state).toBe("interrupted");
		expect(patch.reviewReason).toBe("interrupted");
		expect(patch.pid).toBeNull();
		expect(patch.recovery).toEqual({ interruptedAt: 100, resumeColumn: "in_progress", restoreResult: "pending" });
	});

	it("keeps review work in awaiting_review while binding recovery", () => {
		const patch = buildInterruptedRecoveryPatch(
			createSummary({ state: "awaiting_review", reviewReason: "hook" }),
			"review",
			100,
		);
		expect(patch.state).toBe("awaiting_review");
		expect(patch.reviewReason).toBe("hook");
		expect(patch.recovery).toEqual({ interruptedAt: 100, resumeColumn: "review", restoreResult: "pending" });
	});

	it("preserves the original interruption time across repeated reconciliations", () => {
		const summary = createSummary({
			state: "interrupted",
			recovery: { interruptedAt: 42, resumeColumn: "in_progress", restoreResult: "pending" },
		});
		const patch = buildInterruptedRecoveryPatch(summary, "in_progress", 999);
		expect(patch.recovery?.interruptedAt).toBe(42);
	});

	it("treats only in-flight states as resumable", () => {
		expect(isResumableInterruptedState("running")).toBe(true);
		expect(isResumableInterruptedState("awaiting_review")).toBe(true);
		expect(isResumableInterruptedState("interrupted")).toBe(true);
		expect(isResumableInterruptedState("idle")).toBe(false);
		expect(isResumableInterruptedState("failed")).toBe(false);
	});
});
