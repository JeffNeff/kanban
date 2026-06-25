// Event→speech bridge for Jarvis. Watches the same runtime surfaces the board
// already consumes — `task_ready_for_review` events plus session `.state` and
// `.health` transitions — and turns the noteworthy ones into a short spoken
// heads-up via `transport.speakProactive`. Modeled on
// `use-review-ready-notifications.ts`: ref-diffed sessions, a bounded dedupe key
// set, and burst coalescing so Jarvis says one natural sentence instead of
// stuttering through a flurry of updates.
//
// Guard rails:
//   - Only transitions that happen AFTER Jarvis starts listening are announced
//     (the first observation primes the baseline silently — no backlog dump).
//   - Announcements are suppressed while the user is speaking and retried shortly
//     after, so Jarvis never talks over them.
//   - Gated by the config flag `jarvisProactiveEnabled` plus the UI proactive-mute;
//     while silenced the baseline still advances so unmuting doesn't replay.
import { useCallback, useEffect, useRef, useState } from "react";

import type { JarvisPeerMessage } from "@/jarvis/home-agent/use-jarvis-home-agent-channel";
import type { JarvisRealtimeTransport } from "@/jarvis/realtime/jarvis-realtime-transport";
import type {
	RuntimeReviewEscalation,
	RuntimeStateStreamTaskReadyForReviewMessage,
	RuntimeTaskSessionSummary,
} from "@/runtime/types";
import { findCardSelection } from "@/state/board-state";
import type { BoardData } from "@/types";
import { useUnmount } from "@/utils/react-use";
import { truncateTaskPromptLabel } from "@/utils/task-prompt";

interface PendingAnnouncement {
	key: string;
	fact: string;
}

export interface UseJarvisProactiveNarrationOptions {
	/** The live transport, or null while disconnected. */
	transport: Pick<JarvisRealtimeTransport, "speakProactive"> | null;
	/** Connected and not paused. */
	active: boolean;
	/** config.jarvisProactiveEnabled. */
	enabled: boolean;
	/** The UI proactive-mute toggle. */
	muted: boolean;
	/** Suppress announcements while the user is mid-utterance. */
	isUserSpeaking: boolean;
	board: BoardData;
	sessions: Record<string, RuntimeTaskSessionSummary>;
	latestTaskReadyForReview: RuntimeStateStreamTaskReadyForReviewMessage | null;
	/** The most recent review/merge escalation, voiced as "the agent flagged X". */
	latestReviewEscalation: RuntimeReviewEscalation | null;
	workspaceId: string | null;
	/**
	 * An UNSOLICITED message from the Kanban sidebar (home) agent, surfaced so
	 * Jarvis can relay it to the user conversationally. Unlike board events this
	 * is NOT narrated as "task ready for review"; it is treated as a peer talking.
	 */
	peerMessage: JarvisPeerMessage | null;
}

export interface JarvisProactiveNarrationResult {
	/** Briefly true when an announcement is queued or just spoken (orb cue). */
	proactivePending: boolean;
}

const MAX_HANDLED_KEYS = 200;
// Cap how much of a sidebar-agent message we hand to the model to relay; it
// speaks a brief summary anyway, and a huge instruction wastes tokens/latency.
const MAX_PEER_MESSAGE_CHARS = 600;
const COALESCE_DELAY_MS = 650;
const USER_SPEAKING_RETRY_MS = 500;
const PENDING_CUE_MS = 1500;

function resolveTaskTitle(board: BoardData, taskId: string): string {
	const selection = findCardSelection(board, taskId);
	if (!selection) {
		return `task ${taskId}`;
	}
	return truncateTaskPromptLabel(selection.card.prompt) || selection.card.title || `task ${taskId}`;
}

function describeHealth(status: NonNullable<RuntimeTaskSessionSummary["health"]>["status"], title: string): string {
	if (status === "rate_limited") {
		return `Task "${title}" is rate limited — auto-retrying.`;
	}
	if (status === "stuck") {
		return `Task "${title}" looks stuck — no activity for a while.`;
	}
	return `Task "${title}" hit an error.`;
}

