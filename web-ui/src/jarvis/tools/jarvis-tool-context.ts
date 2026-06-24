// The execution context the Jarvis tool handlers run against. It is a thin,
// testable seam over EXISTING Kanban surfaces — the realtime/tool layer never
// reaches for new privileged endpoints. App.tsx (the widget wiring task) builds
// this from the live in-browser board state, the runtime tRPC client, and its
// own board-action handlers, so Jarvis and the manual UI share optimistic state,
// persistence, and concurrency handling.
import type { RuntimeTaskSessionHealthStatus, RuntimeTaskSessionState } from "@/runtime/types";
import type { BoardColumnId, BoardThreadRole } from "@/types/board";
import type { JarvisBoardSnapshot } from "../context/build-board-context";

/** Selects which agent thread an `ask_thread_agent` call targets. */
export type JarvisThreadSelector = { threadId: string } | { role: "review_merge" } | { sprintName: string };

/** A board agent thread (sprint lane or the global review/merge lane). */
export interface JarvisThreadSummary {
	threadId: string;
	name: string;
	role: BoardThreadRole;
}

/** A compact view of one task's recent agent activity (for `get_task_activity`). */
export interface JarvisTaskActivity {
	taskId: string;
	state: RuntimeTaskSessionState;
	health: RuntimeTaskSessionHealthStatus | null;
	messages: { role: string; text: string; at: number | null }[];
}

/**
 * Read surfaces. `getBoardSnapshot` returns the live in-browser board+sessions
 * (no round-trip — it is React state), keeping board reads cheap.
 * `getTaskActivity` does hit the runtime tRPC client (`getRuntimeTrpcClient`).
 */
export interface JarvisToolReads {
	getBoardSnapshot: () => JarvisBoardSnapshot;
	getTaskActivity: (taskId: string) => Promise<JarvisTaskActivity>;
}

/** The created task's identity, used to confirm the action by voice. */
export interface JarvisCreatedTask {
	taskId: string;
	title: string;
}

/**
 * The Kanban sidebar (home) agent's answer to an `ask_kanban_agent` call.
 * `reply` is the agent's text reply (null if it never answered); `timedOut` is
 * true when the wait elapsed before a reply settled, so Jarvis can say so.
 */
export interface JarvisHomeAgentReply {
	reply: string | null;
	timedOut: boolean;
}

/**
 * Mutation surfaces, each backed by an existing App.tsx board-action handler.
 * Column-relative arguments the model can't know (the task's current column, a
 * dependency id) are resolved by the handlers from the board snapshot before
 * these are called, so App.tsx can wire them to its handlers directly.
 */
export interface JarvisBoardActions {
	createTask: (input: { title?: string; prompt: string; startInPlanMode?: boolean }) => Promise<JarvisCreatedTask>;
	startTask: (taskId: string) => Promise<void>;
	moveTask: (taskId: string, toColumnId: BoardColumnId) => Promise<void>;
	/** Destructive: archive a finished task (wired to the move-to-trash handler). */
	markTaskDone: (taskId: string, fromColumnId: BoardColumnId) => Promise<void>;
	/** Destructive: stop a running agent on a task (wired to runtime stopTaskSession). */
	stopTask: (taskId: string) => Promise<void>;
	/** Destructive: permanently delete a task and tear down its workspace/session. */
	deleteTask: (taskId: string) => Promise<void>;
	linkTasks: (blockerTaskId: string, blockedTaskId: string) => Promise<void>;
	unlinkTasks: (dependencyId: string) => Promise<void>;
	sendAgentMessage: (taskId: string, message: string) => Promise<void>;
	/**
	 * Send a message/question to the Kanban sidebar (home) agent and wait for its
	 * reply. Reuses the same chat seam as `sendAgentMessage`, but targets the
	 * synthetic home-agent session instead of a board task. Routes to the primary
	 * (default) sprint thread.
	 */
	askKanbanAgent: (message: string) => Promise<JarvisHomeAgentReply>;
	/** List the board's agent threads (sprint lanes + the review/merge lane). */
	listThreads: () => JarvisThreadSummary[];
	/** Ask a specific thread's sidebar agent (sprint lane or review/merge) and wait. */
	askThreadAgent: (selector: JarvisThreadSelector, message: string) => Promise<JarvisHomeAgentReply>;
	/**
	 * Safe routing: hand a task in review to the global review/merge agent, which
	 * then makes its own merge-clean-or-escalate judgment. Does not itself merge.
	 */
	reviewMergeTask: (taskId: string) => Promise<void>;
	/**
	 * Destructive: tell the review/merge agent to integrate a task the user has
	 * approved despite flagged points, and clear that escalation.
	 */
	approveMerge: (taskId: string) => Promise<void>;
}

export interface JarvisToolContext {
	workspaceId: string | null;
	/**
	 * Mirrors `jarvisAllowDestructiveActions` — a default-ON kill switch. When off,
	 * the dispatcher hard-refuses every destructive tool; when on, destructive
	 * tools still require a spoken confirmation immediately before dispatch.
	 */
	allowDestructiveActions: boolean;
	reads: JarvisToolReads;
	actions: JarvisBoardActions;
}
