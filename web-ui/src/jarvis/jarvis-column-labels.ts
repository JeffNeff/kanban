// Human-facing column vocabulary for the Jarvis voice model.
//
// The board's terminal column id is `trash`, but to the user (and Jarvis) it is
// the "done" column — the model must NEVER say "trash". A task's reportable
// status comes primarily from its COLUMN; a live session state is only meaningful
// for tasks an agent is actively working (in_progress / review). Backlog tasks
// haven't started, done tasks are finished, and any lingering session state on a
// done task is STALE and must not be reported as live status (that was the source
// of "N tasks in trash awaiting review").

import type { RuntimeTaskSessionState } from "@/runtime/types";
import type { BoardColumnId } from "@/types/board";

const COLUMN_LABELS: Record<BoardColumnId, string> = {
	backlog: "backlog",
	in_progress: "in_progress",
	review: "review",
	trash: "done",
};

/** Plain-English column name for the model (maps the `trash` id to "done"). */
export function jarvisColumnLabel(id: BoardColumnId): string {
	return COLUMN_LABELS[id] ?? id;
}

/** Resolve a model-supplied column name (human label or raw id) back to a board id. */
export function jarvisColumnIdFromLabel(label: string): BoardColumnId | null {
	if (label === "done") {
		return "trash";
	}
	return label in COLUMN_LABELS ? (label as BoardColumnId) : null;
}

/** Model-facing column names, for tool enums (no `trash`). */
export const JARVIS_COLUMN_NAMES = ["backlog", "in_progress", "review", "done"] as const;

/** Columns whose tasks are live agent work — the only ones where a session state
 *  should be reported or counted as "active". */
export const JARVIS_ACTIVE_COLUMNS: ReadonlySet<BoardColumnId> = new Set<BoardColumnId>(["in_progress", "review"]);

/**
 * The status to report for a task, derived from its column first so finished and
 * not-started tasks never inherit a stale session state. Only in_progress / review
 * tasks surface their live session state.
 */
export function jarvisTaskStatus(columnId: BoardColumnId, sessionState?: RuntimeTaskSessionState): string {
	if (columnId === "trash") {
		return "done";
	}
	if (columnId === "backlog") {
		return "not_started";
	}
	if (sessionState && sessionState !== "idle") {
		return sessionState;
	}
	return columnId === "review" ? "awaiting_review" : "in_progress";
}
