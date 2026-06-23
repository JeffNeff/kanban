// The Jarvis widget state machine and realtime-session lifecycle.
//
// Responsibilities:
//   - Open/close the realtime transport when `active` flips (mint a session
//     descriptor → build the provider transport → connect; tear down on exit).
//   - Pre-flight microphone permission so a denial becomes a first-class UI state
//     instead of an opaque transport error.
//   - Drive the widget phase machine: idle → connecting → listening ⇄
//     user-speaking → thinking → jarvis-speaking → (error), derived from
//     connection state, transcript deltas, tool calls, and audio levels.
//   - Own mic-mute (hard privacy kill — stops outbound audio without tearing the
//     session down), pause, and proactive-mute (persisted).
//   - Dispatch model tool calls against the live tool context and surface lifecycle
//     toasts.
import { type MutableRefObject, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { showAppToast } from "@/components/app-toaster";
import { evaluateJarvisCostGuard } from "@/hooks/jarvis-cost-guard";
import { createJarvisRealtimeTransport } from "@/jarvis/realtime/create-jarvis-transport";
import type {
	JarvisRealtimeAudioLevels,
	JarvisRealtimeConnectionState,
	JarvisRealtimeFunctionDeclaration,
	JarvisRealtimeSessionDescriptor,
	JarvisRealtimeTranscriptDelta,
	JarvisRealtimeTransport,
} from "@/jarvis/realtime/jarvis-realtime-transport";
import { createJarvisSpokenConfirmation } from "@/jarvis/tools/jarvis-spoken-confirmation";
import type { JarvisToolContext } from "@/jarvis/tools/jarvis-tool-context";
import { createJarvisToolDispatcher, type JarvisToolActionRow } from "@/jarvis/tools/jarvis-tool-dispatcher";
import { mintJarvisRealtimeToken } from "@/runtime/runtime-config-query";
import { LocalStorageKey } from "@/storage/local-storage-store";
import { hasAudioOutputDevice, requestMicrophonePermission } from "@/utils/microphone-permission";
import { useBooleanLocalStorageValue, useUnmount } from "@/utils/react-use";

export type JarvisWidgetPhase =
	| "idle"
	| "connecting"
	| "listening"
	| "user-speaking"
	| "thinking"
	| "jarvis-speaking"
	| "error";

export interface UseJarvisSessionOptions {
	/** Connect while true (the feature is enabled and fully configured). */
	active: boolean;
	workspaceId: string | null;
	tools: JarvisRealtimeFunctionDeclaration[];
	systemInstruction: string;
	/** Built lazily at connect time from the live board snapshot. */
	getInitialContext: () => string;
	/** The live tool-execution context the dispatcher runs each call against. */
	toolContextRef: MutableRefObject<JarvisToolContext>;
	/** Receives an action row for every dispatched tool call (transcript feed). */
	onToolAction: (row: JarvisToolActionRow) => void;
	/** Receives every incremental transcript fragment (transcript feed). */
	onTranscriptDelta: (delta: JarvisRealtimeTranscriptDelta) => void;
}

export interface JarvisSessionController {
	phase: JarvisWidgetPhase;
	connectionState: JarvisRealtimeConnectionState;
	/**
	 * Subscribe to smoothed audio levels. Levels are intentionally NOT React state
	 * — they update ~11×/s, so only the leaf orb subscribes (keeping App and the
	 * rest of the widget off the per-frame render path). Returns an unsubscribe.
	 */
	subscribeLevels: (listener: (levels: JarvisRealtimeAudioLevels) => void) => () => void;
	micMuted: boolean;
	paused: boolean;
	proactiveMuted: boolean;
	errorMessage: string | null;
	/** True when access was actively blocked, so the UI can offer a retry. */
	micDenied: boolean;
	/** False when no audio-output sink was detected (transcript becomes the surface). */
	hasAudioOutput: boolean;
	/** The live transport (board-context sync + proactive narration subscribe to it). */
	transport: JarvisRealtimeTransport | null;
	toggleMicMute: () => void;
	togglePause: () => void;
	toggleProactiveMute: () => void;
	/** Re-run the connect flow after a denial or transport error. */
	retry: () => void;
}

const IN_LEVEL_THRESHOLD = 0.05;
const OUT_LEVEL_THRESHOLD = 0.04;
const SPEAK_IDLE_MS = 700;
const PHASE_TICK_MS = 90;

// Cost guards. Disconnect after this much silence (no user AND no Jarvis speech),
// and cap any single session regardless of activity, so the mic never streams
// indefinitely to a paid realtime API. The user can resume from the paused state.
const IDLE_DISCONNECT_MS = 5 * 60_000;
const MAX_SESSION_MS = 60 * 60_000;
const COST_GUARD_TICK_MS = 15_000;

const IDLE_PAUSED_MESSAGE = "Jarvis paused due to inactivity.";
const MAX_SESSION_PAUSED_MESSAGE = "Jarvis reached its session time limit and paused.";
const TERMINAL_FAILURE_MESSAGE = "Jarvis couldn't reconnect — reload to try again.";

const NO_LEVELS: JarvisRealtimeAudioLevels = { input: 0, output: 0 };

export function useJarvisSession(options: UseJarvisSessionOptions): JarvisSessionController {
	const { active, workspaceId } = options;

	const [connectionState, setConnectionState] = useState<JarvisRealtimeConnectionState>("idle");
	const [phase, setPhase] = useState<JarvisWidgetPhase>("idle");
	const [micMuted, setMicMuted] = useState(false);
	const [paused, setPaused] = useState(false);
	const [proactiveMuted, setProactiveMuted] = useBooleanLocalStorageValue(LocalStorageKey.JarvisProactiveMuted, false);
	const [errorMessage, setErrorMessage] = useState<string | null>(null);
	const [micDenied, setMicDenied] = useState(false);
	const [hasAudioOutput, setHasAudioOutput] = useState(true);
	const [transport, setTransport] = useState<JarvisRealtimeTransport | null>(null);
	const [reconnectNonce, setReconnectNonce] = useState(0);

	// Mutable inputs the connect flow reads at connect time without forcing a
	// reconnect when they change between renders.
	const toolsRef = useRef(options.tools);
	const systemInstructionRef = useRef(options.systemInstruction);
	const getInitialContextRef = useRef(options.getInitialContext);
	const toolContextRef = options.toolContextRef;
	const onToolActionRef = useRef(options.onToolAction);
	const onTranscriptDeltaRef = useRef(options.onTranscriptDelta);
	useEffect(() => {
		toolsRef.current = options.tools;
		systemInstructionRef.current = options.systemInstruction;
		getInitialContextRef.current = options.getInitialContext;
		onToolActionRef.current = options.onToolAction;
		onTranscriptDeltaRef.current = options.onTranscriptDelta;
	});

	// Phase-derivation inputs (refs so the tick loop reads fresh values).
	const connectionStateRef = useRef<JarvisRealtimeConnectionState>("idle");
	const lastUserActivityAtRef = useRef(0);
	const lastJarvisActivityAtRef = useRef(0);
	const thinkingRef = useRef(false);
	const levelsRef = useRef<JarvisRealtimeAudioLevels>(NO_LEVELS);
	const levelListenersRef = useRef<Set<(levels: JarvisRealtimeAudioLevels) => void>>(new Set());
	const transportRef = useRef<JarvisRealtimeTransport | null>(null);
	const micDeniedRef = useRef(false);
	const effectiveMicMutedRef = useRef(false);
	// Anchored at the first connect and held across transparent reconnects so the
	// max-session cap measures the whole session, not each ~10-min Live segment.
	const sessionStartedAtRef = useRef(0);
	// Latched once a cost guard fires so its async teardown can't double-trigger.
	const costStoppedRef = useRef(false);
	// Mirror of the last transport error so a terminal `failed` toast can quote it.
	const latestErrorRef = useRef<string | null>(null);

	const emitLevels = useCallback((next: JarvisRealtimeAudioLevels) => {
		for (const listener of levelListenersRef.current) {
			listener(next);
		}
	}, []);

	const subscribeLevels = useCallback((listener: (levels: JarvisRealtimeAudioLevels) => void): (() => void) => {
		levelListenersRef.current.add(listener);
		listener(levelsRef.current);
		return () => {
			levelListenersRef.current.delete(listener);
		};
	}, []);

	const computePhase = useCallback((): JarvisWidgetPhase => {
		if (micDeniedRef.current) {
			return "error";
		}
		const state = connectionStateRef.current;
		if (state === "error" || state === "failed") {
			return "error";
		}
		if (state === "connecting" || state === "reconnecting") {
			return "connecting";
		}
		if (state !== "connected") {
			return "idle";
		}
		const now = Date.now();
		if (now - lastJarvisActivityAtRef.current < SPEAK_IDLE_MS) {
			return "jarvis-speaking";
		}
		if (thinkingRef.current) {
			return "thinking";
		}
		if (now - lastUserActivityAtRef.current < SPEAK_IDLE_MS) {
			return "user-speaking";
		}
		return "listening";
	}, []);

	const syncPhase = useCallback(() => {
		setPhase((current) => {
			const next = computePhase();
			return next === current ? current : next;
		});
	}, [computePhase]);

	const markConnectionState = useCallback(
		(next: JarvisRealtimeConnectionState) => {
			connectionStateRef.current = next;
			setConnectionState(next);
			syncPhase();
		},
		[syncPhase],
	);

	// Cost guard: tear the live session down with a clear paused message. Stopping
	// the transport ends mic capture so audio is no longer streamed to the paid
	// realtime API; the user resumes from the paused state via `retry`.
	const stopForCost = useCallback(
		async (message: string) => {
			if (costStoppedRef.current) {
				return;
			}
			costStoppedRef.current = true;
			const activeTransport = transportRef.current;
			transportRef.current = null;
			setTransport(null);
			await activeTransport?.disconnect().catch(() => undefined);
			levelsRef.current = NO_LEVELS;
			emitLevels(NO_LEVELS);
			thinkingRef.current = false;
			latestErrorRef.current = message;
			setErrorMessage(message);
			markConnectionState("error");
			showAppToast({ intent: "warning", message, timeout: 7000 }, "jarvis-cost-paused");
		},
		[emitLevels, markConnectionState],
	);

	// Apply mic-mute / pause to the outbound audio without dropping the session.
	useEffect(() => {
		const effective = micMuted || paused;
		effectiveMicMutedRef.current = effective;
		transportRef.current?.setMicrophoneMuted(effective);
	}, [micMuted, paused, transport]);

	// Steady tick while connected: push smoothed levels to leaf subscribers and
	// decay the phase back toward "listening" once speech activity stops.
	useEffect(() => {
		if (connectionState !== "connected") {
			return;
		}
		const timer = window.setInterval(() => {
			emitLevels(levelsRef.current);
			syncPhase();
		}, PHASE_TICK_MS);
		return () => {
			window.clearInterval(timer);
		};
	}, [connectionState, emitLevels, syncPhase]);

	// Cost guards: while connected, auto-disconnect after a long idle gap (no user
	// AND no Jarvis speech) or once the session exceeds its hard cap.
	useEffect(() => {
		if (connectionState !== "connected") {
			return;
		}
		const timer = window.setInterval(() => {
			const now = Date.now();
			const action = evaluateJarvisCostGuard({
				now,
				sessionStartedAt: sessionStartedAtRef.current || now,
				lastUserActivityAt: lastUserActivityAtRef.current,
				lastJarvisActivityAt: lastJarvisActivityAtRef.current,
				idleMs: IDLE_DISCONNECT_MS,
				maxSessionMs: MAX_SESSION_MS,
			});
			if (action === null) {
				return;
			}
			window.clearInterval(timer);
			void stopForCost(action === "max-session" ? MAX_SESSION_PAUSED_MESSAGE : IDLE_PAUSED_MESSAGE);
		}, COST_GUARD_TICK_MS);
		return () => {
			window.clearInterval(timer);
		};
	}, [connectionState, stopForCost]);

	// ── Connect / disconnect lifecycle ──────────────────────────────────────────
	useEffect(() => {
		if (!active) {
			return;
		}
		let cancelled = false;
		const guard = (): boolean => !cancelled;
		const unsubscribers: Array<() => void> = [];
		let localTransport: JarvisRealtimeTransport | null = null;
		// The Gemini transport reconnects across its session cap; only celebrate the
		// first successful connect so the toast doesn't re-fire on seamless reconnects.
		let announcedConnected = false;
		// Counts "reconnecting" emissions since the last successful connect so a
		// single benign session refresh stays quiet (toast only on the 2nd+ attempt).
		let reconnectAttempts = 0;

		// Anchor the session clock (held across transparent reconnects) and clear any
		// prior cost-pause / error latch for this fresh lifecycle.
		sessionStartedAtRef.current = Date.now();
		costStoppedRef.current = false;
		latestErrorRef.current = null;

		const teardownPartial = async () => {
			for (const unsubscribe of unsubscribers) {
				unsubscribe();
			}
			if (localTransport) {
				await localTransport.disconnect().catch(() => undefined);
			}
		};

		void (async () => {
			setMicDenied(false);
			micDeniedRef.current = false;
			setErrorMessage(null);
			markConnectionState("connecting");

			const permission = await requestMicrophonePermission();
			if (!guard()) {
				return;
			}
			if (permission === "denied" || permission === "unsupported") {
				micDeniedRef.current = permission === "denied";
				setMicDenied(permission === "denied");
				const message =
					permission === "denied"
						? "Microphone access is blocked. Allow it in your browser to talk to Jarvis."
						: "No microphone is available, so Jarvis can't listen.";
				setErrorMessage(message);
				markConnectionState("error");
				showAppToast({ intent: "danger", message, timeout: 7000 }, "jarvis-mic-denied");
				return;
			}

			const outputAvailable = await hasAudioOutputDevice();
			if (!guard()) {
				return;
			}
			setHasAudioOutput(outputAvailable);
			if (!outputAvailable) {
				showAppToast(
					{
						intent: "warning",
						message: "No audio output detected — follow Jarvis in the transcript instead.",
						timeout: 6000,
					},
					"jarvis-no-output",
				);
			}

			let descriptor: JarvisRealtimeSessionDescriptor;
			try {
				const response = await mintJarvisRealtimeToken(workspaceId);
				if (!response.ok) {
					throw new Error(response.error ?? "Could not start a Jarvis session.");
				}
				descriptor = {
					provider: response.provider,
					model: response.model,
					voice: response.voice,
					clientSecret: response.clientSecret ?? null,
					expiresAt: response.expiresAt ?? null,
				};
			} catch (error) {
				if (!guard()) {
					return;
				}
				const message = error instanceof Error ? error.message : String(error);
				setErrorMessage(message);
				markConnectionState("error");
				showAppToast({ intent: "danger", message, timeout: 7000 }, "jarvis-mint-failed");
				return;
			}
			if (!guard()) {
				return;
			}

			const createdTransport = createJarvisRealtimeTransport({
				workspaceId,
				session: descriptor,
				systemInstruction: systemInstructionRef.current,
				tools: toolsRef.current,
				initialContext: getInitialContextRef.current(),
			});
			localTransport = createdTransport;
			// Tracks the user's spoken confirmations for this connection; the dispatcher
			// consumes one (single-use) immediately before any destructive action.
			const confirmation = createJarvisSpokenConfirmation();
			const dispatcher = createJarvisToolDispatcher({
				transport: createdTransport,
				onToolAction: (row) => onToolActionRef.current(row),
				consumeSpokenConfirmation: () => confirmation.consume(Date.now()),
			});

			unsubscribers.push(
				createdTransport.onStateChange((state) => {
					if (state === "connected") {
						reconnectAttempts = 0;
						// A successful (re)connect clears any stale error from the prior drop.
						latestErrorRef.current = null;
						setErrorMessage(null);
						if (!announcedConnected) {
							announcedConnected = true;
							showAppToast(
								{ intent: "success", message: "Jarvis is listening.", timeout: 3000 },
								"jarvis-connected",
							);
						}
					} else if (state === "reconnecting") {
						reconnectAttempts += 1;
						// The ~10-min Live cap triggers one transparent refresh; don't nag
						// for that. Only surface the toast once a retry actually repeats.
						if (reconnectAttempts >= 2) {
							showAppToast(
								{ intent: "warning", message: "Reconnecting to Jarvis…", timeout: 4000 },
								"jarvis-reconnecting",
							);
						}
					} else if (state === "failed") {
						const message = latestErrorRef.current ?? TERMINAL_FAILURE_MESSAGE;
						showAppToast({ intent: "danger", message, timeout: 8000 }, "jarvis-failed");
					}
					markConnectionState(state);
				}),
				createdTransport.onLevels((nextLevels) => {
					levelsRef.current = nextLevels;
					if (connectionStateRef.current !== "connected") {
						return;
					}
					if (nextLevels.output > OUT_LEVEL_THRESHOLD) {
						lastJarvisActivityAtRef.current = Date.now();
						thinkingRef.current = false;
					} else if (nextLevels.input > IN_LEVEL_THRESHOLD && !effectiveMicMutedRef.current) {
						lastUserActivityAtRef.current = Date.now();
						thinkingRef.current = false;
					}
				}),
				createdTransport.onTranscript((delta) => {
					if (delta.text.length > 0) {
						if (delta.role === "user") {
							lastUserActivityAtRef.current = Date.now();
							thinkingRef.current = false;
							// Feed the destructive-action confirmation gate: accumulate the
							// user's spoken words so a "yes" can authorize the next action.
							confirmation.recordUserSpeech(delta.text, Date.now());
						} else {
							lastJarvisActivityAtRef.current = Date.now();
							thinkingRef.current = false;
						}
					} else if (delta.final && delta.role === "user") {
						// The user finished a turn with no streamed text yet: Jarvis is
						// about to think before replying.
						thinkingRef.current = true;
					}
					if (delta.final && delta.role === "assistant") {
						// Jarvis finished a turn — start a fresh user-utterance buffer so the
						// next thing the user says is judged on its own.
						confirmation.endAssistantTurn();
					}
					onTranscriptDeltaRef.current(delta);
					syncPhase();
				}),
				createdTransport.onToolCall((call) => {
					thinkingRef.current = true;
					syncPhase();
					void dispatcher.dispatch(call, toolContextRef.current).catch(() => undefined);
				}),
				createdTransport.onError((message) => {
					latestErrorRef.current = message;
					setErrorMessage(message);
				}),
				() => {
					dispatcher.reset();
					confirmation.reset();
				},
			);

			transportRef.current = createdTransport;
			setTransport(createdTransport);
			try {
				await createdTransport.connect();
			} catch {
				// Connect failures already surface via the transport's error/state
				// listeners; nothing extra to do here.
			}
		})();

		return () => {
			cancelled = true;
			transportRef.current = null;
			setTransport(null);
			levelsRef.current = NO_LEVELS;
			emitLevels(NO_LEVELS);
			thinkingRef.current = false;
			lastUserActivityAtRef.current = 0;
			lastJarvisActivityAtRef.current = 0;
			sessionStartedAtRef.current = 0;
			markConnectionState("idle");
			void teardownPartial();
		};
	}, [active, workspaceId, reconnectNonce, markConnectionState, syncPhase, emitLevels, toolContextRef]);

	const toggleMicMute = useCallback(() => {
		setMicMuted((current) => !current);
	}, []);
	const togglePause = useCallback(() => {
		setPaused((current) => !current);
	}, []);
	const toggleProactiveMute = useCallback(() => {
		setProactiveMuted((current) => !current);
	}, [setProactiveMuted]);
	const retry = useCallback(() => {
		setMicDenied(false);
		micDeniedRef.current = false;
		setErrorMessage(null);
		setReconnectNonce((current) => current + 1);
	}, []);

	useUnmount(() => {
		void transportRef.current?.disconnect().catch(() => undefined);
	});

	return useMemo(
		() => ({
			phase,
			connectionState,
			subscribeLevels,
			micMuted,
			paused,
			proactiveMuted,
			errorMessage,
			micDenied,
			hasAudioOutput,
			transport,
			toggleMicMute,
			togglePause,
			toggleProactiveMute,
			retry,
		}),
		[
			phase,
			connectionState,
			subscribeLevels,
			micMuted,
			paused,
			proactiveMuted,
			errorMessage,
			micDenied,
			hasAudioOutput,
			transport,
			toggleMicMute,
			togglePause,
			toggleProactiveMute,
			retry,
		],
	);
}
