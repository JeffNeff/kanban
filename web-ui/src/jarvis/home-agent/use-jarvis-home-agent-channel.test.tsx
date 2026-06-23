import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type JarvisHomeAgentChannel,
	useJarvisHomeAgentChannel,
} from "@/jarvis/home-agent/use-jarvis-home-agent-channel";
import type { RuntimeTaskChatMessage } from "@/runtime/types";
import { applyTaskChatMessage, resetTaskChatStore } from "@/stores/task-chat-store";

const mocks = vi.hoisted(() => ({
	sendTaskChatMessage: vi.fn(
		async (_taskId: string, _text: string) => ({ ok: true }) as { ok: boolean; message?: string },
	),
}));

vi.mock("@/hooks/use-cline-chat-runtime-actions", () => ({
	useClineChatRuntimeActions: () => ({
		sendTaskChatMessage: mocks.sendTaskChatMessage,
		loadTaskChatMessages: vi.fn(async () => null),
		abortTaskChatTurn: vi.fn(async () => ({ ok: true })),
		cancelTaskChatTurn: vi.fn(async () => ({ ok: true })),
	}),
}));

const HOME_AGENT_TASK_ID = "__home_agent__:ws-1:cline";

function assistant(id: string, content: string): RuntimeTaskChatMessage {
	return { id, role: "assistant", content, createdAt: 0 };
}

interface Harness {
	getChannel: () => JarvisHomeAgentChannel;
	unmount: () => void;
}

function renderChannel(active = true): Harness {
	const container = document.createElement("div");
	const root: Root = createRoot(container);
	let channel: JarvisHomeAgentChannel | null = null;
	function HarnessComponent() {
		channel = useJarvisHomeAgentChannel({ workspaceId: "ws-1", selectedAgentId: "cline", active });
		return null;
	}
	act(() => {
		root.render(<HarnessComponent />);
	});
	return {
		getChannel: () => {
			if (!channel) {
				throw new Error("channel not rendered");
			}
			return channel;
		},
		unmount: () => act(() => root.unmount()),
	};
}

describe("useJarvisHomeAgentChannel", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		resetTaskChatStore();
		mocks.sendTaskChatMessage.mockClear();
		mocks.sendTaskChatMessage.mockResolvedValue({ ok: true });
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("ask() targets the home-agent session id and relays the settled reply", async () => {
		const harness = renderChannel(true);

		let askPromise: Promise<{ reply: string | null; timedOut: boolean }> = Promise.resolve({
			reply: null,
			timedOut: false,
		});
		act(() => {
			askPromise = harness.getChannel().ask("How many tasks are running?");
		});
		// Let the awaited sendTaskChatMessage resolve.
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});

		expect(mocks.sendTaskChatMessage).toHaveBeenCalledWith(HOME_AGENT_TASK_ID, "How many tasks are running?");

		// The home agent streams its reply, which then settles.
		act(() => {
			applyTaskChatMessage(HOME_AGENT_TASK_ID, assistant("a1", "Three are running."));
		});
		await act(async () => {
			await vi.advanceTimersByTimeAsync(1_500);
		});

		await expect(askPromise).resolves.toEqual({ reply: "Three are running.", timedOut: false });
		// Loop guard: the solicited reply is NOT surfaced as an unsolicited peer message.
		expect(harness.getChannel().latestPeerMessage).toBeNull();

		harness.unmount();
	});

	it("surfaces an UNSOLICITED home-agent message as a peer message", async () => {
		const harness = renderChannel(true);

		act(() => {
			applyTaskChatMessage(HOME_AGENT_TASK_ID, assistant("a2", "Heads up — the build is green."));
		});
		await act(async () => {
			await vi.advanceTimersByTimeAsync(1_500);
		});

		expect(harness.getChannel().latestPeerMessage).toEqual({ id: "a2", text: "Heads up — the build is green." });

		harness.unmount();
	});

	it("does not surface chat history that predates Jarvis becoming active", async () => {
		// A message already exists before the channel mounts.
		applyTaskChatMessage(HOME_AGENT_TASK_ID, assistant("old-1", "stale backlog answer"));

		const harness = renderChannel(true);
		await act(async () => {
			await vi.advanceTimersByTimeAsync(1_500);
		});

		expect(harness.getChannel().latestPeerMessage).toBeNull();

		harness.unmount();
	});
});
