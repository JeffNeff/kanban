import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	type UseJarvisProactiveNarrationOptions,
	useJarvisProactiveNarration,
} from "@/hooks/use-jarvis-proactive-narration";
import type { RuntimeTaskSessionSummary } from "@/runtime/types";
import type { BoardData } from "@/types";

const HOME_AGENT_TASK_ID = "__home_agent__:ws-1:cline";

function boardWithOneCard(): BoardData {
	return {
		columns: [
			{ id: "backlog", title: "Backlog", cards: [] },
			{
				id: "in_progress",
				title: "In Progress",
				cards: [
					{
						id: "card-1",
						title: "Healthcheck",
						prompt: "Add a healthcheck endpoint",
						startInPlanMode: false,
						baseRef: "main",
						createdAt: 1,
						updatedAt: 1,
					},
				],
			},
			{ id: "review", title: "Review", cards: [] },
			{ id: "trash", title: "Trash", cards: [] },
		],
		dependencies: [],
		threads: [],
	};
}

function session(
	taskId: string,
	state: RuntimeTaskSessionSummary["state"],
	updatedAt: number,
): RuntimeTaskSessionSummary {
	return { taskId, state, updatedAt } as RuntimeTaskSessionSummary;
}

interface Harness {
	rerender: (props: UseJarvisProactiveNarrationOptions) => void;
	unmount: () => void;
}

function renderNarration(initial: UseJarvisProactiveNarrationOptions): Harness {
	const container = document.createElement("div");
	const root: Root = createRoot(container);
	function HarnessComponent({ props }: { props: UseJarvisProactiveNarrationOptions }) {
		useJarvisProactiveNarration(props);
		return null;
	}
	act(() => {
		root.render(<HarnessComponent props={initial} />);
	});
	return {
		rerender: (props) => {
			act(() => {
				root.render(<HarnessComponent props={props} />);
			});
		},
		unmount: () => {
			act(() => {
				root.unmount();
			});
		},
	};
}

function baseProps(overrides: Partial<UseJarvisProactiveNarrationOptions>): UseJarvisProactiveNarrationOptions {
	return {
		transport: { speakProactive: vi.fn() },
		active: true,
		enabled: true,
		muted: false,
		isUserSpeaking: false,
		board: boardWithOneCard(),
		sessions: {},
		latestTaskReadyForReview: null,
		latestReviewEscalation: null,
		workspaceId: "ws-1",
		peerMessage: null,
		...overrides,
	};
}

describe("useJarvisProactiveNarration", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("does not narrate the home/sidebar agent session as a board task, but still narrates real tasks", async () => {
		const speakProactive = vi.fn();
		const transport = { speakProactive };
		const harness = renderNarration(baseProps({ transport, sessions: {} }));

		// The home agent session transitions to failed — must NOT be announced.
		harness.rerender(
			baseProps({ transport, sessions: { [HOME_AGENT_TASK_ID]: session(HOME_AGENT_TASK_ID, "failed", 2) } }),
		);
		await act(async () => {
			await vi.advanceTimersByTimeAsync(700);
		});
		expect(speakProactive).not.toHaveBeenCalled();

		// A real board task failing IS announced (board narration still works).
		harness.rerender(
			baseProps({
				transport,
				sessions: {
					[HOME_AGENT_TASK_ID]: session(HOME_AGENT_TASK_ID, "failed", 2),
					"card-1": session("card-1", "failed", 3),
				},
			}),
		);
		await act(async () => {
			await vi.advanceTimersByTimeAsync(700);
		});
		expect(speakProactive).toHaveBeenCalledTimes(1);
		expect(speakProactive.mock.calls[0]?.[0]).toContain("Add a healthcheck endpoint");

		harness.unmount();
	});

	it("relays an unsolicited sidebar-agent message to Jarvis as a peer, not a board event", async () => {
		const speakProactive = vi.fn();
		const transport = { speakProactive };
		const harness = renderNarration(baseProps({ transport }));

		harness.rerender(
			baseProps({ transport, peerMessage: { id: "p1", text: "The build is green.", threadId: "sprint-default" } }),
		);
		await act(async () => {
			await vi.advanceTimersByTimeAsync(700);
		});

		expect(speakProactive).toHaveBeenCalledTimes(1);
		const spoken = speakProactive.mock.calls[0]?.[0] as string;
		expect(spoken).toContain("The build is green.");
		expect(spoken).toContain("Kanban sidebar agent");
		// It must NOT be framed as a board review event.
		expect(spoken).not.toContain("ready for review");

		harness.unmount();
	});

	it("suppresses a peer message while the user is speaking, then relays it once they stop", async () => {
		const speakProactive = vi.fn();
		const transport = { speakProactive };
		const harness = renderNarration(baseProps({ transport, isUserSpeaking: true }));

		harness.rerender(
			baseProps({
				transport,
				isUserSpeaking: true,
				peerMessage: { id: "p2", text: "Tests pass.", threadId: "sprint-default" },
			}),
		);
		await act(async () => {
			await vi.advanceTimersByTimeAsync(700);
		});
		expect(speakProactive).not.toHaveBeenCalled();

		// The user stops talking — the queued peer message is flushed.
		harness.rerender(
			baseProps({
				transport,
				isUserSpeaking: false,
				peerMessage: { id: "p2", text: "Tests pass.", threadId: "sprint-default" },
			}),
		);
		await act(async () => {
			await vi.advanceTimersByTimeAsync(700);
		});
		expect(speakProactive).toHaveBeenCalledTimes(1);
		expect(speakProactive.mock.calls[0]?.[0]).toContain("Tests pass.");

		harness.unmount();
	});
});
