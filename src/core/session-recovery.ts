import type {
	RuntimeBoardColumnId,
	RuntimeTaskRestoreColumn,
	RuntimeTaskSessionRecovery,
	RuntimeTaskSessionSummary,
} from "./api-contract";

// `interrupted` is produced exclusively when Kanban tears a live session down
// (graceful shutdown or workspace removal) — a normal agent exit transitions to
// `awaiting_review`. So an `interrupted`/`awaiting_review` session whose process
// is gone after a restart is always resumable rather than lost work (issue #411).

/**
 * Resolve which column an interrupted/stale session should be resumed back into.
 * Review sessions keep their review affordances; everything else returns to the
 * in-progress lane.
 */
export function resolveResumeColumn(
	summary: Pick<RuntimeTaskSessionSummary, "state">,
	columnId?: RuntimeBoardColumnId | null,
): RuntimeTaskRestoreColumn {
	if (columnId === "review" || summary.state === "awaiting_review") {
		return "review";
	}
	return "in_progress";
}

/**
 * Build the patch that marks a session interrupted-but-resumable after its live
 * process dies. Review sessions stay `awaiting_review` so the review UI keeps
 * working; in-progress sessions become `interrupted`. Both gain a persisted
 * recovery binding so the card survives a restart in place.
 */
export function buildInterruptedRecoveryPatch(
	summary: Pick<RuntimeTaskSessionSummary, "state" | "reviewReason" | "recovery">,
	resumeColumn: RuntimeTaskRestoreColumn,
	interruptedAt: number,
): Partial<RuntimeTaskSessionSummary> {
	const recovery: RuntimeTaskSessionRecovery = {
		// Preserve the original interruption time across repeated reconciliations.
		interruptedAt: summary.recovery?.interruptedAt ?? interruptedAt,
		resumeColumn,
		restoreResult: "pending",
	};

	if (resumeColumn === "review") {
		return {
			state: "awaiting_review",
			reviewReason: summary.reviewReason ?? "interrupted",
			pid: null,
			recovery,
		};
	}

	return {
		state: "interrupted",
		reviewReason: "interrupted",
		pid: null,
		recovery,
	};
}

/**
 * Whether a persisted session is in a state that warrants recovery handling
 * (its live process is presumed gone after a restart/crash).
 */
export function isResumableInterruptedState(state: RuntimeTaskSessionSummary["state"]): boolean {
	return state === "running" || state === "awaiting_review" || state === "interrupted";
}
