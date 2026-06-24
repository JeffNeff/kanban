// Resolves Jarvis's `send_agent_message` tool to the right delivery path for the
// running task agent, branching on the selected agent exactly like the per-task
// git actions and the review/merge brief dispatch (see use-git-actions.ts):
//   - Native Cline task agents run an in-browser chat session  -> sendTaskChatMessage.
//   - Claude Code / other CLI task agents run a terminal/PTY session -> paste the
//     message then submit it via sendTaskSessionInput (the same two-step the git
//     actions use so the TUI registers the full paste before the Enter keypress).
// Without this split every message was routed through the Cline chat API, which
// errors "Task chat session is not running." for terminal-backed agents even when
// the task is actively in progress.

import { useCallback } from "react";

import type { ClineChatActionResult } from "@/hooks/use-cline-chat-runtime-actions";
import { isNativeClineAgentSelected } from "@/runtime/native-agent";
import type { RuntimeAgentId, RuntimeTaskSessionMode } from "@/runtime/types";
import type { SendTerminalInputOptions } from "@/terminal/terminal-input";

// Delay between pasting a message into a terminal-backed agent and submitting it,
// matching the git-action / review-merge terminal delivery so the TUI registers
// the full paste before the Enter keypress.
const TERMINAL_SUBMIT_DELAY_MS = 200;

export interface UseJarvisSendAgentMessageInput {
	/** Currently selected task agent (drives the chat-vs-terminal delivery split). */
	selectedAgentId: RuntimeAgentId | null;
	/** Native Cline chat delivery (in-browser chat session). */
	sendTaskChatMessage: (
		taskId: string,
		text: string,
		options?: { mode?: RuntimeTaskSessionMode },
	) => Promise<ClineChatActionResult>;
	/** Terminal/PTY delivery for headless CLI agents (Claude Code, etc.). */
	sendTaskSessionInput: (
		taskId: string,
		text: string,
		options?: SendTerminalInputOptions,
	) => Promise<{ ok: boolean; message?: string }>;
}

export type JarvisSendAgentMessage = (taskId: string, message: string) => Promise<ClineChatActionResult>;

export function useJarvisSendAgentMessage({
	selectedAgentId,
	sendTaskChatMessage,
	sendTaskSessionInput,
}: UseJarvisSendAgentMessageInput): JarvisSendAgentMessage {
	return useCallback(
		async (taskId: string, message: string): Promise<ClineChatActionResult> => {
			if (isNativeClineAgentSelected(selectedAgentId)) {
				return await sendTaskChatMessage(taskId, message, { mode: "act" });
			}
			// Terminal-backed (Claude Code / other CLI) task agents have no Cline chat
			// session. Deliver over the terminal input path the same way the git actions
			// do: paste the full message (no trailing newline) then submit with a
			// carriage return. A not-running session surfaces a clear error rather than
			// silently no-opping.
			const typed = await sendTaskSessionInput(taskId, message, { appendNewline: false, mode: "paste" });
			if (!typed.ok) {
				return { ok: false, message: typed.message ?? "Could not reach the task agent's terminal session." };
			}
			await new Promise<void>((resolve) => {
				window.setTimeout(resolve, TERMINAL_SUBMIT_DELAY_MS);
			});
			const submitted = await sendTaskSessionInput(taskId, "\r", { appendNewline: false });
			if (!submitted.ok) {
				return {
					ok: false,
					message: submitted.message ?? "Could not submit the message to the task agent's terminal session.",
				};
			}
			return { ok: true };
		},
		[selectedAgentId, sendTaskChatMessage, sendTaskSessionInput],
	);
}
