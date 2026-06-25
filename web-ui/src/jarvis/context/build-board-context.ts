// Builds a compact board digest for the Jarvis realtime model. The same digest
// is injected once at connect and again on debounced board deltas (see
// `use-jarvis-board-sync.ts`), and is reused to answer the `get_board_state`
// tool — so `get_board_state` round-trips to the backend stay rare.
//
// The digest is intentionally small: per column the task id (needed for tool
// calls), a short title, the live session state, and an unhealthy health status;
// plus dependency edges. Long columns are capped so the context item never
// balloons the realtime model's token budget.
import type {
	RuntimeReviewEscalation,
	RuntimeReviewSeverity,
	RuntimeReviewSuggestedAction,
	RuntimeTaskSessionHealthStatus,
	RuntimeTaskSessionSummary,
} from "@/runtime/types";
import { resolveCardThreadId } from "@/state/board-lanes";
import { type LaneRollupCard, rollupLaneHealth } from "@/state/lane-health";
import type { BoardData, BoardThreadRole } from "@/types/board";
import { JARVIS_ACTIVE_COLUMNS, jarvisColumnLabel, jarvisTaskStatus } from "../jarvis-column-labels";
import { formatHookActivity } from "./hook-activity";

export interface JarvisBoardSnapshot {
	board: BoardData;
	sessions: Record<string, RuntimeTaskSessionSummary>;
	// Outstanding review/merge escalations, keyed by the reviewed task id.
	escalations?: Record<string, RuntimeReviewEscalation>;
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
	/** One-line "what is this agent doing now", from the latest hook activity.
	 *  Active tasks only — gives Jarvis at-a-glance context without a per-task
	 *  `get_task_activity` round-trip. */
	activity?: string;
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

// Per-sprint-lane task counts, so Jarvis can speak about lanes ("sprint Alpha
// has two tasks in progress") and the global review/merge lane. Carries the lane's
// compact persona (specialty) so the model can reason about and address specialists,
// plus a health rollup so it can answer "is the QA lane healthy?".
export interface JarvisBoardContextLane {
	threadId: string;
	name: string;
	role: BoardThreadRole;
	backlog: number;
	inProgress: number;
	review: number;
	/** Compact persona identity, present only when the lane is bound to a persona. */
	persona?: { key: string; title: string; tagline: string };
	/** Per-lane health rollup (counts only). EMITTED ONLY when at least one count is
	 *  non-zero — a fully idle/healthy lane omits it, mirroring the active-only
	 *  per-task health/activity digest, so the token budget stays small. */
	health?: { running: number; stuck: number; apiError: number; rateLimited: number; escalated: number };
}

// One task awaiting review across every lane, with its originating lane and
// whether the review/merge agent has flagged it.
export interface JarvisReviewQueueItem {
	id: string;
	title: string;
	lane: string;
	escalated: boolean;
}

// Compact view of an outstanding review/merge escalation.
export interface JarvisEscalationSummary {
	taskId: string;
	severity: RuntimeReviewSeverity;
	summary: string;
	suggestedAction: RuntimeReviewSuggestedAction;
}

export interface JarvisBoardContext {
	columns: JarvisBoardContextColumn[];
	dependencies: { blocker: string; blocked: string }[];
	lanes: JarvisBoardContextLane[];
	reviewQueue: JarvisReviewQueueItem[];
	escalations: JarvisEscalationSummary[];
}

const DEFAULT_MAX_TASKS_PER_COLUMN = 12;
const DEFAULT_MAX_TITLE_LENGTH = 60;
// One-line activity blurb cap — long enough to convey what an agent is doing,
// short enough that the per-column digest never balloons the realtime budget.
const ACTIVITY_MAX_LENGTH = 140;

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
			// Live activity blurb, also active-only — what the agent is doing right now.
			if (active) {
				const activity = formatHookActivity(session?.latestHookActivity);
				if (activity) {
					task.activity = shortenTitle(activity, ACTIVITY_MAX_LENGTH);
				}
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

	const escalations = snapshot.escalations ?? {};
	const cardCountByThreadColumn = (threadId: string, columnId: string): number => {
		const column = snapshot.board.columns.find((candidate) => candidate.id === columnId);
		if (!column) {
			return 0;
		}
		return column.cards.filter((card) => resolveCardThreadId(card) === threadId).length;
	};

	// Flatten every card to its ORIGIN lane once, so the shared `rollupLaneHealth`
	// can attribute escalations (which sit in the global review column) back to the
	// sprint that produced them.
	const rollupCards: LaneRollupCard[] = [];
	for (const column of snapshot.board.columns) {
		for (const card of column.cards) {
			rollupCards.push({ taskId: card.id, threadId: resolveCardThreadId(card), columnId: column.id });
		}
	}

	const lanes: JarvisBoardContextLane[] = snapshot.board.threads
		.filter((thread) => thread.role === "sprint")
		.sort((left, right) => left.order - right.order)
		.map((thread) => {
			const lane: JarvisBoardContextLane = {
				threadId: thread.id,
				name: thread.name,
				role: thread.role,
				backlog: cardCountByThreadColumn(thread.id, "backlog"),
				inProgress: cardCountByThreadColumn(thread.id, "in_progress"),
				review: cardCountByThreadColumn(thread.id, "review"),
			};
			if (thread.persona) {
				lane.persona = { key: thread.persona.key, title: thread.persona.title, tagline: thread.persona.tagline };
			}
			const rollup = rollupLaneHealth(thread.id, snapshot.sessions, escalations, rollupCards);
			if (rollup.running + rollup.stuck + rollup.apiError + rollup.rateLimited + rollup.escalated > 0) {
				lane.health = {
					running: rollup.running,
					stuck: rollup.stuck,
					apiError: rollup.apiError,
					rateLimited: rollup.rateLimited,
					escalated: rollup.escalated,
				};
			}
			return lane;
		});

	const laneNameByThreadId = new Map(snapshot.board.threads.map((thread) => [thread.id, thread.name]));
	const reviewColumn = snapshot.board.columns.find((column) => column.id === "review");
	const reviewQueue: JarvisReviewQueueItem[] = (reviewColumn?.cards ?? []).map((card) => ({
		id: card.id,
		title: shortenTitle(card.title || card.prompt, maxTitleLength),
		lane: laneNameByThreadId.get(resolveCardThreadId(card)) ?? resolveCardThreadId(card),
		escalated: card.id in escalations,
	}));

	const escalationSummaries: JarvisEscalationSummary[] = Object.values(escalations).map((escalation) => ({
		taskId: escalation.taskId,
		severity: escalation.severity,
		summary: escalation.summary,
		suggestedAction: escalation.suggestedAction,
	}));

	return { columns, dependencies, lanes, reviewQueue, escalations: escalationSummaries };
}

/** Serialize the board context as a compact, model-friendly context item. */
export function formatBoardContextForModel(context: JarvisBoardContext): string {
	return `CURRENT_BOARD_STATE (JSON):\n${JSON.stringify(context)}`;
}

/** Convenience: build + format in one call for the connect/delta injection path. */
export function buildBoardContextItem(snapshot: JarvisBoardSnapshot, options?: BuildBoardContextOptions): string {
	return formatBoardContextForModel(buildBoardContext(snapshot, options));
}
