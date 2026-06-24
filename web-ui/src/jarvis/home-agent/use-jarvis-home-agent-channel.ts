// Two-way conversational bridge between Jarvis (the voice agent) and the Kanban
// board agent threads (text-based sessions that manage the board).
//
//   - ask(message, selector): Jarvis sends a message to a chosen thread agent and
//     awaits its reply, then hands it back for the `ask_kanban_agent` /
//     `ask_thread_agent` tools to speak. The selector chooses the thread (a sprint
//     lane, the review/merge lane, or — by default — the primary sprint lane).
//     The transport depends on the workspace's selected agent:
//       * Native Cline runs each thread as an in-browser chat session, so ask()
//         reuses the chat seam (targeting that thread's synthetic home-agent
//         session id) and waits for the settled reply.
//       * Claude Code (and any other non-Cline terminal agent) has no chat
//         session, so ask() calls the backend headless endpoint, passing the
//         resolved threadId so the query targets and scopes to the chosen lane.
//   - latestPeerMessage: an UNSOLICITED message a sprint-lane agent posts on its
//     own, tagged with its threadId, surfaced to proactive narration so Jarvis can
//     relay it. The review/merge lane is intentionally NOT watched here — its
//     escalations are relayed structurally via the escalation store, so the peer
//     path would double-relay them.
//
// LOOP PREVENTION (native Cline path): replies Jarvis itself solicited via ask()
// are never also surfaced as peer messages (the in-flight ask's session id is
// tracked; assistant messages on that session are marked solicited), peer
// messages are deduped by id, and the persona tells Jarvis to relay peer messages
// rather than re-message the agent — so a board mutation can't bounce back.
import { createHomeAgentSessionId, isHomeAgentSessionId } from "@runtime-home-agent-session";
import { DEFAULT_SPRINT_THREAD_ID, REVIEW_MERGE_THREAD_ID } from "@runtime-task-state";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useClineChatRuntimeActions } from "@/hooks/use-cline-chat-runtime-actions";
import { waitForHomeAgentReply } from "@/jarvis/home-agent/wait-for-home-agent-reply";
import type { JarvisHomeAgentReply, JarvisThreadSelector } from "@/jarvis/tools/jarvis-tool-context";
import { isNativeClineAgentSelected } from "@/runtime/native-agent";
import { askJarvisHomeAgent } from "@/runtime/runtime-config-query";
import type { RuntimeAgentId } from "@/runtime/types";
import { getLatestTaskChatMessage, getTaskChatMessages, subscribeTaskChat } from "@/stores/task-chat-store";
import type { BoardThread } from "@/types/board";

/** An unsolicited message from a board thread agent, to be relayed by voice. */
export interface JarvisPeerMessage {
	id: string;
	text: string;
	threadId: string;
}

export interface UseJarvisHomeAgentChannelOptions {
	workspaceId: string | null;
	/** The workspace's selected agent id (home chat exists only for native Cline). */
	selectedAgentId: RuntimeAgentId | null;
	/** Jarvis is connected and listening — only surface peer messages while true. */
	active: boolean;
	/** Board agent threads, used to resolve a selector and to watch peer messages. */
	threads: BoardThread[];
}

export interface JarvisHomeAgentChannel {
	/** The primary sprint thread's chat-seam session id; null for non-Cline agents. */
	homeAgentTaskId: string | null;
	ask: (message: string, selector?: JarvisThreadSelector) => Promise<JarvisHomeAgentReply>;
	/** Latest unsolicited sprint-agent message (null until one settles, Cline-only). */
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
	const { workspaceId, selectedAgentId, active, threads } = options;
	const { sendTaskChatMessage } = useClineChatRuntimeActions({ currentProjectId: workspaceId });

	const isNativeCline = Boolean(selectedAgentId && isNativeClineAgentSelected(selectedAgentId));

	// The primary (default sprint) chat session id, exposed for callers that want
	// the canonical home-agent task id. Per-thread sessions are minted on demand.
	const homeAgentTaskId = useMemo(() => {
		if (!workspaceId || !selectedAgentId || !isNativeCline) {
			return null;
		}
		return createHomeAgentSessionId(workspaceId, DEFAULT_SPRINT_THREAD_ID, selectedAgentId);
	}, [workspaceId, selectedAgentId, isNativeCline]);

