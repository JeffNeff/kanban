// External store for streamed task chat messages.
// Chat events arrive many times per second while agents stream; holding them in
// App-level reducer state re-renders the whole tree on every chunk. This
// module-level store lets chat surfaces subscribe per task via
// useSyncExternalStore so chat traffic only re-renders subscribers of that task.
import { useSyncExternalStore } from "react";

import type { RuntimeTaskChatMessage } from "@/runtime/types";
import { upsertTaskChatMessage } from "@/utils/task-chat-message-list";

// Streamed messages are a live tail, not the durable history (chat panels load
// full history through onLoadMessages), so cap per-task retention to bound
// memory and upsert costs in long sessions.
export const MAX_STREAMED_TASK_CHAT_MESSAGES = 200;

type StoreListener = () => void;

const messagesByTaskId = new Map<string, RuntimeTaskChatMessage[]>();
const latestMessageByTaskId = new Map<string, RuntimeTaskChatMessage>();
const listenersByTaskId = new Map<string, Set<StoreListener>>();

function emitTaskChat(taskId: string): void {
	const listeners = listenersByTaskId.get(taskId);
	if (!listeners) {
		return;
	}
	for (const listener of listeners) {
		listener();
	}
}

function subscribeToTaskChat(taskId: string, listener: StoreListener): () => void {
	const listeners = listenersByTaskId.get(taskId) ?? new Set<StoreListener>();
	listeners.add(listener);
	listenersByTaskId.set(taskId, listeners);
	return () => {
		const current = listenersByTaskId.get(taskId);
		if (!current) {
			return;
		}
		current.delete(listener);
		if (current.size === 0) {
			listenersByTaskId.delete(taskId);
		}
	};
}

/**
 * Subscribe to streamed chat updates for one task from outside React (e.g. the
 * Jarvis home-agent channel awaiting the sidebar agent's reply). The listener
 * fires whenever this task's messages change; pair it with
 * `getLatestTaskChatMessage` to read the current value.
 */
export function subscribeTaskChat(taskId: string, listener: StoreListener): () => void {
	return subscribeToTaskChat(taskId, listener);
}

export function getTaskChatMessages(taskId: string | null | undefined): RuntimeTaskChatMessage[] | null {
	const normalizedTaskId = taskId?.trim();
	if (!normalizedTaskId) {
		return null;
	}
	return messagesByTaskId.get(normalizedTaskId) ?? null;
}

export function getLatestTaskChatMessage(taskId: string | null | undefined): RuntimeTaskChatMessage | null {
	const normalizedTaskId = taskId?.trim();
	if (!normalizedTaskId) {
		return null;
	}
	return latestMessageByTaskId.get(normalizedTaskId) ?? null;
}

export function applyTaskChatMessage(taskId: string, message: RuntimeTaskChatMessage): void {
	const currentMessages = messagesByTaskId.get(taskId);
	let nextMessages = upsertTaskChatMessage(currentMessages ?? [], message);
	if (currentMessages && nextMessages === currentMessages) {
		// Content-equal duplicate: keep identities stable so subscribers skip work.
		return;
	}
	if (nextMessages.length > MAX_STREAMED_TASK_CHAT_MESSAGES) {
		nextMessages = nextMessages.slice(nextMessages.length - MAX_STREAMED_TASK_CHAT_MESSAGES);
	}
	messagesByTaskId.set(taskId, nextMessages);
	latestMessageByTaskId.set(taskId, message);
	emitTaskChat(taskId);
}

export function clearTaskChatMessages(taskId: string): void {
	const existingMessages = messagesByTaskId.get(taskId);
	if (existingMessages && existingMessages.length === 0 && !latestMessageByTaskId.has(taskId)) {
		return;
	}
	messagesByTaskId.set(taskId, []);
	latestMessageByTaskId.delete(taskId);
	emitTaskChat(taskId);
}

export function resetTaskChatStore(): void {
	if (messagesByTaskId.size === 0 && latestMessageByTaskId.size === 0) {
		return;
	}
	const taskIds = new Set([...messagesByTaskId.keys(), ...latestMessageByTaskId.keys()]);
	messagesByTaskId.clear();
	latestMessageByTaskId.clear();
	for (const taskId of taskIds) {
		emitTaskChat(taskId);
	}
}

export function useTaskChatMessagesValue(taskId: string | null | undefined): RuntimeTaskChatMessage[] | null {
	const normalizedTaskId = taskId?.trim() ?? "";
	return useSyncExternalStore(
		(listener) => {
			if (!normalizedTaskId) {
				return () => {};
			}
			return subscribeToTaskChat(normalizedTaskId, listener);
		},
		() => getTaskChatMessages(normalizedTaskId),
		() => null,
	);
}

export function useLatestTaskChatMessageValue(taskId: string | null | undefined): RuntimeTaskChatMessage | null {
	const normalizedTaskId = taskId?.trim() ?? "";
	return useSyncExternalStore(
		(listener) => {
			if (!normalizedTaskId) {
				return () => {};
			}
			return subscribeToTaskChat(normalizedTaskId, listener);
		},
		() => getLatestTaskChatMessage(normalizedTaskId),
		() => null,
	);
}
