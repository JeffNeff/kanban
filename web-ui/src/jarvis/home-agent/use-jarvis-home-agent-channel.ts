// Two-way conversational bridge between Jarvis (the voice agent) and the Kanban
// sidebar / home agent (a text-based session that manages the board).
//
//   - ask(message): Jarvis sends a message to the home agent and awaits its
//     reply, then hands it back for the `ask_kanban_agent` tool to speak. The
//     transport depends on the workspace's selected agent:
//       * Native Cline runs as an in-browser chat session, so ask() reuses the
//         same chat seam as board agents (targeting the synthetic home-agent
//         session id) and waits for the settled reply.
//       * Claude Code (and any other non-Cline terminal agent) has no chat
//         session, so ask() calls the backend headless endpoint, which runs a
//         one-shot Claude Code query and returns its final reply.
//   - latestPeerMessage: an UNSOLICITED message the home agent posts on its own.
//     It is surfaced to the proactive-narration hook so Jarvis can relay it to the
//     user conversationally (NOT as a "task ready for review" board event). This
//     only applies to the native-Cline chat seam; the headless request/response
//     channel has no unsolicited path.
//
// LOOP PREVENTION (native Cline path): replies that Jarvis itself solicited via
// ask() are never also surfaced as peer messages (every assistant message seen
// while an ask is in-flight is marked solicited), peer messages are deduped by
// message id, and the persona tells Jarvis to relay peer messages to the user
// rather than re-messaging the sidebar agent — so a board mutation by the sidebar
// agent can never bounce back into another message to it.
import { createHomeAgentSessionId, isHomeAgentSessionId } from "@runtime-home-agent-session";
import { DEFAULT_SPRINT_THREAD_ID } from "@runtime-task-state";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useClineChatRuntimeActions } from "@/hooks/use-cline-chat-runtime-actions";
import { waitForHomeAgentReply } from "@/jarvis/home-agent/wait-for-home-agent-reply";
import type { JarvisHomeAgentReply } from "@/jarvis/tools/jarvis-tool-context";
import { isNativeClineAgentSelected } from "@/runtime/native-agent";
import { askJarvisHomeAgent } from "@/runtime/runtime-config-query";
import type { RuntimeAgentId } from "@/runtime/types";
import { getLatestTaskChatMessage, getTaskChatMessages, subscribeTaskChat } from "@/stores/task-chat-store";

/** An unsolicited message from the home agent, to be relayed to the user by voice. */
export interface JarvisPeerMessage {
	id: string;
	text: string;
}

export interface UseJarvisHomeAgentChannelOptions {
	workspaceId: string | null;
	/** The workspace's selected agent id (home chat exists only for native Cline). */
	selectedAgentId: RuntimeAgentId | null;
	/** Jarvis is connected and listening — only surface peer messages while true. */
	active: boolean;
}

export interface JarvisHomeAgentChannel {
	/** The native-Cline chat-seam session id; null for non-Cline terminal agents. */
	homeAgentTaskId: string | null;
	ask: (message: string) => Promise<JarvisHomeAgentReply>;
	/** Latest unsolicited home-agent message (null until one settles, Cline-only). */
	latestPeerMessage: JarvisPeerMessage | null;
}

// Reply settles once the assistant text is quiet this long; bounded by a hard cap.
const REPLY_SETTLE_MS = 1200;
const REPLY_TIMEOUT_MS = 45_000;
// Unsolicited peer messages settle on the same quiet-window before being relayed.
const PEER_SETTLE_MS = 1200;
const MAX_HANDLED_PEER_IDS = 200;

function lastAssistantMessageId(taskId: string): string | null {
	const messages = getTaskChatMessages(taskId);
	if (!messages) {
		return null;
	}
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		if (messages[index]?.role === "assistant") {
			return messages[index]?.id ?? null;
		}
	}
	return null;
}

