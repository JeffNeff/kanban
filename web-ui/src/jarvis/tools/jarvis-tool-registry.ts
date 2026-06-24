// The Jarvis voice tool registry: declarations advertised to the realtime model
// plus the handler that runs each against the existing Kanban surfaces in the
// tool context. Tool names and safe/destructive classification come from the
// shared `jarvis-tool-policy` (single source of truth across backend + browser).
//
// Reads are served from the live in-browser board snapshot (cheap) except
// `get_task_activity`, which goes through the runtime tRPC client via the
// context. Mutations call the App.tsx board-action handlers, so Jarvis shares the
// manual UI's optimistic state, persistence, and concurrency handling. No new
// privileged endpoints are introduced here.
import { classifyJarvisTool, type JarvisToolClassification, type JarvisToolName } from "@runtime-jarvis-tool-policy";
import type { RuntimeTaskSessionState } from "@/runtime/types";
import type { BoardColumnId } from "@/types/board";
import { buildBoardContext, type JarvisBoardSnapshot } from "../context/build-board-context";
import {
	JARVIS_ACTIVE_COLUMNS,
	JARVIS_COLUMN_NAMES,
	jarvisColumnIdFromLabel,
	jarvisColumnLabel,
	jarvisTaskStatus,
} from "../jarvis-column-labels";
import type {
	JarvisRealtimeFunctionDeclaration,
	JarvisRealtimeJsonSchema,
} from "../realtime/jarvis-realtime-transport";
import type { JarvisToolContext } from "./jarvis-tool-context";

/** Thrown by handlers for invalid model arguments; surfaced back to the model. */
export class JarvisToolArgumentError extends Error {}

export interface JarvisToolDefinition {
	name: JarvisToolName;
	description: string;
	classification: JarvisToolClassification;
	parameters: JarvisRealtimeJsonSchema;
	handler: (args: Record<string, unknown>, context: JarvisToolContext) => Promise<Record<string, unknown>>;
}

// ── Argument helpers ────────────────────────────────────────────────────────

function requireString(args: Record<string, unknown>, key: string): string {
	const value = args[key];
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new JarvisToolArgumentError(`Missing required string argument "${key}".`);
	}
	return value.trim();
}

