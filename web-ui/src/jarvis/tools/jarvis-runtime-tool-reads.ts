// Default `JarvisToolReads` implementation. Board reads come from the live
// in-browser snapshot supplied by the caller (no round-trip); task activity goes
// through the runtime tRPC client (`getRuntimeTrpcClient`) — the existing
// getTaskChatMessages surface — so no new endpoint is added for Jarvis.
import { getRuntimeTrpcClient } from "@/runtime/trpc-client";
import type { JarvisBoardSnapshot } from "../context/build-board-context";
import type { JarvisTaskActivity, JarvisToolReads } from "./jarvis-tool-context";

const TASK_ACTIVITY_MESSAGE_LIMIT = 20;
const TASK_ACTIVITY_TEXT_LENGTH = 280;

export interface CreateJarvisToolReadsOptions {
	workspaceId: string | null;
	/** Returns the live in-browser board+sessions (React state). */
	getBoardSnapshot: () => JarvisBoardSnapshot;
}

function truncate(text: string, maxLength: number): string {
	const trimmed = text.trim();
	return trimmed.length <= maxLength ? trimmed : `${trimmed.slice(0, maxLength - 1).trimEnd()}…`;
}

export function createJarvisToolReads(options: CreateJarvisToolReadsOptions): JarvisToolReads {
	return {
		getBoardSnapshot: options.getBoardSnapshot,
		getTaskActivity: async (taskId: string): Promise<JarvisTaskActivity> => {
			const session = options.getBoardSnapshot().sessions[taskId];
			const trpcClient = getRuntimeTrpcClient(options.workspaceId);
			const response = await trpcClient.runtime.getTaskChatMessages.query({
				taskId,
				limit: TASK_ACTIVITY_MESSAGE_LIMIT,
			});
			const messages = response.messages
				.filter((message) => message.content.trim().length > 0)
				.map((message) => ({
					role: message.role,
					text: truncate(message.content, TASK_ACTIVITY_TEXT_LENGTH),
					at: message.createdAt,
				}));
			return {
				taskId,
				state: session?.state ?? "idle",
				health: session?.health?.status ?? null,
				messages,
			};
		},
	};
}