export function useJarvisHomeAgentChannel(options: UseJarvisHomeAgentChannelOptions): JarvisHomeAgentChannel {
	const { workspaceId, selectedAgentId, active } = options;
	const { sendTaskChatMessage } = useClineChatRuntimeActions({ currentProjectId: workspaceId });

	// The home chat session only exists (and streams chat messages) for native Cline.
	const homeAgentTaskId = useMemo(() => {
		if (!workspaceId || !selectedAgentId || !isNativeClineAgentSelected(selectedAgentId)) {
			return null;
		}
		return createHomeAgentSessionId(workspaceId, DEFAULT_SPRINT_THREAD_ID, selectedAgentId);
	}, [workspaceId, selectedAgentId]);

	// An ask() is in flight — every assistant message observed during it is the
	// solicited reply, not an unsolicited peer message.
	const pendingAskRef = useRef(false);
	const solicitedIdsRef = useRef<Set<string>>(new Set());

	const [latestPeerMessage, setLatestPeerMessage] = useState<JarvisPeerMessage | null>(null);

	const ask = useCallback(
		async (message: string): Promise<JarvisHomeAgentReply> => {
			const trimmed = message.trim();
			if (!trimmed) {
				throw new Error("Cannot send an empty message to the Kanban agent.");
			}

			// Native Cline: the home agent runs as an in-browser chat session, so
			// reuse the chat seam and wait for the settled reply.
			const taskId = homeAgentTaskId;
			if (taskId) {
				const baselineAssistantId = lastAssistantMessageId(taskId);
				pendingAskRef.current = true;
				const replyPromise = waitForHomeAgentReply(
					{
						subscribe: (listener) => subscribeTaskChat(taskId, listener),
						getLatest: () => getLatestTaskChatMessage(taskId),
					},
					{ baselineAssistantId, settleMs: REPLY_SETTLE_MS, timeoutMs: REPLY_TIMEOUT_MS },
				);

				try {
					const result = await sendTaskChatMessage(taskId, trimmed);
					if (!result.ok) {
						throw new Error(result.message ?? "Could not reach the Kanban sidebar agent.");
					}
					return await replyPromise;
				} finally {
					pendingAskRef.current = false;
				}
			}

			// Claude Code (and any other non-Cline terminal agent): there is no chat
			// session, so run a headless query on the backend and relay its reply.
			if (workspaceId && selectedAgentId) {
				const response = await askJarvisHomeAgent(workspaceId, trimmed);
				if (response.ok) {
					return { reply: response.reply, timedOut: response.timedOut ?? false };
				}
				if (response.timedOut) {
					return { reply: null, timedOut: true };
				}
				throw new Error(response.error ?? "The Kanban sidebar agent could not answer.");
			}

			throw new Error("The Kanban sidebar agent isn't available in this workspace.");
		},
		[homeAgentTaskId, sendTaskChatMessage, workspaceId, selectedAgentId],
	);

	// Watch the home-agent chat for UNSOLICITED messages and surface settled ones.
	useEffect(() => {
		if (!homeAgentTaskId || !active) {
			return;
		}
		const taskId = homeAgentTaskId;
		// Defensive: never run this against a board task id.
		if (!isHomeAgentSessionId(taskId)) {
			return;
		}

		const handledIds = new Set<string>();
		const handledOrder: string[] = [];
		const markHandled = (id: string): void => {
			if (handledIds.has(id)) {
				return;
			}
			handledIds.add(id);
			handledOrder.push(id);
			if (handledOrder.length > MAX_HANDLED_PEER_IDS) {
				const oldest = handledOrder.shift();
				if (oldest) {
					handledIds.delete(oldest);
				}
			}
		};

		// Prime: suppress everything already in history so enabling Jarvis never
		// replays the backlog.
		for (const message of getTaskChatMessages(taskId) ?? []) {
			if (message.role === "assistant") {
				markHandled(message.id);
			}
		}

		let candidateId: string | null = null;
		let settleHandle: number | null = null;

		const publishSettled = (): void => {
			settleHandle = null;
			const id = candidateId;
			candidateId = null;
			if (!id || handledIds.has(id) || solicitedIdsRef.current.has(id)) {
				return;
			}
			const latest = getLatestTaskChatMessage(taskId);
			if (!latest || latest.id !== id || latest.role !== "assistant") {
				return;
			}
			markHandled(id);
			setLatestPeerMessage({ id, text: latest.content });
		};

		const onChange = (): void => {
			const latest = getLatestTaskChatMessage(taskId);
			if (!latest || latest.role !== "assistant") {
				return;
			}
			// Replies Jarvis solicited via ask() are not peer messages: tag them so
			// they are never relayed back, and skip publishing them.
			if (pendingAskRef.current) {
				solicitedIdsRef.current.add(latest.id);
				return;
			}
			if (handledIds.has(latest.id) || solicitedIdsRef.current.has(latest.id)) {
				return;
			}
			candidateId = latest.id;
			if (settleHandle !== null) {
				window.clearTimeout(settleHandle);
			}
			settleHandle = window.setTimeout(publishSettled, PEER_SETTLE_MS);
		};

		const unsubscribe = subscribeTaskChat(taskId, onChange);
		return () => {
			unsubscribe();
			if (settleHandle !== null) {
				window.clearTimeout(settleHandle);
			}
		};
	}, [homeAgentTaskId, active]);

	// Drop the peer message when Jarvis goes inactive / the home agent changes, so
	// it isn't replayed on the next session.
	useEffect(() => {
		if (!active || !homeAgentTaskId) {
			setLatestPeerMessage(null);
			solicitedIdsRef.current = new Set();
		}
	}, [active, homeAgentTaskId]);

	return useMemo(() => ({ homeAgentTaskId, ask, latestPeerMessage }), [homeAgentTaskId, ask, latestPeerMessage]);
}
