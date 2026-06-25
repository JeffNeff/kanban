import { MessageSquarePlus } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";

import { notifyError } from "@/components/app-toaster";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogFooter, DialogHeader } from "@/components/ui/dialog";
import { NativeSelect } from "@/components/ui/native-select";
import { getRuntimeTrpcClient } from "@/runtime/trpc-client";

// Mirrors the `runtimeFeedbackTypeSchema` enum on the backend. The mutate() input
// is type-checked against the router contract, so this local union just types the
// picker state.
type FeedbackType = "bug" | "idea" | "other";

const FEEDBACK_TYPE_OPTIONS: ReadonlyArray<{ value: FeedbackType; label: string }> = [
	{ value: "bug", label: "Bug" },
	{ value: "idea", label: "Idea" },
	{ value: "other", label: "Other" },
];

const TEXT_FIELD_CLASS =
	"w-full rounded-md border border-border bg-surface-2 px-2.5 text-[13px] text-text-primary placeholder:text-text-tertiary focus:outline-none focus:border-accent";

/**
 * Human-facing feedback dialog. Submits to the runtime, which files it as a
 * GitHub issue on the project's fork (see src/feedback/feedback-service.ts).
 */
export function FeedbackDialog({
	open,
	onOpenChange,
	workspaceId,
	projectId,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	workspaceId: string | null;
	projectId?: string | null;
}): React.ReactElement {
	const typeFieldId = useId();
	const titleFieldId = useId();
	const bodyFieldId = useId();
	const [type, setType] = useState<FeedbackType>("bug");
	const [title, setTitle] = useState("");
	const [body, setBody] = useState("");
	const [isSubmitting, setIsSubmitting] = useState(false);

	const resetForm = () => {
		setType("bug");
		setTitle("");
		setBody("");
	};

	const handleOpenChange = (next: boolean) => {
		if (isSubmitting) {
			return;
		}
		if (!next) {
			resetForm();
		}
		onOpenChange(next);
	};

	const handleSubmit = async () => {
		const trimmedBody = body.trim();
		if (!trimmedBody) {
			notifyError("Please describe your feedback before submitting.");
			return;
		}
		if (!workspaceId) {
			notifyError("Open a project before sending feedback.");
			return;
		}
		setIsSubmitting(true);
		try {
			const trimmedTitle = title.trim();
			const result = await getRuntimeTrpcClient(workspaceId).runtime.submitFeedback.mutate({
				source: "human",
				type,
				body: trimmedBody,
				...(trimmedTitle ? { title: trimmedTitle } : {}),
				...(projectId ? { projectId } : {}),
			});
			if (!result.ok) {
				notifyError(result.error ?? "Could not submit feedback. Please try again.");
				return;
			}
			toast.success(`Feedback filed${result.repo ? ` on ${result.repo}` : ""}. Thank you!`, {
				duration: 8000,
				...(result.issueUrl
					? {
							action: {
								label: "View issue",
								onClick: () => window.open(result.issueUrl, "_blank", "noopener,noreferrer"),
							},
						}
					: {}),
			});
			resetForm();
			onOpenChange(false);
		} catch (error) {
			notifyError(error instanceof Error ? error.message : "Could not submit feedback. Please try again.");
		} finally {
			setIsSubmitting(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={handleOpenChange} contentAriaDescribedBy="feedback-dialog-description">
			<DialogHeader title="Send feedback" icon={<MessageSquarePlus size={16} />} />
			<DialogBody className="flex flex-col gap-3">
				<p id="feedback-dialog-description" className="m-0 text-xs text-text-secondary">
					Filed as a GitHub issue on the project repo. For bugs, include what you did, what happened, and what you
					expected.
				</p>
				<label htmlFor={typeFieldId} className="flex flex-col gap-1 text-xs font-medium text-text-secondary">
					Type
					<NativeSelect
						id={typeFieldId}
						value={type}
						onChange={(event) => setType(event.target.value as FeedbackType)}
						disabled={isSubmitting}
						fill
					>
						{FEEDBACK_TYPE_OPTIONS.map((option) => (
							<option key={option.value} value={option.value}>
								{option.label}
							</option>
						))}
					</NativeSelect>
				</label>
				<label htmlFor={titleFieldId} className="flex flex-col gap-1 text-xs font-medium text-text-secondary">
					<span>
						Title <span className="font-normal text-text-tertiary">(optional)</span>
					</span>
					<input
						id={titleFieldId}
						type="text"
						value={title}
						onChange={(event) => setTitle(event.target.value)}
						placeholder="Short summary"
						disabled={isSubmitting}
						className={`${TEXT_FIELD_CLASS} h-8`}
					/>
				</label>
				<label htmlFor={bodyFieldId} className="flex flex-col gap-1 text-xs font-medium text-text-secondary">
					Description
					<textarea
						id={bodyFieldId}
						value={body}
						onChange={(event) => setBody(event.target.value)}
						placeholder="What happened, what you expected, or an idea to improve Kanban…"
						rows={6}
						autoFocus
						disabled={isSubmitting}
						className={`${TEXT_FIELD_CLASS} resize-y py-2 leading-relaxed`}
					/>
				</label>
			</DialogBody>
			<DialogFooter>
				<Button variant="default" onClick={() => handleOpenChange(false)} disabled={isSubmitting}>
					Cancel
				</Button>
				<Button
					variant="primary"
					onClick={() => void handleSubmit()}
					disabled={isSubmitting || body.trim().length === 0}
				>
					{isSubmitting ? "Sending…" : "Send feedback"}
				</Button>
			</DialogFooter>
		</Dialog>
	);
}
