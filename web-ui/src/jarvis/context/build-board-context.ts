// Builds a compact board digest for the Jarvis realtime model. The same digest
// is injected once at connect and again on debounced board deltas (see
// `use-jarvis-board-sync.ts`), and is reused to answer the `get_board_state`
// tool — so `get_board_state` round-trips to the backend stay rare.
//
// The digest is intentionally small: per column the task id (needed for tool
// calls), a short title, the live session state, and an unhealthy health status;
// plus dependency edges. Long columns are capped so the context item never
// balloons the realtime model's token budget.
import type { RuntimeTaskSessionHealthStatus, RuntimeTaskSessionSummary } from "@/runtime/types";
import type { BoardData } from "@/types/board";
import { JARVIS_ACTIVE_COLUMNS, jarvisColumnLabel, jarvisTaskStatus } from "../jarvis-column-labels";

export interface JarvisBoardSnapshot {
	board: BoardData;
	sessions: Record<string, RuntimeTaskSessionSummary>;
}

export interface JarvisBoardContextTask {
	id: string;
	title: string;
	/** Plain status derived from the COLUMN first (done / not_started / running /
	 *  awaiting_review / failed / …). Finished and not-started tasks never inherit a
	 *  stale session state. */
	status: string;
	/** Health status, only for active tasks and only when not "healthy". */
	health?: RuntimeTaskSessionHealthStatus;
}

export interface JarvisBoardContextColumn {
	/** Human column name (e.g. "done" — never the raw "trash" id). */
	column: string;
	/** TOTAL tasks in the column — use this for "how many" answers; `tasks` is
	 *  capped to the first few so its length can undercount a large column. */
	total: number;
	tasks: JarvisBoardContextTask[];
	/** Number of tasks omitted from `tasks` by the per-column cap, if any. */
	omitted?: number;
}

export interface JarvisBoardContext {
	columns: JarvisBoardContextColumn[];
	dependencies: { blocker: string; blocked: string }[];
}

const DEFAULT_MAX_TASKS_PER_COLUMN = 12;
const DEFAULT_MAX_TITLE_LENGTH = 60;

function shortenTitle(title: string, maxLength: number): string {
	const trimmed = title.trim();
	if (trimmed.length <= maxLength) {
		return trimmed;
	}
	return `${trimmed.slice(0, maxLength - 1).trimEnd()}…`;
}

export interface BuildBoardContextOptions {
	maxTasksPerColumn?: number;
	maxTitleLength?: number;
}

export function buildBoardContext(
	snapshot: JarvisBoardSnapshot,
	options: BuildBoardContextOptions = {},
): JarvisBoardContext {
	const maxTasksPerColumn = options.maxTasksPerColumn ?? DEFAULT_MAX_TASKS_PER_COLUMN;
	const maxTitleLength = options.maxTitleLength ?? DEFAULT_MAX_TITLE_LENGTH;

	const columns: JarvisBoardContextColumn[] = snapshot.board.columns.map((column) => {
		const active = JARVIS_ACTIVE_COLUMNS.has(column.id);
		const visibleCards = column.cards.slice(0, maxTasksPerColumn);
		const tasks: JarvisBoardContextTask[] = visibleCards.map((card) => {
			const session = snapshot.sessions[card.id];
			const task: JarvisBoardContextTask = {
				id: card.id,
				title: shortenTitle(card.title || card.prompt, maxTitleLength),
				status: jarvisTaskStatus(column.id, session?.state),
			};
			// Health is live-work signal only; never surface it for done/backlog tasks.
			if (active && session?.health && session.health.status !== "healthy") {
				task.health = session.health.status;
			}
			return task;
		});
		const omitted = column.cards.length - visibleCards.length;
		return {
			column: jarvisColumnLabel(column.id),
			total: column.cards.length,
			tasks,
			...(omitted > 0 ? { omitted } : {}),
		};
	});

	const dependencies = snapshot.board.dependencies.map((dependency) => ({
		blocker: dependency.fromTaskId,
		blocked: dependency.toTaskId,
	}));

	return { columns, dependencies };
}

/** Serialize the board context as a compact, model-friendly context item. */
export function formatBoardContextForModel(context: JarvisBoardContext): string {
	return `CURRENT_BOARD_STATE (JSON):\n${JSON.stringify(context)}`;
}

/** Convenience: build + format in one call for the connect/delta injection path. */
export function buildBoardContextItem(snapshot: JarvisBoardSnapshot, options?: BuildBoardContextOptions): string {
	return formatBoardContextForModel(buildBoardContext(snapshot, options));
}
