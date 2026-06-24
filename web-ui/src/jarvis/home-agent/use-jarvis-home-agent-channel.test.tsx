import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type JarvisHomeAgentChannel,
	useJarvisHomeAgentChannel,
} from "@/jarvis/home-agent/use-jarvis-home-agent-channel";
import type { RuntimeAgentId, RuntimeJarvisHomeAgentAskResponse, RuntimeTaskChatMessage } from "@/runtime/types";
import { applyTaskChatMessage, resetTaskChatStore } from "@/stores/task-chat-store";
import type { BoardThread } from "@/types/board";

const mocks = vi.hoisted(() => ({
	sendTaskChatMessage: vi.fn(
		async (_taskId: string, _text: string) => ({ ok: true }) as { ok: boolean; message?: string },
	),
	askJarvisHomeAgent: vi.fn(
		async (_workspaceId: string | null, _message: string, _threadId?: string) =>
			({ ok: true, reply: null }) as RuntimeJarvisHomeAgentAskResponse,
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

vi.mock("@/runtime/runtime-config-query", () => ({
	askJarvisHomeAgent: mocks.askJarvisHomeAgent,
}));

const HOME_AGENT_TASK_ID = "__home_agent__:ws-1:sprint-default:cline";

function assistant(id: string, content: string): RuntimeTaskChatMessage {
	return { id, role: "assistant", content, createdAt: 0 };
}

interface Harness {
	getChannel: () => JarvisHomeAgentChannel;
	unmount: () => void;
}

function renderChannel(active = true, selectedAgentId: RuntimeAgentId = "cline", threads: BoardThread[] = []): Harness {
	const container = document.createElement("div");
	const root: Root = createRoot(container);
	let channel: JarvisHomeAgentChannel | null = null;
	function HarnessComponent() {
		channel = useJarvisHomeAgentChannel({ workspaceId: "ws-1", selectedAgentId, active, threads });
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
		mocks.askJarvisHomeAgent.mockClear();
		mocks.askJarvisHomeAgent.mockResolvedValue({ ok: true, reply: null });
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
		// Native Cline never touches the headless endpoint.
		expect(mocks.askJarvisHomeAgent).not.toHaveBeenCalled();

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

	it("routes Claude Code asks to the headless endpoint and relays its reply", async () => {
		mocks.askJarvisHomeAgent.mockResolvedValue({ ok: true, reply: "Two are running." });
		const harness = renderChannel(true, "claude");

		let askPromise: Promise<{ reply: string | null; timedOut: boolean }> = Promise.resolve({
			reply: null,
			timedOut: false,
		});
		act(() => {
			askPromise = harness.getChannel().ask("How many tasks are running?");
		});
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});

		// With no selector, the headless query targets the primary (default) lane.
		expect(mocks.askJarvisHomeAgent).toHaveBeenCalledWith("ws-1", "How many tasks are running?", "sprint-default");
		// Claude Code has no chat seam, so the chat-seam transport is never used.
		expect(mocks.sendTaskChatMessage).not.toHaveBeenCalled();
		await expect(askPromise).resolves.toEqual({ reply: "Two are running.", timedOut: false });
		// No chat-seam session means no home-agent task id and no peer-message path.
		expect(harness.getChannel().homeAgentTaskId).toBeNull();

		harness.unmount();
	});

	it("forwards the resolved thread id when a Claude Code ask selects a thread", async () => {
		mocks.askJarvisHomeAgent.mockResolvedValue({ ok: true, reply: "Sprint 2 is busy." });
		const threads: BoardThread[] = [
			{ id: "sprint-default", name: "Sprint 1", role: "sprint", color: "#000", order: 0 },
			{ id: "thread-xyz", name: "Sprint 2", role: "sprint", color: "#111", order: 1 },
			{ id: "review-merge", name: "Review / Merge", role: "review_merge", color: "#222", order: 2 },
		];
		const harness = renderChannel(true, "claude", threads);

		// A by-name selector resolves to that lane's thread id...
		act(() => {
			void harness.getChannel().ask("Status?", { sprintName: "Sprint 2" });
		});
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(mocks.askJarvisHomeAgent).toHaveBeenLastCalledWith("ws-1", "Status?", "thread-xyz");

		// ...an explicit threadId selector passes straight through...
		act(() => {
			void harness.getChannel().ask("Status?", { threadId: "thread-xyz" });
		});
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(mocks.askJarvisHomeAgent).toHaveBeenLastCalledWith("ws-1", "Status?", "thread-xyz");

		// ...and the review/merge role resolves to the review-merge lane.
		act(() => {
			void harness.getChannel().ask("Anything to merge?", { role: "review_merge" });
		});
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(mocks.askJarvisHomeAgent).toHaveBeenLastCalledWith("ws-1", "Anything to merge?", "review-merge");

		harness.unmount();
	});

	it("surfaces a headless timeout as a timedOut reply without throwing", async () => {
		mocks.askJarvisHomeAgent.mockResolvedValue({ ok: false, reply: null, timedOut: true });
		const harness = renderChannel(true, "claude");

		let askPromise: Promise<{ reply: string | null; timedOut: boolean }> = Promise.resolve({
			reply: null,
			timedOut: false,
		});
		act(() => {
			askPromise = harness.getChannel().ask("Summarize the board.");
		});
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});

		await expect(askPromise).resolves.toEqual({ reply: null, timedOut: true });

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

		expect(harness.getChannel().latestPeerMessage).toEqual({
			id: "a2",
			text: "Heads up — the build is green.",
			threadId: "sprint-default",
		});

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