export function useJarvisProactiveNarration(
	options: UseJarvisProactiveNarrationOptions,
): JarvisProactiveNarrationResult {
	const {
		transport,
		active,
		enabled,
		muted,
		isUserSpeaking,
		board,
		sessions,
		latestTaskReadyForReview,
		latestReviewEscalation,
		workspaceId,
		peerMessage,
	} = options;

	const [proactivePending, setProactivePending] = useState(false);

	// Latest values for the (timer-driven) flush path.
	const boardRef = useRef(board);
	const transportRef = useRef(transport);
	const isUserSpeakingRef = useRef(isUserSpeaking);
	boardRef.current = board;
	transportRef.current = transport;
	isUserSpeakingRef.current = isUserSpeaking;

	const previousSessionsRef = useRef<Record<string, RuntimeTaskSessionSummary>>({});
	const primedRef = useRef(false);
	const handledKeysRef = useRef<Set<string>>(new Set());
	const handledKeyQueueRef = useRef<string[]>([]);
	const pendingQueueRef = useRef<PendingAnnouncement[]>([]);
	const flushTimerRef = useRef<number | null>(null);
	const pendingCueTimerRef = useRef<number | null>(null);

	const markHandled = useCallback((key: string): boolean => {
		if (handledKeysRef.current.has(key)) {
			return false;
		}
		handledKeysRef.current.add(key);
		handledKeyQueueRef.current.push(key);
		if (handledKeyQueueRef.current.length > MAX_HANDLED_KEYS) {
			const oldest = handledKeyQueueRef.current.shift();
			if (oldest) {
				handledKeysRef.current.delete(oldest);
			}
		}
		return true;
	}, []);

	const flashPendingCue = useCallback(() => {
		setProactivePending(true);
		if (pendingCueTimerRef.current !== null) {
			window.clearTimeout(pendingCueTimerRef.current);
		}
		pendingCueTimerRef.current = window.setTimeout(() => {
			pendingCueTimerRef.current = null;
			setProactivePending(false);
		}, PENDING_CUE_MS);
	}, []);

	const flush = useCallback(() => {
		flushTimerRef.current = null;
		const queued = pendingQueueRef.current;
		if (queued.length === 0) {
			return;
		}
		const activeTransport = transportRef.current;
		if (!activeTransport) {
			pendingQueueRef.current = [];
			return;
		}
		// Don't talk over the user — retry shortly.
		if (isUserSpeakingRef.current) {
			flushTimerRef.current = window.setTimeout(flush, USER_SPEAKING_RETRY_MS);
			return;
		}
		pendingQueueRef.current = [];
		const facts = queued.map((announcement) => announcement.fact).join(" ");
		activeTransport.speakProactive(
			`PROACTIVE_UPDATE — relay this to the user out loud, briefly and naturally in one or two sentences: ${facts}`,
		);
		flashPendingCue();
	}, [flashPendingCue]);

	const enqueue = useCallback(
		(announcement: PendingAnnouncement) => {
			if (!markHandled(announcement.key)) {
				return;
			}
			pendingQueueRef.current.push(announcement);
			flashPendingCue();
			if (flushTimerRef.current !== null) {
				window.clearTimeout(flushTimerRef.current);
			}
			flushTimerRef.current = window.setTimeout(flush, COALESCE_DELAY_MS);
		},
		[flush, flashPendingCue, markHandled],
	);

	// Reset baseline + dedupe state whenever Jarvis stops/starts or the workspace
	// changes, so a new session never replays the previous one's history.
	useEffect(() => {
		primedRef.current = false;
		previousSessionsRef.current = {};
		handledKeysRef.current.clear();
		handledKeyQueueRef.current = [];
		pendingQueueRef.current = [];
		if (flushTimerRef.current !== null) {
			window.clearTimeout(flushTimerRef.current);
			flushTimerRef.current = null;
		}
	}, [active, workspaceId]);

	// Diff session state/health on every update. Always advance the baseline (so a
	// silenced session doesn't backlog); only enqueue speech when allowed.
	useEffect(() => {
		if (!active) {
			return;
		}
		const canSpeak = enabled && !muted && transport !== null;
		if (!primedRef.current) {
			previousSessionsRef.current = sessions;
			primedRef.current = true;
			return;
		}
		const previous = previousSessionsRef.current;
		for (const [taskId, summary] of Object.entries(sessions)) {
			// Only narrate real board tasks. Synthetic sessions — e.g. the home/sidebar
			// agent `__home_agent__:…` — are not board cards and must never be announced,
			// or Jarvis spams "task __home_agent__:…" on every sidebar turn.
			if (!findCardSelection(boardRef.current, taskId)) {
				continue;
			}
			const before = previous[taskId];
			if (before?.state !== summary.state && summary.state === "failed") {
				if (canSpeak) {
					enqueue({
						key: `state:${taskId}:failed:${summary.updatedAt}`,
						fact: `Task "${resolveTaskTitle(boardRef.current, taskId)}" failed.`,
					});
				}
			}
			const beforeHealth = before?.health?.status ?? null;
			const afterHealth = summary.health?.status ?? null;
			if (beforeHealth !== afterHealth && afterHealth && afterHealth !== "healthy") {
				if (canSpeak) {
					enqueue({
						key: `health:${taskId}:${afterHealth}:${summary.health?.checkedAt ?? summary.updatedAt}`,
						fact: describeHealth(afterHealth, resolveTaskTitle(boardRef.current, taskId)),
					});
				}
			}
		}
		previousSessionsRef.current = sessions;
	}, [active, enabled, muted, sessions, transport, enqueue]);

	// Ready-for-review events arrive on their own channel (mirrors the browser
	// notifications hook) and are the canonical "task finished" trigger.
	useEffect(() => {
		if (!active || !primedRef.current || !latestTaskReadyForReview) {
			return;
		}
		if (!workspaceId || latestTaskReadyForReview.workspaceId !== workspaceId) {
			return;
		}
		if (!enabled || muted || transport === null) {
			return;
		}
		const { taskId, triggeredAt } = latestTaskReadyForReview;
		// Ignore non-board sessions (e.g. the home/sidebar agent), which re-fire
		// ready-for-review on every turn and aren't tasks the user reviews.
		if (!findCardSelection(boardRef.current, taskId)) {
			return;
		}
		enqueue({
			key: `review:${taskId}:${triggeredAt}`,
			fact: `Task "${resolveTaskTitle(boardRef.current, taskId)}" is ready for review.`,
		});
	}, [active, enabled, muted, latestTaskReadyForReview, transport, workspaceId, enqueue]);

	// The review/merge agent flagged a task. Voiced via the SAME pipeline, keyed by
	// task + raisedAt so each distinct escalation announces once. The escalation
	// arrives structurally (not via the peer path), so there is no double-relay.
	useEffect(() => {
		if (!active || !primedRef.current || !latestReviewEscalation) {
			return;
		}
		if (!workspaceId || latestReviewEscalation.workspaceId !== workspaceId) {
			return;
		}
		if (!enabled || muted || transport === null) {
			return;
		}
		const { taskId, summary, raisedAt } = latestReviewEscalation;
		enqueue({
			key: `escalation:${taskId}:${raisedAt}`,
			fact: `The review agent flagged task "${resolveTaskTitle(boardRef.current, taskId)}": ${summary} It won't merge until you decide.`,
		});
	}, [active, enabled, muted, latestReviewEscalation, transport, workspaceId, enqueue]);

	// The Kanban sidebar agent spoke up on its own. Relay it through the SAME
	// coalesce/suppress/dedupe pipeline as board narration, but framed as a peer
	// talking — not a board event — and phrased so Jarvis relays it to the USER
	// (never bouncing a message back to the sidebar agent: that is the loop guard).
	useEffect(() => {
		if (!active || !primedRef.current || !peerMessage) {
			return;
		}
		if (!enabled || muted || transport === null) {
			return;
		}
		const text = peerMessage.text.trim();
		if (!text) {
			return;
		}
		const trimmed = text.length > MAX_PEER_MESSAGE_CHARS ? `${text.slice(0, MAX_PEER_MESSAGE_CHARS)}…` : text;
		enqueue({
			key: `peer:${peerMessage.id}`,
			fact: `The Kanban sidebar agent (your text-based teammate, not the user) just told you: "${trimmed}". Relay this to the user in your own words; do not message the sidebar agent back unless the user asks you to.`,
		});
	}, [active, enabled, muted, peerMessage, transport, enqueue]);

	useUnmount(() => {
		if (flushTimerRef.current !== null) {
			window.clearTimeout(flushTimerRef.current);
		}
		if (pendingCueTimerRef.current !== null) {
			window.clearTimeout(pendingCueTimerRef.current);
		}
	});

	return { proactivePending };
}
