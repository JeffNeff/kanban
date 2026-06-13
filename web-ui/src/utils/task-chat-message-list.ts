// Shared helpers for maintaining streamed task chat message lists.
// Streaming updates almost always target the newest message, so the upsert
// checks the tail first and only falls back to a linear scan for the rare
// out-of-order update to an earlier message.
import type { RuntimeTaskChatMessage } from "@/runtime/types";

type RuntimeTaskChatMessageMeta = NonNullable<RuntimeTaskChatMessage["meta"]>;

function areTaskChatMessageMetasEqual(
	left: RuntimeTaskChatMessage["meta"],
	right: RuntimeTaskChatMessage["meta"],
): boolean {
	const normalizedLeft = left ?? null;
	const normalizedRight = right ?? null;
	if (normalizedLeft === normalizedRight) {
		return true;
	}
	if (!normalizedLeft || !normalizedRight) {
		return false;
	}
	const keys = new Set([...Object.keys(normalizedLeft), ...Object.keys(normalizedRight)]) as Set<
		keyof RuntimeTaskChatMessageMeta
	>;
	for (const key of keys) {
		if ((normalizedLeft[key] ?? null) !== (normalizedRight[key] ?? null)) {
			return false;
		}
	}
	return true;
}

export function areTaskChatMessagesEqual(left: RuntimeTaskChatMessage, right: RuntimeTaskChatMessage): boolean {
	if (left === right) {
		return true;
	}
	return (
		left.content === right.content &&
		left.role === right.role &&
		left.createdAt === right.createdAt &&
		areTaskChatMessageMetasEqual(left.meta, right.meta)
	);
}

export function upsertTaskChatMessage(
	currentMessages: RuntimeTaskChatMessage[],
	nextMessage: RuntimeTaskChatMessage,
): RuntimeTaskChatMessage[] {
	const lastIndex = currentMessages.length - 1;
	const lastMessage = lastIndex >= 0 ? currentMessages[lastIndex] : undefined;
	const existingIndex =
		lastMessage && lastMessage.id === nextMessage.id
			? lastIndex
			: currentMessages.findIndex((message) => message.id === nextMessage.id);
	if (existingIndex < 0) {
		return [...currentMessages, nextMessage];
	}
	const existingMessage = currentMessages[existingIndex];
	if (!existingMessage || areTaskChatMessagesEqual(existingMessage, nextMessage)) {
		return currentMessages;
	}
	const nextMessages = [...currentMessages];
	nextMessages[existingIndex] = nextMessage;
	return nextMessages;
}

export function mergeTaskChatMessages(
	baseMessages: RuntimeTaskChatMessage[],
	additionalMessages: RuntimeTaskChatMessage[],
): RuntimeTaskChatMessage[] {
	return additionalMessages.reduce(
		(nextMessages, message) => upsertTaskChatMessage(nextMessages, message),
		[...baseMessages],
	);
}
