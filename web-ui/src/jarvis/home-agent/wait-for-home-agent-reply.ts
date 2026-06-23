// Waits for the Kanban sidebar (home) agent's reply to settle after Jarvis sends
// it a message, so `ask_kanban_agent` can return a single coherent answer for
// Jarvis to speak. The home agent's reply streams into the task-chat store as a
// growing assistant message; this waiter watches that store and resolves once the
// assistant text stops changing for `settleMs`, or gives up after `timeoutMs`.
//
// It identifies "the reply" by message id rather than timestamp (the new assistant
// message has an id distinct from the baseline), so it is robust to client/server
// clock skew. Timers are injectable so the behavior is deterministically testable.
import type { RuntimeTaskChatMessage } from "@/runtime/types";

export interface JarvisReplyWaiterTimers {
	setTimer: (callback: () => void, ms: number) => number;
	clearTimer: (handle: number) => void;
}

export interface JarvisReplyWaiterDeps {
	/** Subscribe to chat updates for the home-agent task; returns an unsubscribe. */
	subscribe: (listener: () => void) => () => void;
	/** Read the latest chat message for the home-agent task (any role), or null. */
	getLatest: () => RuntimeTaskChatMessage | null;
	timers?: JarvisReplyWaiterTimers;
}

export interface JarvisReplyWaiterOptions {
	/**
	 * Id of the most recent assistant message that already existed when we sent —
	 * any assistant message with a different id is the new reply. Null when the
	 * home agent has no prior assistant message.
	 */
	baselineAssistantId: string | null;
	/** Resolve once the reply text hasn't changed for this long (turn settled). */
	settleMs: number;
	/** Give up after this long regardless of settling. */
	timeoutMs: number;
}

export interface JarvisReplyWaitResult {
	reply: string | null;
	timedOut: boolean;
}

const defaultTimers: JarvisReplyWaiterTimers = {
	setTimer: (callback, ms) => window.setTimeout(callback, ms),
	clearTimer: (handle) => window.clearTimeout(handle),
};

export function waitForHomeAgentReply(
	deps: JarvisReplyWaiterDeps,
	options: JarvisReplyWaiterOptions,
): Promise<JarvisReplyWaitResult> {
	const timers = deps.timers ?? defaultTimers;
	const { baselineAssistantId, settleMs, timeoutMs } = options;

	return new Promise<JarvisReplyWaitResult>((resolve) => {
		let settled = false;
		let replyMessage: RuntimeTaskChatMessage | null = null;
		let settleHandle: number | null = null;
		let unsubscribe: (() => void) | null = null;

		const finish = (result: JarvisReplyWaitResult): void => {
			if (settled) {
				return;
			}
			settled = true;
			if (settleHandle !== null) {
				timers.clearTimer(settleHandle);
			}
			timers.clearTimer(timeoutHandle);
			unsubscribe?.();
			resolve(result);
		};

		const onActivity = (): void => {
			const latest = deps.getLatest();
			// Only the new assistant message is the reply; ignore the echoed user
			// message, tool/reasoning rows, and the pre-existing assistant message.
			if (!latest || latest.role !== "assistant" || latest.id === baselineAssistantId) {
				return;
			}
			replyMessage = latest;
			if (settleHandle !== null) {
				timers.clearTimer(settleHandle);
			}
			settleHandle = timers.setTimer(() => {
				finish({ reply: replyMessage?.content ?? null, timedOut: false });
			}, settleMs);
		};

		const timeoutHandle = timers.setTimer(() => {
			finish({ reply: replyMessage?.content ?? null, timedOut: replyMessage === null });
		}, timeoutMs);

		unsubscribe = deps.subscribe(onActivity);
		// The reply may already be present (it streamed in before we subscribed).
		onActivity();
	});
}
