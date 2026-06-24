// Default `JarvisToolReads` implementation. Board reads come from the live
// in-browser snapshot supplied by the caller (no round-trip); task activity goes
// through the runtime tRPC client (`getRuntimeTrpcClient`) via the dedicated
// `getTaskActivity` endpoint, which works for BOTH native-Cline agents (chat
// transcript) and terminal-backed Claude Code / Codex agents (recent terminal
// output + latest hook activity), so Jarvis can summarize either kind.
import { getRuntimeTrpcClient } from "@/runtime/trpc-client";
import type { JarvisBoardSnapshot } from "../context/build-board-context";
import { formatHookActivity } from "../context/hook-activity";
import type { JarvisTaskActivity, JarvisToolReads } from "./jarvis-tool-context";

const TASK_ACTIVITY_MESSAGE_LIMIT = 20;
const TASK_ACTIVITY_TEXT_LENGTH = 280;
// Terminal output gets a larger budget than a single chat line: a plan-mode plan
// or the last several agent turns need room to be summarized usefully.
const TASK_ACTIVITY_TERMINAL_LENGTH = 4_000;

function truncate(text: string, maxLength: number): string {
	const trimmed = text.trim();
	return trimmed.length <= maxLength ? trimmed : `${trimmed.slice(0, maxLength - 1).trimEnd()}…`;
}

/** Like `truncate`, but keeps the END (newest terminal output is at the bottom). */
function truncateTail(text: string, maxLength: number): string {
	const trimmed = text.trim();
	return trimmed.length <= maxLength ? trimmed : `…${trimmed.slice(trimmed.length - maxLength + 1).trimStart()}`;
}

export interface CreateJarvisToolReadsOptions {
	workspaceId: string | null;
	/** Returns the live in-browser board+sessions (React state). */
	getBoardSnapshot: () => JarvisBoardSnapshot;
}

export function createJarvisToolReads(options: CreateJarvisToolReadsOptions): JarvisToolReads {
	return {
		getBoardSnapshot: options.getBoardSnapshot,
		getTaskActivity: async (taskId: string): Promise<JarvisTaskActivity> => {
			const session = options.getBoardSnapshot().sessions[taskId];
			const trpcClient = getRuntimeTrpcClient(options.workspaceId);
			const response = await trpcClient.runtime.getTaskActivity.query({
				taskId,
				limit: TASK_ACTIVITY_MESSAGE_LIMIT,
			});
			const messages: JarvisTaskActivity["messages"] = [];
			if (response.source === "cline") {
				// Native-Cline transcript.
				for (const message of response.messages) {
					if (message.content.trim().length === 0) {
						continue;
					}
					messages.push({
						role: message.role,
						text: truncate(message.content, TASK_ACTIVITY_TEXT_LENGTH),
						at: message.createdAt,
					});
				}
			} else {
				// Terminal (Claude Code / Codex / …) agent: the chat store is empty, so
				// summarize the latest hook activity and the recent terminal output.
				const hookText = formatHookActivity(response.hookActivity);
				if (hookText) {
					messages.push({
						role: "status",
						text: truncate(hookText, TASK_ACTIVITY_TEXT_LENGTH),
						at: session?.lastHookAt ?? null,
					});
				}
				if (response.terminalOutput && response.terminalOutput.trim().length > 0) {
					messages.push({
						role: "assistant",
						text: truncateTail(response.terminalOutput, TASK_ACTIVITY_TERMINAL_LENGTH),
						at: session?.lastOutputAt ?? null,
					});
				}
			}
			return {
				taskId,
				state: session?.state ?? "idle",
				health: session?.health?.status ?? null,
				messages,
			};
		},
	};
}