function optionalString(args: Record<string, unknown>, key: string): string | undefined {
	const value = args[key];
	return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function optionalBoolean(args: Record<string, unknown>, key: string): boolean | undefined {
	const value = args[key];
	return typeof value === "boolean" ? value : undefined;
}

function findTaskColumn(snapshot: JarvisBoardSnapshot, taskId: string): BoardColumnId | null {
	for (const column of snapshot.board.columns) {
		if (column.cards.some((card) => card.id === taskId)) {
			return column.id;
		}
	}
	return null;
}

function requireExistingTask(snapshot: JarvisBoardSnapshot, taskId: string): BoardColumnId {
	const column = findTaskColumn(snapshot, taskId);
	if (!column) {
		throw new JarvisToolArgumentError(`No task with id "${taskId}" exists on the board.`);
	}
	return column;
}

/** Validate that a task exists AND is in the review column (the review/merge agent only acts there). */
function requireReviewTask(snapshot: JarvisBoardSnapshot, taskId: string): void {
	const column = requireExistingTask(snapshot, taskId);
	if (column !== "review") {
		throw new JarvisToolArgumentError(
			`Task "${taskId}" is in ${jarvisColumnLabel(column)}, not Review; only review tasks can be handed to the review/merge agent.`,
		);
	}
}

// Session states where a live agent is actually working and can be stopped.
const STOPPABLE_SESSION_STATES: ReadonlySet<RuntimeTaskSessionState> = new Set<RuntimeTaskSessionState>([
	"running",
	"queued",
]);

/** Validate that a task exists AND has a live agent to stop; returns its state. */
function requireRunningSession(snapshot: JarvisBoardSnapshot, taskId: string): RuntimeTaskSessionState {
	requireExistingTask(snapshot, taskId);
	const state = snapshot.sessions[taskId]?.state;
	if (!state || !STOPPABLE_SESSION_STATES.has(state)) {
		throw new JarvisToolArgumentError(
			`Task "${taskId}" has no running agent to stop (current state: ${state ?? "not started"}).`,
		);
	}
	return state;
}

function taskTitle(snapshot: JarvisBoardSnapshot, taskId: string): string {
	for (const column of snapshot.board.columns) {
		const card = column.cards.find((candidate) => candidate.id === taskId);
		if (card) {
			return card.title || card.prompt;
		}
	}
	return taskId;
}

// ── Reusable parameter schemas ──────────────────────────────────────────────

const NO_PARAMETERS: JarvisRealtimeJsonSchema = { type: "object", properties: {} };

const MOVABLE_COLUMNS: BoardColumnId[] = ["backlog", "in_progress", "review"];

// ── Tool definitions ────────────────────────────────────────────────────────

function defineTool(
	name: JarvisToolName,
	description: string,
	parameters: JarvisRealtimeJsonSchema,
	handler: JarvisToolDefinition["handler"],
): JarvisToolDefinition {
	return {
		name,
		description,
		classification: classifyJarvisTool(name),
		parameters,
		handler,
	};
}

export const JARVIS_TOOL_DEFINITIONS: JarvisToolDefinition[] = [
	defineTool(
		"get_board_state",
		"Get a compact snapshot of every column, its tasks, their session state and health, and dependency edges. Use this to answer 'what's on my board' style questions.",
		NO_PARAMETERS,
		async (_args, context) => {
			return { ok: true, board: buildBoardContext(context.reads.getBoardSnapshot()) };
		},
	),
	defineTool(
		"list_tasks",
		'List tasks, optionally filtered to one column ("done" is the finished/archived column). Returns task id, title, column, status, and health.',
		{
			type: "object",
			properties: {
				column: {
					type: "string",
					description: "Optional column to filter to.",
					enum: [...JARVIS_COLUMN_NAMES],
				},
			},
		},
		async (args, context) => {
			const snapshot = context.reads.getBoardSnapshot();
			const columnFilter = optionalString(args, "column");
			const filterId = columnFilter ? jarvisColumnIdFromLabel(columnFilter) : null;
			const tasks = snapshot.board.columns
				.filter((column) => !columnFilter || column.id === filterId)
				.flatMap((column) =>
					column.cards.map((card) => {
						const session = snapshot.sessions[card.id];
						const active = JARVIS_ACTIVE_COLUMNS.has(column.id);
						return {
							id: card.id,
							title: card.title || card.prompt,
							column: jarvisColumnLabel(column.id),
							status: jarvisTaskStatus(column.id, session?.state),
							health: active ? (session?.health?.status ?? null) : null,
						};
					}),
				);
			return { ok: true, count: tasks.length, tasks };
		},
	),
	defineTool(
		"get_work_status",
		"Summarize active work: which tasks are running, awaiting review, failed, or unhealthy. Use this for 'what's happening' status questions.",
		NO_PARAMETERS,
		async (_args, context) => {
			const snapshot = context.reads.getBoardSnapshot();
			// Only tasks in active columns (in_progress / review) are live work. A
			// session lingering on a done/backlog task is stale and must not be counted
			// — that produced "N tasks awaiting review" for already-finished tasks.
			const activeTaskIds = new Set(
				snapshot.board.columns
					.filter((column) => JARVIS_ACTIVE_COLUMNS.has(column.id))
					.flatMap((column) => column.cards.map((card) => card.id)),
			);
			const active = Object.values(snapshot.sessions)
				.filter((session) => activeTaskIds.has(session.taskId) && session.state !== "idle")
				.map((session) => ({
					taskId: session.taskId,
					title: taskTitle(snapshot, session.taskId),
					state: session.state,
					health: session.health?.status ?? null,
				}));
			const counts = active.reduce<Record<string, number>>((accumulator, session) => {
				accumulator[session.state] = (accumulator[session.state] ?? 0) + 1;
				return accumulator;
			}, {});
			const unhealthy = active.filter((session) => session.health && session.health !== "healthy");
			return { ok: true, counts, active, unhealthy };
		},
	),
	defineTool(
		"get_task_activity",
		"Get recent agent activity and chat messages for one task, to answer detailed questions about what an agent is doing.",
		{
			type: "object",
			properties: {
				taskId: { type: "string", description: "The task to inspect." },
			},
			required: ["taskId"],
		},
		async (args, context) => {
			const taskId = requireString(args, "taskId");
			const activity = await context.reads.getTaskActivity(taskId);
			return { ok: true, activity };
		},
	),
	defineTool(
		"create_task",
		"Create a new backlog task from a natural-language description. Does not start it.",
		{
			type: "object",
			properties: {
				prompt: { type: "string", description: "What the task's agent should do." },
				title: { type: "string", description: "Optional short title; derived from the prompt if omitted." },
				startInPlanMode: { type: "boolean", description: "Start the agent in plan mode when later started." },
			},
			required: ["prompt"],
		},
		async (args, context) => {
			const created = await context.actions.createTask({
				prompt: requireString(args, "prompt"),
				title: optionalString(args, "title"),
				startInPlanMode: optionalBoolean(args, "startInPlanMode"),
			});
			return { ok: true, taskId: created.taskId, title: created.title };
		},
	),
	defineTool(
		"start_task",
		"Start a task's agent session, moving it into In Progress.",
		{
			type: "object",
			properties: {
				taskId: { type: "string", description: "The task to start." },
			},
			required: ["taskId"],
		},
		async (args, context) => {
			const taskId = requireString(args, "taskId");
			requireExistingTask(context.reads.getBoardSnapshot(), taskId);
			await context.actions.startTask(taskId);
			return { ok: true, taskId };
		},
	),
	defineTool(
		"move_task",
		"Move a task to Backlog, In Progress, or Review. To archive a finished task use mark_task_done instead.",
		{
			type: "object",
			properties: {
				taskId: { type: "string", description: "The task to move." },
				column: { type: "string", description: "Destination column.", enum: MOVABLE_COLUMNS },
			},
			required: ["taskId", "column"],
		},
		async (args, context) => {
			const taskId = requireString(args, "taskId");
			const column = requireString(args, "column");
			if (!MOVABLE_COLUMNS.includes(column as BoardColumnId)) {
				throw new JarvisToolArgumentError(`"${column}" is not a valid destination for move_task.`);
			}
			requireExistingTask(context.reads.getBoardSnapshot(), taskId);
			await context.actions.moveTask(taskId, column as BoardColumnId);
			return { ok: true, taskId, column };
		},
	),
	defineTool(
		"mark_task_done",
		"Archive a finished task (moves it out of the active board). Destructive — gated behind explicit confirmation.",
		{
			type: "object",
			properties: {
				taskId: { type: "string", description: "The task to mark done." },
			},
			required: ["taskId"],
		},
		async (args, context) => {
			const taskId = requireString(args, "taskId");
			const snapshot = context.reads.getBoardSnapshot();
			const fromColumn = requireExistingTask(snapshot, taskId);
			await context.actions.markTaskDone(taskId, fromColumn);
			return { ok: true, taskId, title: taskTitle(snapshot, taskId) };
		},
	),
	defineTool(
		"stop_task",
		"Stop (cancel) the running agent on an in-progress task. Destructive — it interrupts live work, so it is gated behind explicit confirmation.",
		{
			type: "object",
			properties: {
				taskId: { type: "string", description: "The task whose running agent should be stopped." },
			},
			required: ["taskId"],
		},
		async (args, context) => {
			const taskId = requireString(args, "taskId");
			const snapshot = context.reads.getBoardSnapshot();
			const state = requireRunningSession(snapshot, taskId);
			await context.actions.stopTask(taskId);
			return { ok: true, taskId, title: taskTitle(snapshot, taskId), stoppedFromState: state };
		},
	),
	defineTool(
		"delete_task",
		"Permanently delete a task and tear down its workspace; this cannot be undone. Destructive — gated behind explicit confirmation. To merely archive a finished task use mark_task_done instead.",
		{
			type: "object",
			properties: {
				taskId: { type: "string", description: "The task to permanently delete." },
			},
			required: ["taskId"],
		},
		async (args, context) => {
			const taskId = requireString(args, "taskId");
			const snapshot = context.reads.getBoardSnapshot();
			requireExistingTask(snapshot, taskId);
			const title = taskTitle(snapshot, taskId);
			await context.actions.deleteTask(taskId);
			return { ok: true, taskId, title };
		},
	),
	defineTool(
		"link_tasks",
		"Add a dependency so the blocked task waits for the blocker task to finish first.",
		{
			type: "object",
			properties: {
				blockerTaskId: { type: "string", description: "The task that must finish first." },
				blockedTaskId: { type: "string", description: "The task that should wait." },
			},
			required: ["blockerTaskId", "blockedTaskId"],
		},
		async (args, context) => {
			const blockerTaskId = requireString(args, "blockerTaskId");
			const blockedTaskId = requireString(args, "blockedTaskId");
			const snapshot = context.reads.getBoardSnapshot();
			requireExistingTask(snapshot, blockerTaskId);
			requireExistingTask(snapshot, blockedTaskId);
			await context.actions.linkTasks(blockerTaskId, blockedTaskId);
			return { ok: true, blockerTaskId, blockedTaskId };
		},
	),
	defineTool(
		"unlink_tasks",
		"Remove an existing dependency between two tasks.",
		{
			type: "object",
			properties: {
				blockerTaskId: { type: "string", description: "The blocker task in the dependency." },
				blockedTaskId: { type: "string", description: "The blocked task in the dependency." },
			},
			required: ["blockerTaskId", "blockedTaskId"],
		},
		async (args, context) => {
			const blockerTaskId = requireString(args, "blockerTaskId");
			const blockedTaskId = requireString(args, "blockedTaskId");
			const snapshot = context.reads.getBoardSnapshot();
			const dependency = snapshot.board.dependencies.find(
				(candidate) => candidate.fromTaskId === blockerTaskId && candidate.toTaskId === blockedTaskId,
			);
			if (!dependency) {
				throw new JarvisToolArgumentError("No matching dependency exists between those tasks.");
			}
			await context.actions.unlinkTasks(dependency.id);
			return { ok: true, dependencyId: dependency.id };
		},
	),
	defineTool(
		"send_agent_message",
		"Send a chat message / instruction to a running task's agent.",
		{
			type: "object",
			properties: {
				taskId: { type: "string", description: "The task whose agent should receive the message." },
				message: { type: "string", description: "The message to send." },
			},
			required: ["taskId", "message"],
		},
		async (args, context) => {
			const taskId = requireString(args, "taskId");
			const message = requireString(args, "message");
			requireExistingTask(context.reads.getBoardSnapshot(), taskId);
			await context.actions.sendAgentMessage(taskId, message);
			return { ok: true, taskId };
		},
	),
	defineTool(
		"ask_kanban_agent",
		"Ask the Kanban sidebar agent (a text-based coding agent that manages this board) a question or give it an instruction, and get its reply back so you can relay it to the user. Use this for board management beyond your own tools, or for anything you can't answer yourself.",
		{
			type: "object",
			properties: {
				message: {
					type: "string",
					description: "The question or instruction to send to the Kanban sidebar agent.",
				},
			},
			required: ["message"],
		},
		async (args, context) => {
			const message = requireString(args, "message");
			const { reply, timedOut } = await context.actions.askKanbanAgent(message);
			if (timedOut) {
				return {
					ok: true,
					timedOut: true,
					reply,
					note: "The Kanban agent didn't reply in time. Tell the user it's still working and they can check the sidebar.",
				};
			}
			return { ok: true, reply };
		},
	),
	defineTool(
		"list_threads",
		"List the board's agent threads: each sprint lane and the global review/merge lane.",
		NO_PARAMETERS,
		async (_args, context) => {
			return { ok: true, threads: context.actions.listThreads() };
		},
	),
	defineTool(
		"ask_thread_agent",
		"Ask a specific board agent thread (a sprint lane by name/id, or the global review/merge agent) a question or instruction, and get its reply. Use list_threads first if unsure of the lane.",
		{
			type: "object",
			properties: {
				thread: {
					type: "string",
					description:
						'Which thread to ask: a sprint lane name, a thread id, or "review_merge" for the global review/merge agent.',
				},
				message: { type: "string", description: "The question or instruction to send." },
			},
			required: ["thread", "message"],
		},
		async (args, context) => {
			const thread = requireString(args, "thread");
			const message = requireString(args, "message");
			const selector =
				thread === "review_merge"
					? ({ role: "review_merge" } as const)
					: context.actions.listThreads().some((candidate) => candidate.threadId === thread)
						? ({ threadId: thread } as const)
						: ({ sprintName: thread } as const);
			const { reply, timedOut } = await context.actions.askThreadAgent(selector, message);
			if (timedOut) {
				return {
					ok: true,
					timedOut: true,
					reply,
					note: "The thread agent didn't reply in time. Tell the user it's still working.",
				};
			}
			return { ok: true, reply };
		},
	),
	defineTool(
		"review_merge_task",
		"Hand a task that's in Review to the global review/merge agent so it reviews the changes and either auto-merges them if clean or flags concerns. Safe — you are only requesting a review; the merge-or-escalate decision is the review/merge agent's. Use when the user asks to review, merge, or 'ship' a finished review task.",
		{
			type: "object",
			properties: {
				taskId: { type: "string", description: "The task in Review to route to the review/merge agent." },
			},
			required: ["taskId"],
		},
		async (args, context) => {
			const taskId = requireString(args, "taskId");
			const snapshot = context.reads.getBoardSnapshot();
			requireReviewTask(snapshot, taskId);
			await context.actions.reviewMergeTask(taskId);
			return { ok: true, taskId, title: taskTitle(snapshot, taskId) };
		},
	),
	defineTool(
		"approve_merge",
		"Approve a review/merge escalation: tell the review/merge agent to integrate the flagged task anyway. Destructive — only call after the user has clearly approved by voice.",
		{
			type: "object",
			properties: {
				taskId: { type: "string", description: "The flagged task the user approved to merge." },
			},
			required: ["taskId"],
		},
		async (args, context) => {
			const taskId = requireString(args, "taskId");
			await context.actions.approveMerge(taskId);
			return { ok: true, taskId };
		},
	),
];

const DEFINITION_BY_NAME = new Map<string, JarvisToolDefinition>(
	JARVIS_TOOL_DEFINITIONS.map((definition) => [definition.name, definition]),
);

export function getJarvisToolDefinition(name: string): JarvisToolDefinition | undefined {
	return DEFINITION_BY_NAME.get(name);
}

/** Function declarations for the realtime setup message. */
export function toRealtimeFunctionDeclarations(): JarvisRealtimeFunctionDeclaration[] {
	return JARVIS_TOOL_DEFINITIONS.map((definition) => ({
		name: definition.name,
		description: definition.description,
		parameters: definition.parameters,
	}));
}
