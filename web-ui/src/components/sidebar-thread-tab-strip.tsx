import { GitMerge, Plus } from "lucide-react";

import { cn } from "@/components/ui/cn";
import { Tooltip } from "@/components/ui/tooltip";
import type { BoardThread } from "@/types/board";

interface SidebarThreadTabStripProps {
	threads: BoardThread[];
	activeThreadId: string;
	onSelectThread: (threadId: string) => void;
	onCreateThread: () => void;
	isCreatingThread?: boolean;
	// Per-thread escalation counts surfaced as a badge (Phase D wires the source).
	escalationCountByThreadId?: Record<string, number>;
}

function ThreadTab({
	thread,
	isActive,
	escalationCount,
	onSelect,
}: {
	thread: BoardThread;
	isActive: boolean;
	escalationCount: number;
	onSelect: () => void;
}): React.ReactElement {
	const isReviewMerge = thread.role === "review_merge";
	return (
		<button
			type="button"
			onClick={onSelect}
			title={thread.name}
			className={cn(
				"group flex shrink-0 cursor-pointer items-center gap-1.5 rounded-sm border px-2 py-1 text-xs font-medium",
				isActive
					? "bg-surface-4 text-text-primary border-border"
					: "text-text-secondary hover:text-text-primary border-transparent",
				isReviewMerge ? "border-l-2 border-l-status-gold pl-1.5" : null,
			)}
		>
			{isReviewMerge ? (
				<GitMerge size={13} className="shrink-0 text-status-gold" />
			) : (
				<span
					className="size-2 shrink-0 rounded-full"
					style={{ backgroundColor: thread.color }}
					aria-hidden="true"
				/>
			)}
			<span className="max-w-[8rem] truncate">{thread.name}</span>
			{escalationCount > 0 ? (
				<span className="ml-0.5 inline-flex min-w-4 items-center justify-center rounded-full bg-status-red px-1 text-[10px] font-semibold text-white">
					{escalationCount}
				</span>
			) : null}
		</button>
	);
}

// Persistent tab strip for the sprint-lane home agents plus the pinned global
// review/merge agent. The review/merge lane is always shown first and styled
// distinctly; sprint lanes follow in board order, with a trailing "+" to mint a
// new sprint lane.
export function SidebarThreadTabStrip({
	threads,
	activeThreadId,
	onSelectThread,
	onCreateThread,
	isCreatingThread = false,
	escalationCountByThreadId,
}: SidebarThreadTabStripProps): React.ReactElement | null {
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
					escalationCount={escalationCountByThreadId?.[thread.id] ?? 0}
					onSelect={() => onSelectThread(thread.id)}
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