	const resolveThreadId = useCallback(
		(selector?: JarvisThreadSelector): string => {
			if (!selector) {
				return DEFAULT_SPRINT_THREAD_ID;
			}
			if ("threadId" in selector) {
				return selector.threadId;
			}
			if ("role" in selector) {
				return REVIEW_MERGE_THREAD_ID;
			}
			const match = threads.find(
				(thread) => thread.role === "sprint" && thread.name.toLowerCase() === selector.sprintName.toLowerCase(),
			);
			return match?.id ?? DEFAULT_SPRINT_THREAD_ID;
		},
		[threads],
	);

	// The session id of the in-flight ask (or null). Assistant messages observed on
	// this session while set are the solicited reply, not peer messages.
	const pendingAskSessionIdRef = useRef<string | null>(null);
	const solicitedIdsRef = useRef<Set<string>>(new Set());

	const [latestPeerMessage, setLatestPeerMessage] = useState<JarvisPeerMessage | null>(null);

	const ask = useCallback(
		async (message: string, selector?: JarvisThreadSelector): Promise<JarvisHomeAgentReply> => {
			const trimmed = message.trim();
			if (!trimmed) {
				throw new Error("Cannot send an empty message to the Kanban agent.");
			}
			const threadId = resolveThreadId(selector);

			// Native Cline: each thread runs as an in-browser chat session.
			if (workspaceId && selectedAgentId && isNativeCline) {
				const taskId = createHomeAgentSessionId(workspaceId, threadId, selectedAgentId);
				const baselineAssistantId = lastAssistantMessageId(taskId);
				pendingAskSessionIdRef.current = taskId;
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
					pendingAskSessionIdRef.current = null;
				}
			}

			// Non-Cline terminal agent: run a headless query against the resolved thread
			// so "ask Sprint 2" targets Sprint 2's lane agent, not the primary lane.
			if (workspaceId && selectedAgentId) {
				const response = await askJarvisHomeAgent(workspaceId, trimmed, threadId);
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
		[resolveThreadId, sendTaskChatMessage, workspaceId, selectedAgentId, isNativeCline],
	);

	// Watch every sprint-lane chat session for UNSOLICITED messages. The primary
	// (default) lane is always watched even before the board's threads load; the
	// review/merge lane is excluded — its escalations are relayed structurally.
	const sprintThreadIds = useMemo(() => {
		const ids = new Set<string>([DEFAULT_SPRINT_THREAD_ID]);
		for (const thread of threads) {
			if (thread.role === "sprint") {
				ids.add(thread.id);
			}
		}
		return [...ids];
	}, [threads]);
	const sprintThreadIdsKey = sprintThreadIds.join(",");

	useEffect(() => {
		if (!active || !workspaceId || !selectedAgentId || !isNativeCline) {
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

		const cleanups: Array<() => void> = [];
		for (const threadId of sprintThreadIds) {
			const taskId = createHomeAgentSessionId(workspaceId, threadId, selectedAgentId);
			if (!isHomeAgentSessionId(taskId)) {
				continue;
			}
			// Prime: suppress existing history so enabling Jarvis never replays it.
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
				setLatestPeerMessage({ id, text: latest.content, threadId });
			};

			const onChange = (): void => {
				const latest = getLatestTaskChatMessage(taskId);
				if (!latest || latest.role !== "assistant") {
					return;
				}
				// Replies Jarvis solicited via ask() on THIS session are not peer messages.
				if (pendingAskSessionIdRef.current === taskId) {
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
			cleanups.push(() => {
				unsubscribe();
				if (settleHandle !== null) {
					window.clearTimeout(settleHandle);
				}
			});
		}

		return () => {
			for (const cleanup of cleanups) {
				cleanup();
			}
		};
		// sprintThreadIdsKey re-subscribes when the lane set changes.
	}, [active, workspaceId, selectedAgentId, isNativeCline, sprintThreadIds, sprintThreadIdsKey]);

	// Drop the peer message when Jarvis goes inactive / leaves native Cline.
	useEffect(() => {
		if (!active || !isNativeCline) {
			setLatestPeerMessage(null);
			solicitedIdsRef.current = new Set();
		}
	}, [active, isNativeCline]);

	return useMemo(() => ({ homeAgentTaskId, ask, latestPeerMessage }), [homeAgentTaskId, ask, latestPeerMessage]);
}
