import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ClineChatActionResult } from "@/hooks/use-cline-chat-runtime-actions";
import type { RuntimeAgentId } from "@/runtime/types";
import {
	type JarvisSendAgentMessage,
	type UseJarvisSendAgentMessageInput,
	useJarvisSendAgentMessage,
} from "./use-jarvis-send-agent-message";

const TERMINAL_SUBMIT_DELAY_MS = 200;

function chatOk(): ClineChatActionResult {
	return { ok: true };
}

describe("useJarvisSendAgentMessage", () => {
	let container: HTMLDivElement;
	let root: Root;
	let previousActEnvironment: boolean | undefined;

	beforeEach(() => {
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		previousActEnvironment = (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean })
			.IS_REACT_ACT_ENVIRONMENT;
		(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
	});

	afterEach(() => {
		act(() => {
			root.unmount();
		});
		container.remove();
		vi.useRealTimers();
		vi.restoreAllMocks();
		if (previousActEnvironment === undefined) {
			delete (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
			return;
		}
		(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
			previousActEnvironment;
	});

	async function renderSend(input: UseJarvisSendAgentMessageInput): Promise<JarvisSendAgentMessage> {
		let send: JarvisSendAgentMessage | null = null;

		function HookHarness(): null {
			send = useJarvisSendAgentMessage(input);
			return null;
		}

		await act(async () => {
			root.render(<HookHarness />);
			await Promise.resolve();
		});

		if (!send) {
			throw new Error("Hook callback not available");
		}
		return send;
	}

	it("routes native Cline task agents through the chat session", async () => {
		const sendTaskChatMessage = vi.fn(async () => chatOk());
		const sendTaskSessionInput = vi.fn(async () => ({ ok: true }));

		const send = await renderSend({
			selectedAgentId: "cline",
			sendTaskChatMessage,
			sendTaskSessionInput,
		});

		const result = await send("task-1", "ship it");

		expect(result).toEqual({ ok: true });
		expect(sendTaskChatMessage).toHaveBeenCalledWith("task-1", "ship it", { mode: "act" });
		expect(sendTaskSessionInput).not.toHaveBeenCalled();
	});

	it("delivers non-Cline (Claude Code) task agents over the terminal session", async () => {
		vi.useFakeTimers();
		const sendTaskChatMessage = vi.fn(async () => chatOk());
		const sendTaskSessionInput = vi.fn(async () => ({ ok: true }));

		const send = await renderSend({
			selectedAgentId: "claude" satisfies RuntimeAgentId,
			sendTaskChatMessage,
			sendTaskSessionInput,
		});

		const pending = send("task-2", "do the thing");
		await vi.advanceTimersByTimeAsync(TERMINAL_SUBMIT_DELAY_MS);
		const result = await pending;

		expect(result).toEqual({ ok: true });
		expect(sendTaskChatMessage).not.toHaveBeenCalled();
		// Paste the full message without a trailing newline, then submit with a CR.
		expect(sendTaskSessionInput).toHaveBeenNthCalledWith(1, "task-2", "do the thing", {
			appendNewline: false,
			mode: "paste",
		});
		expect(sendTaskSessionInput).toHaveBeenNthCalledWith(2, "task-2", "\r", { appendNewline: false });
	});

	it("surfaces a clear error when the terminal session is not running", async () => {
		const sendTaskChatMessage = vi.fn(async () => chatOk());
		const sendTaskSessionInput = vi.fn(async () => ({
			ok: false,
			message: "Task session is not running.",
		}));

		const send = await renderSend({
			selectedAgentId: "claude",
			sendTaskChatMessage,
			sendTaskSessionInput,
		});

		const result = await send("task-3", "are you there?");

		expect(result.ok).toBe(false);
		expect(result.message).toBe("Task session is not running.");
		// Failure on the paste means we never attempt the CR submit.
		expect(sendTaskSessionInput).toHaveBeenCalledTimes(1);
		expect(sendTaskChatMessage).not.toHaveBeenCalled();
	});

	it("surfaces a clear error when the terminal submit fails", async () => {
		vi.useFakeTimers();
		const sendTaskChatMessage = vi.fn(async () => chatOk());
		const sendTaskSessionInput = vi
			.fn<(taskId: string, text: string) => Promise<{ ok: boolean; message?: string }>>()
			.mockResolvedValueOnce({ ok: true })
			.mockResolvedValueOnce({ ok: false, message: "Submit failed." });

		const send = await renderSend({
			selectedAgentId: "codex",
			sendTaskChatMessage,
			sendTaskSessionInput,
		});

		const pending = send("task-4", "second step fails");
		await vi.advanceTimersByTimeAsync(TERMINAL_SUBMIT_DELAY_MS);
		const result = await pending;

		expect(result.ok).toBe(false);
		expect(result.message).toBe("Submit failed.");
		expect(sendTaskSessionInput).toHaveBeenCalledTimes(2);
	});
});
