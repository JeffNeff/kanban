// Adapts the App's existing board-mutation primitives into the `JarvisBoardActions`
// shape the Jarvis tool handlers run against. This keeps Jarvis and the manual UI
// on the same optimistic board state + persistence path (the workspace-persistence
// hook watches `board`, and the start/trash/dependency handlers carry their own
// session orchestration) instead of introducing a parallel mutation route.

import { deriveTaskTitleFromPrompt } from "@runtime-task-title";
import { useCallback, useMemo, useRef } from "react";
import type { ClineChatActionResult } from "@/hooks/use-cline-chat-runtime-actions";
import type {
	JarvisBoardActions,
	JarvisCreatedTask,
	JarvisHomeAgentReply,
	JarvisThreadSelector,
	JarvisThreadSummary,
} from "@/jarvis/tools/jarvis-tool-context";
import { addTaskToColumnWithResult, moveTaskToColumn } from "@/state/board-state";
import type { BoardColumnId, BoardData } from "@/types/board";

export interface UseJarvisBoardActionsOptions {
	board: BoardData;
	setBoard: (updater: (current: BoardData) => BoardData) => void;
	/** Base branch new Jarvis-created tasks fork from (null until git is known). */
	defaultTaskBranchRef: string | null;
	/** Start a backlog task's agent session (App's board start handler). */
	onStartTask: (taskId: string) => void;
	/** Archive a finished (review) task (App's move-to-trash handler). */
	onMarkTaskDone: (taskId: string) => void;
	/** Stop a task's running agent session (App's runtime stopTaskSession). */
	onStopTask: (taskId: string) => Promise<void>;
	/** Permanently delete a task and tear down its workspace (App's delete handler). */
	onDeleteTask: (taskId: string) => void;
	/** Add a blocker→blocked dependency edge (App's create-dependency handler). */
	onLinkTasks: (blockerTaskId: string, blockedTaskId: string) => void;
	/** Remove a dependency edge by id (App's delete-dependency handler). */
	onUnlinkTasks: (dependencyId: string) => void;
	/** Send a chat message to a running task's agent (App's chat handler). */
	onSendAgentMessage: (taskId: string, message: string) => Promise<ClineChatActionResult>;
	/** Ask a board agent thread and await its reply (home-agent channel ask). */
	onAskThreadAgent: (message: string, selector?: JarvisThreadSelector) => Promise<JarvisHomeAgentReply>;
	/** Route a review task to the global review/merge agent (App's git-action dispatch). */
	onReviewMergeTask: (taskId: string) => Promise<boolean>;
	/** Clear a resolved review/merge escalation (review-escalation store). */
	onClearReviewEscalation: (taskId: string) => void;
}

