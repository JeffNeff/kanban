import type { ReactElement } from "react";

import { Button } from "@/components/ui/button";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogBody,
	AlertDialogCancel,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import type { BoardThread } from "@/types/board";

// Confirmation for removing a sprint lane (and its persona + home/"kanban" agent).
// `cardCount` is the number of cards currently in the lane; when > 0 they are moved
// to the Default lane on confirm so nothing is lost.
export function DeleteLaneDialog({
	thread,
	cardCount,
	isPending,
	onCancel,
	onConfirm,
}: {
	thread: BoardThread | null;
	cardCount: number;
	isPending: boolean;
	onCancel: () => void;
	onConfirm: () => void;
}): ReactElement | null {
	if (!thread) {
		return null;
	}
	const cardLabel = cardCount === 1 ? "card" : "cards";

	return (
		<AlertDialog
			open={thread !== null}
			onOpenChange={(open) => {
				if (!open && !isPending) {
					onCancel();
				}
			}}
		>
			<AlertDialogHeader>
				<AlertDialogTitle>Delete lane?</AlertDialogTitle>
			</AlertDialogHeader>
			<AlertDialogBody>
				<AlertDialogDescription asChild>
					<div className="flex flex-col gap-3">
						<p className="text-text-primary">
							{thread.name}
							{thread.persona?.title ? ` · ${thread.persona.title}` : ""}
						</p>
						{cardCount > 0 ? (
							<p>
								Its {cardCount} {cardLabel} will be moved to the Default lane.
							</p>
						) : null}
						<p>This also stops and removes the lane's agent. This action cannot be undone.</p>
					</div>
				</AlertDialogDescription>
			</AlertDialogBody>
			<AlertDialogFooter>
				<AlertDialogCancel asChild>
					<Button variant="default" disabled={isPending}>
						Cancel
					</Button>
				</AlertDialogCancel>
				<AlertDialogAction asChild>
					<Button
						variant="danger"
						disabled={isPending}
						onClick={(event) => {
							// Keep the dialog mounted through the async delete; the parent
							// closes it once the mutation resolves.
							event.preventDefault();
							onConfirm();
						}}
					>
						{isPending ? (
							<>
								<Spinner size={14} />
								Deleting…
							</>
						) : (
							"Delete lane"
						)}
					</Button>
				</AlertDialogAction>
			</AlertDialogFooter>
		</AlertDialog>
	);
}
