import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FeedbackDialog } from "@/components/feedback-dialog";

/* ------------------------------------------------------------------ */
/* Mocks: tRPC client, toast, error notifier                           */
/* ------------------------------------------------------------------ */

const { mockMutate, mockToastSuccess, mockNotifyError } = vi.hoisted(() => ({
	mockMutate: vi.fn(),
	mockToastSuccess: vi.fn(),
	mockNotifyError: vi.fn(),
}));

vi.mock("@/runtime/trpc-client", () => ({
	getRuntimeTrpcClient: () => ({
		runtime: {
			submitFeedback: { mutate: mockMutate },
		},
	}),
}));

vi.mock("sonner", () => ({
	toast: { success: mockToastSuccess },
}));

vi.mock("@/components/app-toaster", () => ({
	notifyError: mockNotifyError,
}));

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function flush() {
	return act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

function setTextareaValue(value: string) {
	const textarea = document.body.querySelector("textarea") as HTMLTextAreaElement;
	const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
	setter?.call(textarea, value);
	act(() => {
		textarea.dispatchEvent(new Event("input", { bubbles: true }));
	});
}

function clickSendButton() {
	const button = Array.from(document.body.querySelectorAll("button")).find((candidate) =>
		candidate.textContent?.includes("Send feedback"),
	) as HTMLButtonElement;
	act(() => {
		button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
	});
}

describe("FeedbackDialog", () => {
	let container: HTMLDivElement;
	let root: Root;

	beforeEach(() => {
		(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		mockMutate.mockReset();
		mockToastSuccess.mockReset();
		mockNotifyError.mockReset();
	});

	afterEach(() => {
		act(() => {
			root.unmount();
		});
		container.remove();
		delete (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
	});

	function renderDialog(overrides: { workspaceId?: string | null; onOpenChange?: (open: boolean) => void } = {}) {
		act(() => {
			root.render(
				<FeedbackDialog
					open
					onOpenChange={overrides.onOpenChange ?? (() => {})}
					workspaceId={overrides.workspaceId === undefined ? "ws-1" : overrides.workspaceId}
					projectId="ws-1"
				/>,
			);
		});
	}

	it("submits human feedback with the selected type and shows a success toast linking the issue", async () => {
		mockMutate.mockResolvedValue({
			ok: true,
			issueUrl: "https://github.com/JeffNeff/kanban/issues/5",
			repo: "JeffNeff/kanban",
		});
		const onOpenChange = vi.fn();
		renderDialog({ onOpenChange });

		setTextareaValue("It broke when I clicked save");
		clickSendButton();
		await flush();

		expect(mockMutate).toHaveBeenCalledTimes(1);
		expect(mockMutate).toHaveBeenCalledWith({
			source: "human",
			type: "bug",
			body: "It broke when I clicked save",
			projectId: "ws-1",
		});
		expect(mockToastSuccess).toHaveBeenCalledTimes(1);
		// Issue link surfaced as a toast action.
		const toastOptions = (mockToastSuccess.mock.calls[0]?.[1] ?? {}) as { action?: { label?: string } };
		expect(toastOptions.action?.label).toBe("View issue");
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it("surfaces a backend error without closing the dialog", async () => {
		mockMutate.mockResolvedValue({ ok: false, error: "gh failed" });
		const onOpenChange = vi.fn();
		renderDialog({ onOpenChange });

		setTextareaValue("Some feedback");
		clickSendButton();
		await flush();

		expect(mockNotifyError).toHaveBeenCalledWith("gh failed");
		expect(mockToastSuccess).not.toHaveBeenCalled();
		expect(onOpenChange).not.toHaveBeenCalledWith(false);
	});

	it("does not submit empty feedback", async () => {
		renderDialog();
		clickSendButton();
		await flush();
		expect(mockMutate).not.toHaveBeenCalled();
	});
});
