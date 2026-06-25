import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { resolveLanePersonaOption } from "@runtime-lane-personas";
import { DEFAULT_SPRINT_THREAD_ID } from "@runtime-task-state";
import { Ellipsis, Plus } from "lucide-react";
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
	// Request deletion of a sprint lane (opens the parent's confirm dialog). Omit to
	// disable the delete affordance. The protected review/merge and default sprint
	// lanes never expose a Delete action regardless of this prop.
	onDeleteThread?: (threadId: string) => void;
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
const MENU_ITEM_CLASS =
	"flex items-center gap-2 rounded-sm px-2 py-1.5 text-[13px] cursor-pointer outline-none data-[highlighted]:bg-surface-3";

function ThreadTab({
	thread,
	isActive,
	isEditing,
	laneStatus,
	onSelect,
	onStartEdit,
	onCommitEdit,
	onCancelEdit,
	onDelete,
}: {
	thread: BoardThread;
	isActive: boolean;
	isEditing: boolean;
	laneStatus: LaneStatus | undefined;
	onSelect: () => void;
	onStartEdit?: () => void;
	onCommitEdit: (name: string) => void;
	onCancelEdit: () => void;
	onDelete?: () => void;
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

	const [isMenuOpen, setIsMenuOpen] = useState(false);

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

	// The default sprint lane is re-seeded on every board load, so deleting it is a
	// no-op; only offer Delete on removable sprint lanes.
	const canDelete = Boolean(onDelete) && !isReviewMerge && thread.id !== DEFAULT_SPRINT_THREAD_ID;
	const hasMenu = Boolean(onStartEdit) || canDelete;

	return (
		<div
			className={cn(
				TAB_BASE_CLASS,
				isActive ? "bg-surface-4 text-text-primary border-border" : "text-text-secondary border-transparent",
				reviewMergeBorder,
			)}
		>
			<button
				type="button"
				onClick={onSelect}
				onDoubleClick={onStartEdit}
				title={thread.name}
				className={cn(
					"flex min-w-0 cursor-pointer items-center gap-1.5",
					isActive ? "text-text-primary" : "text-text-secondary hover:text-text-primary",
				)}
			>
				<LanePersonaBadge thread={thread} threadId={thread.id} variant="tab" />
				<LaneStatusIndicator status={laneStatus} compact />
			</button>
			{hasMenu ? (
				<DropdownMenu.Root open={isMenuOpen} onOpenChange={setIsMenuOpen}>
					<DropdownMenu.Trigger asChild>
						<button
							type="button"
							aria-label={`${thread.name} lane actions`}
							className={cn(
								"flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-text-tertiary hover:text-text-primary",
								isMenuOpen ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
							)}
						>
							<Ellipsis size={12} />
						</button>
					</DropdownMenu.Trigger>
					<DropdownMenu.Portal>
						<DropdownMenu.Content
							side="bottom"
							align="end"
							sideOffset={4}
							className="z-50 min-w-[140px] rounded-md border border-border-bright bg-surface-1 p-1 shadow-lg"
							onCloseAutoFocus={(event) => event.preventDefault()}
						>
							{onStartEdit ? (
								<DropdownMenu.Item className={cn(MENU_ITEM_CLASS, "text-text-primary")} onSelect={onStartEdit}>
									Rename
								</DropdownMenu.Item>
							) : null}
							{canDelete ? (
								<DropdownMenu.Item
									className={cn(MENU_ITEM_CLASS, "text-status-red")}
									onSelect={() => onDelete?.()}
								>
									Delete lane
								</DropdownMenu.Item>
							) : null}
						</DropdownMenu.Content>
					</DropdownMenu.Portal>
				</DropdownMenu.Root>
			) : null}
		</div>
	);
}

// Persistent tab strip for the sprint-lane home agents plus the pinned global
// review/merge agent. The review/merge lane is always shown first and styled
// distinctly; sprint lanes follow in board order, with a trailing "+" to mint a
// new sprint lane. Double-clicking a tab renames it inline; the per-tab ⋯ menu
// exposes Rename and (for removable sprint lanes) Delete.
export function SidebarThreadTabStrip({
	threads,
	activeThreadId,
	onSelectThread,
	onCreateThread,
	onRenameThread,
	onDeleteThread,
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
					onDelete={onDeleteThread ? () => onDeleteThread(thread.id) : undefined}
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
