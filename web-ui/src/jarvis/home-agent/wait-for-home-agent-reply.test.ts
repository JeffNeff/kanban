import { describe, expect, it } from "vitest";
import { type JarvisReplyWaiterTimers, waitForHomeAgentReply } from "@/jarvis/home-agent/wait-for-home-agent-reply";
import type { RuntimeTaskChatMessage } from "@/runtime/types";

function createFakeTimers(): JarvisReplyWaiterTimers & { advance: (ms: number) => void } {
	let nextId = 1;
	let nowMs = 0;
	const timers = new Map<number, { callback: () => void; at: number }>();
	return {
		setTimer: (callback, ms) => {
			const id = nextId++;
			timers.set(id, { callback, at: nowMs + ms });
			return id;
		},
		clearTimer: (handle) => {
			timers.delete(handle);
		},
		advance: (ms) => {
			nowMs += ms;
			// Fire all due timers, repeating so a timer scheduled by a callback at the
			// same logical time also fires.
			let didFire = true;
			while (didFire) {
				didFire = false;
				for (const [id, timer] of [...timers.entries()].sort((a, b) => a[1].at - b[1].at)) {
					if (timer.at <= nowMs) {
						timers.delete(id);
						didFire = true;
						timer.callback();
					}
				}
			}
		},
	};
}

function createStore() {
	let latest: RuntimeTaskChatMessage | null = null;
	const listeners = new Set<() => void>();
	return {
		subscribe: (listener: () => void) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		getLatest: () => latest,
		emit: (message: RuntimeTaskChatMessage) => {
			latest = message;
			for (const listener of listeners) {
				listener();
			}
		},
	};
}

function message(
	id: string,
	role: RuntimeTaskChatMessage["role"],
	content: string,
	createdAt = 0,
): RuntimeTaskChatMessage {
	return { id, role, content, createdAt };
}

describe("waitForHomeAgentReply", () => {
	it("resolves with the assistant reply once it settles", async () => {
		const store = createStore();
		const timers = createFakeTimers();
		const pending = waitForHomeAgentReply(
			{ subscribe: store.subscribe, getLatest: store.getLatest, timers },
			{ baselineAssistantId: null, settleMs: 1_000, timeoutMs: 10_000 },
		);

		store.emit(message("a1", "assistant", "Hel"));
		timers.advance(400);
		store.emit(message("a1", "assistant", "Hello, three tasks are running."));
		timers.advance(1_000); // quiet for settleMs → settle

		await expect(pending).resolves.toEqual({ reply: "Hello, three tasks are running.", timedOut: false });
	});

	it("times out when the agent never replies", async () => {
		const store = createStore();
		const timers = createFakeTimers();
		const pending = waitForHomeAgentReply(
			{ subscribe: store.subscribe, getLatest: store.getLatest, timers },
			{ baselineAssistantId: null, settleMs: 1_000, timeoutMs: 5_000 },
		);

		timers.advance(5_000);

		await expect(pending).resolves.toEqual({ reply: null, timedOut: true });
	});

	it("ignores the pre-existing assistant message and the echoed user message", async () => {
		const store = createStore();
		const timers = createFakeTimers();
		const pending = waitForHomeAgentReply(
			{ subscribe: store.subscribe, getLatest: store.getLatest, timers },
			{ baselineAssistantId: "a0", settleMs: 1_000, timeoutMs: 10_000 },
		);

		// The pre-existing assistant message and our own echoed message are not the reply.
		store.emit(message("a0", "assistant", "previous answer"));
		store.emit(message("u1", "user", "how many tasks are blocked?"));
		timers.advance(1_000);
		// Now the real reply arrives.
		store.emit(message("a1", "assistant", "Two are blocked."));
		timers.advance(1_000);

		await expect(pending).resolves.toEqual({ reply: "Two are blocked.", timedOut: false });
	});

	it("returns a streamed reply that never settled before the hard timeout", async () => {
		const store = createStore();
		const timers = createFakeTimers();
		const pending = waitForHomeAgentReply(
			{ subscribe: store.subscribe, getLatest: store.getLatest, timers },
			{ baselineAssistantId: null, settleMs: 5_000, timeoutMs: 6_000 },
		);

		store.emit(message("a1", "assistant", "Working on it"));
		// Hard timeout fires before the settle window elapses; we still have content.
		timers.advance(6_000);

		await expect(pending).resolves.toEqual({ reply: "Working on it", timedOut: false });
	});
});
