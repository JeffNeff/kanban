import { resolveLanePersonaOption } from "@runtime-lane-personas";
import { Plus } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { LanePersonaBadge } from "@/components/lane-persona-badge";
import { LaneStatusIndicator } from "@/components/lane-status-indicator";
import { ThreadTabNameEditor } from "@/components/thread-tab-name-editor";
import { cn } from "@/components/ui/cn";
import { Tooltip } from "@/components/ui/tooltip";
import type { LaneStatus, LaneStatusMap } from "@/state/lane-health";
import type { BoardThread } from "@/types/board";

interface SidebarThreadTabStripProps {
	threads: BoardThread[];
	activeThreadId: string;
	onSelectThread: (threadId: string) => void;
	onCreateThread: () => void;
	// Rename a lane. Renaming the pinned review/merge lane only changes its display
	// name — its role and id are untouched. Omit to disable the rename affordance.
	onRenameThread?: (threadId: string, name: string) => void;
	// When set, the matching tab drops straight into edit mode (used by the
	// name-on-create flow). `onAutoEditConsumed` fires once that request is applied
	// so the parent can clear it.
	autoEditThreadId?: string | null;
	onAutoEditConsumed?: () => void;
	isCreatingThread?: boolean;
	// Per-lane status rollup (busy / unhealthy / escalated / ready-for-review),
	// rendered as a compact indicator on each tab. Subsumes the old escalation pill.
	laneStatusByThreadId?: LaneStatusMap;
}

const TAB_BASE_CLASS = "group flex shrink-0 items-center gap-1.5 rounded-sm border px-2 py-1 text-xs font-medium";

function ThreadTab({
	thread,
	isActive,
	isEditing,
	laneStatus,
	onSelect,
	onStartEdit,
	onCommitEdit,
	onCancelEdit,
}: {
	thread: BoardThread;
	isActive: boolean;
	isEditing: boolean;
	laneStatus: LaneStatus | undefined;
	onSelect: () => void;
	onStartEdit?: () => void;
	onCommitEdit: (name: string) => void;
	onCancelEdit: () => void;
}): React.ReactElement {
	const isReviewMerge = thread.role === "review_merge";
	const reviewMergeBorder = isReviewMerge ? "border-l-2 border-l-status-gold pl-1.5" : null;

	// While renaming, preview which persona the typed name would bind to. The
	// review/merge lane keeps its gold glyph, and a lane with a stored persona keeps
	// it regardless of the name; a custom lane only gains a chip once the name matches.
	const [draftName, setDraftName] = useState(thread.name);
	useEffect(() => {
		if (isEditing) {
			setDraftName(thread.name);
		}
	}, [isEditing, thread.name]);
	const livePersona = isReviewMerge ? null : resolveLanePersonaOption(draftName);
	const editThread: BoardThread = livePersona ? { ...thread, persona: livePersona } : thread;

	if (isEditing) {
		return (
			<div className={cn(TAB_BASE_CLASS, "bg-surface-4 text-text-primary border-border", reviewMergeBorder)}>
				<LanePersonaBadge thread={editThread} threadId={thread.id} variant="tab" showTitle={false} />
				<ThreadTabNameEditor
					initialName={thread.name}
					onCommit={onCommitEdit}
					onCancel={onCancelEdit}
					onValueChange={setDraftName}
					className="w-28 min-w-0 bg-transparent text-xs font-medium text-text-primary focus:outline-none"
				/>
			</div>
		);
	}

	return (
		<button
			type="button"
			onClick={onSelect}
			onDoubleClick={onStartEdit}
			title={thread.name}
			className={cn(
				TAB_BASE_CLASS,
				"cursor-pointer",
				isActive
					? "bg-surface-4 text-text-primary border-border"
					: "text-text-secondary hover:text-text-primary border-transparent",
				reviewMergeBorder,
			)}
		>
			<LanePersonaBadge thread={thread} threadId={thread.id} variant="tab" />
			<LaneStatusIndicator status={laneStatus} compact />
		</button>
	);
}

// Persistent tab strip for the sprint-lane home agents plus the pinned global
// review/merge agent. The review/merge lane is always shown first and styled
// distinctly; sprint lanes follow in board order, with a trailing "+" to mint a
// new sprint lane. Double-clicking a tab renames it inline.
export function SidebarThreadTabStrip({
	threads,
	activeThreadId,
	onSelectThread,
	onCreateThread,
	onRenameThread,
	autoEditThreadId,
	onAutoEditConsumed,
	isCreatingThread = false,
	laneStatusByThreadId,
}: SidebarThreadTabStripProps): React.ReactElement | null {
	const [editingThreadId, setEditingThreadId] = useState<string | null>(null);
	const canRename = Boolean(onRenameThread);

	// Honor a parent-driven edit request (name-on-create): drop the target tab into
	// edit mode, then let the parent know it has been consumed.
	useEffect(() => {
		if (!autoEditThreadId) {
			return;
		}
		setEditingThreadId(autoEditThreadId);
		onAutoEditConsumed?.();
	}, [autoEditThreadId, onAutoEditConsumed]);

	const handleCommitEdit = useCallback(
		(threadId: string, name: string) => {
			setEditingThreadId((current) => (current === threadId ? null : current));
			onRenameThread?.(threadId, name);
		},
		[onRenameThread],
	);

	const handleCancelEdit = useCallback(() => {
		setEditingThreadId(null);
	}, []);

	if (threads.length === 0) {
		return null;
	}
	const orderedThreads = [...threads].sort((left, right) => {
		if (left.role === "review_merge") {
			return -1;
		}
		if (right.role === "review_merge") {
			return 1;
		}
		return left.order - right.order;
	});

	return (
		<div className="flex items-center gap-1 overflow-x-auto px-2 pt-1 pb-1.5">
			{orderedThreads.map((thread) => (
				<ThreadTab
					key={thread.id}
					thread={thread}
					isActive={thread.id === activeThreadId}
					isEditing={editingThreadId === thread.id}
					laneStatus={laneStatusByThreadId?.[thread.id]}
					onSelect={() => onSelectThread(thread.id)}
					onStartEdit={canRename ? () => setEditingThreadId(thread.id) : undefined}
					onCommitEdit={(name) => handleCommitEdit(thread.id, name)}
					onCancelEdit={handleCancelEdit}
				/>
			))}
			<Tooltip content="New sprint lane">
				<button
					type="button"
					onClick={onCreateThread}
					disabled={isCreatingThread}
					aria-label="New sprint lane"
					className={cn(
						"flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm border border-transparent text-text-secondary hover:border-border hover:text-text-primary",
						isCreatingThread ? "cursor-not-allowed opacity-50" : null,
					)}
				>
					<Plus size={14} />
				</button>
			</Tooltip>
		</div>
	);
}
