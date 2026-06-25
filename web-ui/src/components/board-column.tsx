import { Droppable } from "@hello-pangea/dnd";
import { Play, Plus, Trash2 } from "lucide-react";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import React, { useCallback, useMemo } from "react";

import { BoardCard } from "@/components/board-card";
import { LanePersonaBadge } from "@/components/lane-persona-badge";
import { LaneStatusIndicator } from "@/components/lane-status-indicator";
import { Button } from "@/components/ui/button";
import { ColumnIndicator } from "@/components/ui/column-indicator";
import type { RuntimeTaskSessionSummary } from "@/runtime/types";
import {
	type BoardLane,
	buildLaneDroppableId,
	buildThreadByIdLookup,
	GLOBAL_REVIEW_LANE_ID,
	groupColumnCardsByLane,
	resolveCardOriginThread,
} from "@/state/board-lanes";
import { isCardDropDisabled, type ProgrammaticCardMoveInFlight } from "@/state/drag-rules";
import type { LaneStatusMap } from "@/state/lane-health";
import type { BoardCard as BoardCardModel, BoardColumnId, BoardColumn as BoardColumnModel, BoardThread } from "@/types";

// Memoized so a session update for one task does not re-render every column;
// BoardCard memoization below it keeps unaffected cards untouched.
export const BoardColumn = React.memo(function BoardColumn({
	column,
	threads,
	taskSessions,
	laneStatuses,
	onCreateTask,
	onStartTask,
	onStartAllTasks,
	onClearTrash,
	editingTaskId,
	inlineTaskEditor,
	onEditTask,
	onSaveTitle,
	onCommitTask,
	onOpenPrTask,
	onReviewMergeNowTask,
	onCancelAutomaticTaskAction,
	onMoveToTrashTask,
	onRestoreFromTrashTask,
	commitTaskLoadingById,
	openPrTaskLoadingById,
	reviewMergeTaskLoadingById,
	reviewMergeEnabled,
	moveToTrashLoadingById,
	onCardClick,
	activeDragTaskId,
	activeDragSourceColumnId,
	programmaticCardMoveInFlight,
	onDependencyPointerDown,
	onDependencyPointerEnter,
	dependencySourceTaskId,
	dependencyTargetTaskId,
	isDependencyLinking,
	workspacePath,
	defaultClineModelId,
}: {
	column: BoardColumnModel;
	threads: BoardThread[];
	taskSessions: Record<string, RuntimeTaskSessionSummary>;
	laneStatuses?: LaneStatusMap;
	onCreateTask?: () => void;
	onStartTask?: (taskId: string) => void;
	onStartAllTasks?: () => void;
	onClearTrash?: () => void;
	editingTaskId?: string | null;
	inlineTaskEditor?: ReactNode;
	onEditTask?: (card: BoardCardModel) => void;
	onSaveTitle?: (taskId: string, title: string) => void;
	onCommitTask?: (taskId: string) => void;
	onOpenPrTask?: (taskId: string) => void;
	onReviewMergeNowTask?: (taskId: string) => void;
	onCancelAutomaticTaskAction?: (taskId: string) => void;
	onMoveToTrashTask?: (taskId: string) => void;
	onRestoreFromTrashTask?: (taskId: string) => void;
	commitTaskLoadingById?: Record<string, boolean>;
	openPrTaskLoadingById?: Record<string, boolean>;
	reviewMergeTaskLoadingById?: Record<string, boolean>;
	reviewMergeEnabled?: boolean;
	moveToTrashLoadingById?: Record<string, boolean>;
	onCardClick?: (card: BoardCardModel) => void;
	activeDragTaskId?: string | null;
	activeDragSourceColumnId?: BoardColumnId | null;
	programmaticCardMoveInFlight?: ProgrammaticCardMoveInFlight | null;
	onDependencyPointerDown?: (taskId: string, event: ReactMouseEvent<HTMLElement>) => void;
	onDependencyPointerEnter?: (taskId: string) => void;
	dependencySourceTaskId?: string | null;
	dependencyTargetTaskId?: string | null;
	isDependencyLinking?: boolean;
	workspacePath?: string | null;
	defaultClineModelId?: string | null;
}): React.ReactElement {
	const canCreate = column.id === "backlog" && onCreateTask;
	const canStartAllTasks = column.id === "backlog" && onStartAllTasks;
	const canClearTrash = column.id === "trash" && onClearTrash;
	const columnId = column.id;
	const handleCardActivate = useCallback(
		(card: BoardCardModel) => {
			if (columnId === "backlog") {
				onEditTask?.(card);
				return;
			}
			onCardClick?.(card);
		},
		[columnId, onCardClick, onEditTask],
	);
	const cardDropType = "CARD";
	const isDropDisabled = isCardDropDisabled(column.id, activeDragSourceColumnId ?? null, {
		activeDragTaskId,
		programmaticCardMoveInFlight,
	});
	const lanes = groupColumnCardsByLane(column, threads);
	// Lane headers only earn their keep once the board actually has multiple
	// sprint lanes; a single-lane board reads exactly like the classic column.
	const showLaneHeaders = column.id !== "review" && lanes.length > 1;
	const threadById = useMemo(() => buildThreadByIdLookup(threads), [threads]);
	// The global review column folds every lane's review cards into one swimlane, so
	// each card carries its origin persona for triage. Only worth surfacing once more
	// than one sprint lane exists — a single-lane board has no ambiguity to resolve.
	const sprintLaneCount = useMemo(() => threads.filter((thread) => thread.role === "sprint").length, [threads]);
	const showOrigin = column.id === "review" && sprintLaneCount > 1;

	const renderLaneCard = (card: BoardCardModel, laneRelativeIndex: number): ReactNode => {
		if (column.id === "backlog" && editingTaskId === card.id) {
			return (
				<div key={card.id} data-task-id={card.id} data-column-id={column.id} style={{ marginBottom: 6 }}>
					{inlineTaskEditor}
				</div>
			);
		}
		const originThread = showOrigin ? resolveCardOriginThread(card, threadById) : null;
		return (
			<BoardCard
				key={card.id}
				card={card}
				index={laneRelativeIndex}
				columnId={column.id}
				originThread={originThread}
				showOrigin={showOrigin}
				sessionSummary={taskSessions[card.id]}
				onStart={onStartTask}
				onMoveToTrash={onMoveToTrashTask}
				onRestoreFromTrash={onRestoreFromTrashTask}
				onCommit={onCommitTask}
				onOpenPr={onOpenPrTask}
				onReviewMergeNow={onReviewMergeNowTask}
				onCancelAutomaticAction={onCancelAutomaticTaskAction}
				isCommitLoading={commitTaskLoadingById?.[card.id] ?? false}
				isOpenPrLoading={openPrTaskLoadingById?.[card.id] ?? false}
				isReviewMergeLoading={reviewMergeTaskLoadingById?.[card.id] ?? false}
				reviewMergeEnabled={reviewMergeEnabled ?? false}
				isMoveToTrashLoading={moveToTrashLoadingById?.[card.id] ?? false}
				onDependencyPointerDown={onDependencyPointerDown}
				onDependencyPointerEnter={onDependencyPointerEnter}
				isDependencySource={dependencySourceTaskId === card.id}
				isDependencyTarget={dependencyTargetTaskId === card.id}
				isDependencyLinking={isDependencyLinking}
				workspacePath={workspacePath}
				defaultClineModelId={defaultClineModelId}
				onSaveTitle={onSaveTitle}
				onCardClick={handleCardActivate}
			/>
		);
	};

	const renderLane = (lane: BoardLane): ReactNode => {
		const laneDroppableId =
			column.id === "review"
				? buildLaneDroppableId(GLOBAL_REVIEW_LANE_ID, column.id)
				: buildLaneDroppableId(lane.threadId, column.id);
		// Lane-relative draggable index: each lane droppable indexes its own cards.
		let draggableIndex = 0;
		return (
			<div key={lane.threadId} className="kb-board-lane">
				{showLaneHeaders ? (
					<div className="kb-board-lane-header">
						<LanePersonaBadge
							thread={lane.thread}
							threadId={lane.threadId}
							variant="header"
							showTagline
							className="min-w-0 flex-1"
						/>
						<span className="text-text-tertiary">{lane.cards.length}</span>
						<LaneStatusIndicator status={laneStatuses?.[lane.threadId]} />
					</div>
				) : null}
				<Droppable droppableId={laneDroppableId} type={cardDropType} isDropDisabled={isDropDisabled}>
					{(cardProvided) => (
						<div
							ref={cardProvided.innerRef}
							{...cardProvided.droppableProps}
							className="kb-lane-cards"
							data-lane-droppable-id={laneDroppableId}
						>
							{lane.cards.map((card) => {
								const node = renderLaneCard(card, draggableIndex);
								if (!(column.id === "backlog" && editingTaskId === card.id)) {
									draggableIndex += 1;
								}
								return node;
							})}
							{cardProvided.placeholder}
						</div>
					)}
				</Droppable>
			</div>
		);
	};

	const createTaskButtonText = (
		<span className="inline-flex items-center gap-1.5">
			<span>Create task</span>
			<span aria-hidden className="text-text-secondary">
				(c)
			</span>
		</span>
	);

	return (
		<section
			data-column-id={column.id}
			className="flex flex-col min-w-0 min-h-0 bg-surface-1 rounded-lg overflow-hidden border border-border"
			style={{
				flex: "1 1 0",
			}}
		>
			<div className="flex flex-col min-h-0" style={{ flex: "1 1 0" }}>
				<div
					className="flex items-center justify-between"
					style={{
						height: 40,
						padding: "0 12px",
					}}
				>
					<div className="flex items-center gap-2">
						<ColumnIndicator columnId={column.id} />
						<span className="font-semibold text-sm">{column.title}</span>
						<span className="text-text-secondary text-xs">{column.cards.length}</span>
					</div>
					{canStartAllTasks ? (
						<Button
							icon={<Play size={14} />}
							variant="ghost"
							size="sm"
							onClick={onStartAllTasks}
							disabled={column.cards.length === 0}
							aria-label="Start all backlog tasks"
							title={column.cards.length > 0 ? "Start all backlog tasks" : "Backlog is empty"}
						/>
					) : null}
					{canClearTrash ? (
						<Button
							icon={<Trash2 size={14} />}
							variant="ghost"
							size="sm"
							className="text-status-red hover:text-status-red"
							onClick={onClearTrash}
							disabled={column.cards.length === 0}
							aria-label="Clear done"
							title={column.cards.length > 0 ? "Clear done items permanently" : "Done is empty"}
						/>
					) : null}
				</div>

				<div className="kb-column-cards">
					{canCreate ? (
						<Button
							icon={<Plus size={14} />}
							aria-label="Create task"
							fill
							onClick={onCreateTask}
							style={{ marginBottom: 6, flexShrink: 0 }}
						>
							{createTaskButtonText}
						</Button>
					) : null}
					{lanes.map(renderLane)}
				</div>
			</div>
		</section>
	);
});