export function useJarvisBoardActions(options: UseJarvisBoardActionsOptions): JarvisBoardActions {
	const {
		setBoard,
		defaultTaskBranchRef,
		onStartTask,
		onMarkTaskDone,
		onStopTask,
		onDeleteTask,
		onLinkTasks,
		onUnlinkTasks,
		onSendAgentMessage,
		onAskThreadAgent,
		onReviewMergeTask,
		onClearReviewEscalation,
	} = options;

	// Read the freshest board synchronously inside async actions.
	const boardRef = useRef(options.board);
	boardRef.current = options.board;

	const createTask = useCallback(
		async (input: { title?: string; prompt: string; startInPlanMode?: boolean }): Promise<JarvisCreatedTask> => {
			const baseRef = defaultTaskBranchRef;
			if (!baseRef) {
				throw new Error("No base branch is available yet to create a task.");
			}
			const title = input.title?.trim() || deriveTaskTitleFromPrompt(input.prompt);
			const result = addTaskToColumnWithResult(boardRef.current, "backlog", {
				title,
				prompt: input.prompt,
				startInPlanMode: input.startInPlanMode ?? false,
				baseRef,
			});
			setBoard(() => result.board);
			return { taskId: result.task.id, title: result.task.title || title };
		},
		[defaultTaskBranchRef, setBoard],
	);

	const startTask = useCallback(
		async (taskId: string): Promise<void> => {
			onStartTask(taskId);
		},
		[onStartTask],
	);

	const moveTask = useCallback(
		async (taskId: string, toColumnId: BoardColumnId): Promise<void> => {
			const moved = moveTaskToColumn(boardRef.current, taskId, toColumnId, { insertAtTop: true });
			if (!moved.moved) {
				throw new Error(`Could not move task ${taskId} to ${toColumnId}.`);
			}
			setBoard(() => moved.board);
		},
		[setBoard],
	);

	const markTaskDone = useCallback(
		async (taskId: string): Promise<void> => {
			onMarkTaskDone(taskId);
		},
		[onMarkTaskDone],
	);

	const stopTask = useCallback(
		async (taskId: string): Promise<void> => {
			await onStopTask(taskId);
		},
		[onStopTask],
	);

	const deleteTask = useCallback(
		async (taskId: string): Promise<void> => {
			onDeleteTask(taskId);
		},
		[onDeleteTask],
	);

	const linkTasks = useCallback(
		async (blockerTaskId: string, blockedTaskId: string): Promise<void> => {
			onLinkTasks(blockerTaskId, blockedTaskId);
		},
		[onLinkTasks],
	);

	const unlinkTasks = useCallback(
		async (dependencyId: string): Promise<void> => {
			onUnlinkTasks(dependencyId);
		},
		[onUnlinkTasks],
	);

	const sendAgentMessage = useCallback(
		async (taskId: string, message: string): Promise<void> => {
			const result = await onSendAgentMessage(taskId, message);
			if (!result.ok) {
				throw new Error(result.message ?? "Could not send the message to the agent.");
			}
		},
		[onSendAgentMessage],
	);

	const askKanbanAgent = useCallback(
		async (message: string): Promise<JarvisHomeAgentReply> => await onAskThreadAgent(message),
		[onAskThreadAgent],
	);

	const listThreads = useCallback(
		(): JarvisThreadSummary[] =>
			boardRef.current.threads.map((thread) => ({
				threadId: thread.id,
				name: thread.name,
				role: thread.role,
			})),
		[],
	);

	const askThreadAgent = useCallback(
		async (selector: JarvisThreadSelector, message: string): Promise<JarvisHomeAgentReply> =>
			await onAskThreadAgent(message, selector),
		[onAskThreadAgent],
	);

	const reviewMergeTask = useCallback(
		async (taskId: string): Promise<void> => {
			const routed = await onReviewMergeTask(taskId);
			if (!routed) {
				throw new Error(`Could not route task ${taskId} to the review/merge agent.`);
			}
		},
		[onReviewMergeTask],
	);

	const approveMerge = useCallback(
		async (taskId: string): Promise<void> => {
			await onAskThreadAgent(
				`The user approved merging task ${taskId} despite the flagged points. Integrate it onto its base branch now using the documented git-safety steps.`,
				{ role: "review_merge" },
			);
			onClearReviewEscalation(taskId);
		},
		[onAskThreadAgent, onClearReviewEscalation],
	);

	return useMemo(
		() => ({
			createTask,
			startTask,
			moveTask,
			markTaskDone,
			stopTask,
			deleteTask,
			linkTasks,
			unlinkTasks,
			sendAgentMessage,
			askKanbanAgent,
			listThreads,
			askThreadAgent,
			reviewMergeTask,
			approveMerge,
		}),
		[
			createTask,
			startTask,
			moveTask,
			markTaskDone,
			stopTask,
			deleteTask,
			linkTasks,
			unlinkTasks,
			sendAgentMessage,
			askKanbanAgent,
			listThreads,
			askThreadAgent,
			reviewMergeTask,
			approveMerge,
		],
	);
}
