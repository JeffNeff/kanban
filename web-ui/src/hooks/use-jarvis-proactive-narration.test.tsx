import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	type UseJarvisProactiveNarrationOptions,
	useJarvisProactiveNarration,
} from "@/hooks/use-jarvis-proactive-narration";
import type { RuntimeReviewEscalation, RuntimeTaskSessionSummary } from "@/runtime/types";
import type { BoardCard, BoardData } from "@/types";

const HOME_AGENT_TASK_ID = "__home_agent__:ws-1:cline";

const COMPLIANCE_LANE_ID = "lane-ca";

function reviewCard(id: string): BoardCard {
	return {
		id,
		title: id,
		prompt: id,
		startInPlanMode: false,
		baseRef: "main",
		createdAt: 1,
		updatedAt: 1,
		threadId: COMPLIANCE_LANE_ID,
	};
}

// A board with a single Compliance sprint lane whose review cards can be escalated,
// so a lane-attention rollup can be driven purely off the escalation map (without
// touching per-task session health, keeping the lane digest isolated under test).
function complianceLaneBoard(reviewCardIds: string[]): BoardData {
	return {
		columns: [
			{ id: "backlog", title: "Backlog", cards: [] },
			{ id: "in_progress", title: "In Progress", cards: [] },
			{ id: "review", title: "Review", cards: reviewCardIds.map(reviewCard) },
			{ id: "trash", title: "Trash", cards: [] },
		],
		dependencies: [],
		threads: [
			{
				id: COMPLIANCE_LANE_ID,
				name: "Compliance",
				role: "sprint",
				color: "#D29922",
				order: 0,
				persona: {
					key: "compliance-audit",
					title: "Compliance & Security Audit",
					tagline: "Evidence-backed security & compliance.",
					icon: "ShieldCheck",
					colorToken: "status-orange",
					color: "#D29922",
				},
			},
		],
	};
}

function escalation(taskId: string): RuntimeReviewEscalation {
	return {
		taskId,
		threadId: COMPLIANCE_LANE_ID,
		workspaceId: "ws-1",
		severity: "concern",
		summary: "Needs a closer look.",
		points: [],
		suggestedAction: "user_review",
		raisedAt: 1,
	};
}

function escalationMap(taskIds: string[]): Record<string, RuntimeReviewEscalation> {
	return Object.fromEntries(taskIds.map((id) => [id, escalation(id)]));
}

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
		escalations: {},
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

	it("rolls a noisy lane into one digest, firing once per attention bucket and not while unchanged", async () => {
		const speakProactive = vi.fn();
		const transport = { speakProactive };
		const board = complianceLaneBoard(["t1", "t2", "t3"]);
		// Prime with a healthy lane — nothing is announced.
		const harness = renderNarration(baseProps({ transport, board, escalations: {} }));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(700);
		});
		expect(speakProactive).not.toHaveBeenCalled();

		// Two escalations land in the lane (>= threshold) → exactly one coalesced digest.
		harness.rerender(baseProps({ transport, board, escalations: escalationMap(["t1", "t2"]) }));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(700);
		});
		expect(speakProactive).toHaveBeenCalledTimes(1);
		const spoken = speakProactive.mock.calls[0]?.[0] as string;
		expect(spoken).toContain("Compliance");
		expect(spoken).toContain("2 review escalations");

		// Same attention bucket on a later render → not re-announced.
		harness.rerender(baseProps({ transport, board, escalations: escalationMap(["t1", "t2"]) }));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(700);
		});
		expect(speakProactive).toHaveBeenCalledTimes(1);

		// A NEW bucket (a third escalation) → fires once more.
		harness.rerender(baseProps({ transport, board, escalations: escalationMap(["t1", "t2", "t3"]) }));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(700);
		});
		expect(speakProactive).toHaveBeenCalledTimes(2);

		harness.unmount();
	});

	it("primes silently: a lane already noisy when Jarvis connects is not announced", async () => {
		const speakProactive = vi.fn();
		const transport = { speakProactive };
		const board = complianceLaneBoard(["t1", "t2"]);
		const harness = renderNarration(baseProps({ transport, board, escalations: escalationMap(["t1", "t2"]) }));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(700);
		});
		expect(speakProactive).not.toHaveBeenCalled();
		harness.unmount();
	});

	it("keeps a single-attention lane task-level (below the rollup threshold)", async () => {
		const speakProactive = vi.fn();
		const transport = { speakProactive };
		const board = complianceLaneBoard(["t1", "t2"]);
		const harness = renderNarration(baseProps({ transport, board, escalations: {} }));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(700);
		});
		// Only one escalation → below threshold → no lane rollup.
		harness.rerender(baseProps({ transport, board, escalations: escalationMap(["t1"]) }));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(700);
		});
		expect(speakProactive).not.toHaveBeenCalled();
		harness.unmount();
	});

	it("does not announce a noisy lane while the proactive mute is on", async () => {
		const speakProactive = vi.fn();
		const transport = { speakProactive };
		const board = complianceLaneBoard(["t1", "t2"]);
		const harness = renderNarration(baseProps({ transport, board, muted: true, escalations: {} }));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(700);
		});
		harness.rerender(baseProps({ transport, board, muted: true, escalations: escalationMap(["t1", "t2"]) }));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(700);
		});
		expect(speakProactive).not.toHaveBeenCalled();
		harness.unmount();
	});

	it("suppresses the lane digest while the user is speaking, then relays it once they stop", async () => {
		const speakProactive = vi.fn();
		const transport = { speakProactive };
		const board = complianceLaneBoard(["t1", "t2"]);
		const harness = renderNarration(baseProps({ transport, board, isUserSpeaking: true, escalations: {} }));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(700);
		});
		harness.rerender(baseProps({ transport, board, isUserSpeaking: true, escalations: escalationMap(["t1", "t2"]) }));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(700);
		});
		expect(speakProactive).not.toHaveBeenCalled();

		// The user stops talking — the queued digest flushes.
		harness.rerender(
			baseProps({ transport, board, isUserSpeaking: false, escalations: escalationMap(["t1", "t2"]) }),
		);
		await act(async () => {
			await vi.advanceTimersByTimeAsync(700);
		});
		expect(speakProactive).toHaveBeenCalledTimes(1);
		expect(speakProactive.mock.calls[0]?.[0]).toContain("Compliance");

		harness.unmount();
	});
});
