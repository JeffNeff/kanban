// PRIMARY Jarvis transport: Gemini Live on Vertex AI over the backend-proxied
// WebSocket (`/api/jarvis/live`). The proxy attaches the Vertex bearer token and
// rewrites the model to a resource path, so this client speaks plain Live JSON.
//
// Responsibilities: open the proxied socket, send the Live setup, stream PCM16
// mic audio up, play 24 kHz model audio down, surface tool calls / transcripts /
// levels, and transparently reconnect across the ~10-minute Live session cap
// using a resumption handle. Reconnect backoff mirrors `use-runtime-state-stream`.
import { createJarvisAudioPlayback, type JarvisAudioPlayback } from "./audio/jarvis-audio-playback";
import { type JarvisMicrophoneCapture, startJarvisMicrophoneCapture } from "./audio/jarvis-microphone-capture";
import { decodeBase64Pcm16, encodeBase64 } from "./audio/pcm-encoding";
import {
	buildAudioChunkMessage,
	buildClientTextTurnMessage,
	buildSetupMessage,
	buildToolResponseMessage,
	parseGeminiLiveServerMessage,
} from "./gemini-live-protocol";
import { createListenerSet } from "./jarvis-listener-set";
import type {
	JarvisRealtimeAudioLevels,
	JarvisRealtimeConnectionState,
	JarvisRealtimeToolCall,
	JarvisRealtimeToolResult,
	JarvisRealtimeTranscriptDelta,
	JarvisRealtimeTransport,
	JarvisRealtimeTransportOptions,
} from "./jarvis-realtime-transport";

const LIVE_WS_PATH = "/api/jarvis/live";
const RECONNECT_BASE_DELAY_MS = 500;
const RECONNECT_MAX_DELAY_MS = 5_000;
// Cap transient reconnects so an unrecoverable failure becomes a terminal state
// the user can act on, instead of an endless "Reconnecting…" with the mic still
// streaming to a paid API.
const MAX_RECONNECT_ATTEMPTS = 6;
// A fatal close code (protocol/server error) gets at most this many retries
// before going terminal — a single retry covers a one-off blip without storming.
const MAX_FATAL_RETRIES = 1;

const TERMINAL_RECONNECT_MESSAGE = "Jarvis couldn't reconnect — reload to try again.";

/**
 * Classify a WebSocket close code. Normal/expected closes (the ~10-min Live cap
 * goAway is 1000/1001; 1005/1006 are clean-no-status / abnormal network drops)
 * are transient and earn a bounded resume reconnect. Protocol, policy, and
 * server/application errors are unrecoverable for this session and fail fast.
 */
function isFatalCloseCode(code: number): boolean {
	if (code === 1002 || code === 1003 || code === 1007 || code === 1008 || code === 1010 || code === 1011) {
		return true;
	}
	// Application-specific codes (Vertex/proxy signal session-fatal conditions here).
	return code >= 4000 && code <= 4999;
}

/** Build the terminal message for a fatal close, preferring the relayed reason. */
function describeFatalClose(code: number, reason: string): string {
	const trimmed = reason.trim();
	if (trimmed) {
		return `Jarvis stopped: ${trimmed}. Reload to try again.`;
	}
	return `Jarvis hit a connection error (code ${code}) and can't continue. Reload to try again.`;
}

function buildLiveSocketUrl(workspaceId: string | null): string {
	const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
	const url = new URL(`${protocol}//${window.location.host}${LIVE_WS_PATH}`);
	if (workspaceId) {
		url.searchParams.set("workspaceId", workspaceId);
	}
	return url.toString();
}

export function createGeminiLiveTransport(options: JarvisRealtimeTransportOptions): JarvisRealtimeTransport {
	const toolCallListeners = createListenerSet<JarvisRealtimeToolCall>();
	const stateListeners = createListenerSet<JarvisRealtimeConnectionState>();
	const levelListeners = createListenerSet<JarvisRealtimeAudioLevels>();
	const transcriptListeners = createListenerSet<JarvisRealtimeTranscriptDelta>();
	const errorListeners = createListenerSet<string>();

	let socket: WebSocket | null = null;
	let microphone: JarvisMicrophoneCapture | null = null;
	let playback: JarvisAudioPlayback | null = null;
	let playbackUnavailable = false;
	let reconnectTimer: number | null = null;
	let reconnectAttempt = 0;
	let fatalRetryCount = 0;
	// Terminal: a fatal close or the reconnect cap stopped retries for good. Guards
	// every reconnect path so nothing re-arms the socket once we've given up.
	let terminated = false;
	let setupAcknowledged = false;
	let disposed = false;
	let micMuted = false;
	let sessionResumptionHandle: string | null = null;
	let inputLevel = 0;
	let outputLevel = 0;

	const emitLevels = () => {
		levelListeners.emit({ input: inputLevel, output: outputLevel });
	};

	const setState = (state: JarvisRealtimeConnectionState) => {
		stateListeners.emit(state);
	};

	const sendRaw = (frame: string) => {
		if (socket && socket.readyState === WebSocket.OPEN) {
			socket.send(frame);
		}
	};

	const ensurePlayback = (): JarvisAudioPlayback | null => {
		if (playbackUnavailable) {
			return null;
		}
		if (!playback) {
			try {
				playback = createJarvisAudioPlayback({
					onLevel: (level) => {
						outputLevel = level;
						emitLevels();
					},
				});
			} catch {
				// No usable audio output sink (e.g. a headless/output-less host):
				// degrade to transcript-only rather than tearing the session down.
				// Transcript deltas keep flowing through handleServerFrame below.
				playbackUnavailable = true;
				return null;
			}
		}
		return playback;
	};

	const ensureMicrophone = async (): Promise<void> => {
		if (microphone || disposed) {
			return;
		}
		microphone = await startJarvisMicrophoneCapture({
			onChunk: (pcm16) => {
				if (!setupAcknowledged) {
					return;
				}
				sendRaw(buildAudioChunkMessage(encodeBase64(new Uint8Array(pcm16.buffer))));
			},
			onLevel: (level) => {
				inputLevel = level;
				emitLevels();
			},
		});
		microphone.setMuted(micMuted);
	};

	// Capture lifecycle relative to the socket. While the socket is down we suspend
	// outbound capture (no audio is produced for a dead socket); a fresh
	// setupComplete resumes it to the user's mute choice. A terminal failure stops
	// capture entirely so the mic device is released.
	const suspendCapture = () => {
		setupAcknowledged = false;
		microphone?.setMuted(true);
	};

	const resumeCapture = () => {
		microphone?.setMuted(micMuted);
	};

	const stopMicrophone = () => {
		const mic = microphone;
		microphone = null;
		inputLevel = 0;
		void mic?.stop();
	};

	const handleServerFrame = (frameText: string) => {
		for (const event of parseGeminiLiveServerMessage(frameText)) {
			switch (event.kind) {
				case "setupComplete": {
					// A clean (re)connect: reset both retry budgets and resume capture.
					reconnectAttempt = 0;
					fatalRetryCount = 0;
					setupAcknowledged = true;
					setState("connected");
					void ensureMicrophone()
						.then(resumeCapture)
						.catch((error) => {
							errorListeners.emit(error instanceof Error ? error.message : String(error));
						});
					if (options.initialContext) {
						sendRaw(buildClientTextTurnMessage(options.initialContext, false));
					}
					break;
				}
				case "audio": {
					try {
						ensurePlayback()?.enqueue(decodeBase64Pcm16(event.pcm16Base64));
					} catch {
						// A transient playback error must not drop the rest of the frame
						// stream (transcripts, tool calls); skip just this chunk.
					}
					break;
				}
				case "inputTranscript": {
					transcriptListeners.emit({ role: "user", text: event.text, final: false });
					break;
				}
				case "outputTranscript": {
					transcriptListeners.emit({ role: "assistant", text: event.text, final: false });
					break;
				}
				case "turnComplete": {
					transcriptListeners.emit({ role: "assistant", text: "", final: true });
					break;
				}
				case "interrupted": {
					// User barged in: stop speaking immediately and drop queued audio.
					playback?.interrupt();
					outputLevel = 0;
					emitLevels();
					break;
				}
				case "toolCall": {
					for (const call of event.calls) {
						toolCallListeners.emit(call);
					}
					break;
				}
				case "toolCallCancellation": {
					// Handlers run synchronously and fast; nothing in-flight to abort.
					break;
				}
				case "sessionResumptionUpdate": {
					if (event.handle) {
						sessionResumptionHandle = event.handle;
					}
					break;
				}
				case "goAway": {
					// The Live connection is about to hit its cap; reconnect with the
					// stored handle so the conversation continues seamlessly.
					reconnect();
					break;
				}
			}
		}
	};

	const clearReconnectTimer = () => {
		if (reconnectTimer !== null) {
			window.clearTimeout(reconnectTimer);
			reconnectTimer = null;
		}
	};

	const cleanupSocket = () => {
		if (socket) {
			socket.onopen = null;
			socket.onmessage = null;
			socket.onerror = null;
			socket.onclose = null;
			try {
				socket.close();
			} catch {
				// Already closing.
			}
			socket = null;
		}
		suspendCapture();
	};

	// Terminal failure: stop retrying for good, release the mic, and surface an
	// actionable message + the `failed` state so the UI offers a manual retry/reload
	// instead of an endless reconnect that keeps streaming audio to a paid API.
	const failTerminal = (message: string) => {
		if (terminated) {
			return;
		}
		terminated = true;
		clearReconnectTimer();
		cleanupSocket();
		stopMicrophone();
		playback?.interrupt();
		outputLevel = 0;
		emitLevels();
		errorListeners.emit(message);
		setState("failed");
	};

	const scheduleReconnect = () => {
		if (disposed || terminated || reconnectTimer !== null) {
			return;
		}
		if (reconnectAttempt >= MAX_RECONNECT_ATTEMPTS) {
			failTerminal(TERMINAL_RECONNECT_MESSAGE);
			return;
		}
		const delay = Math.min(RECONNECT_MAX_DELAY_MS, RECONNECT_BASE_DELAY_MS * 2 ** reconnectAttempt);
		reconnectAttempt += 1;
		setState("reconnecting");
		reconnectTimer = window.setTimeout(() => {
			reconnectTimer = null;
			openSocket();
		}, delay);
	};

	const reconnect = () => {
		if (disposed || terminated) {
			return;
		}
		cleanupSocket();
		scheduleReconnect();
	};

	const openSocket = () => {
		if (disposed || terminated) {
			return;
		}
		clearReconnectTimer();
		cleanupSocket();
		setState("connecting");
		try {
			socket = new WebSocket(buildLiveSocketUrl(options.workspaceId));
			// Vertex Live sends its frames as BINARY WebSocket frames. Without this,
			// the browser delivers each as a Blob and `String(data)` becomes
			// "[object Blob]", so every server frame (including setupComplete) fails to
			// parse and the session hangs on "connecting". ArrayBuffer lets us decode
			// synchronously in onmessage below. (Node's `ws` masked this — it always
			// hands back a Buffer whose toString() decodes cleanly.)
			socket.binaryType = "arraybuffer";
		} catch (error) {
			errorListeners.emit(error instanceof Error ? error.message : String(error));
			scheduleReconnect();
			return;
		}
		socket.onopen = () => {
			sendRaw(
				buildSetupMessage({
					model: options.session.model,
					voice: options.session.voice,
					systemInstruction: options.systemInstruction,
					tools: options.tools,
					sessionResumptionHandle,
				}),
			);
		};
		socket.onmessage = (messageEvent) => {
			const data: unknown = messageEvent.data;
			if (typeof data === "string") {
				handleServerFrame(data);
			} else if (data instanceof ArrayBuffer) {
				handleServerFrame(new TextDecoder().decode(data));
			} else if (data instanceof Blob) {
				// Defensive: only reached if binaryType somehow isn't "arraybuffer".
				void data.text().then(handleServerFrame);
			}
		};
		socket.onerror = () => {
			// A socket error is always followed by `onclose`; let that handler do the
			// close-code classification (with the proxy-relayed code/reason) and decide
			// resume-vs-terminal. Emitting a generic error here would surface alarming
			// text during an otherwise-benign transparent reconnect.
		};
		socket.onclose = (event) => {
			if (disposed || terminated) {
				return;
			}
			// Socket is down: suspend capture until a fresh setup resumes it.
			suspendCapture();
			if (isFatalCloseCode(event.code)) {
				// Protocol/server error: allow a single retry for a one-off blip, then
				// go terminal rather than storming an unrecoverable session.
				if (fatalRetryCount >= MAX_FATAL_RETRIES) {
					failTerminal(describeFatalClose(event.code, event.reason));
					return;
				}
				fatalRetryCount += 1;
			}
			scheduleReconnect();
		};
	};

	return {
		connect: async () => {
			// Fresh session: clear the terminal/retry budgets so a reused instance
			// reconnects cleanly (the session layer normally builds a new transport).
			disposed = false;
			terminated = false;
			reconnectAttempt = 0;
			fatalRetryCount = 0;
			playbackUnavailable = false;
			openSocket();
		},
		disconnect: async () => {
			disposed = true;
			clearReconnectTimer();
			cleanupSocket();
			const micToStop = microphone;
			const playbackToStop = playback;
			microphone = null;
			playback = null;
			inputLevel = 0;
			outputLevel = 0;
			await micToStop?.stop();
			await playbackToStop?.stop();
			setState("closed");
			toolCallListeners.clear();
			stateListeners.clear();
			levelListeners.clear();
			transcriptListeners.clear();
			errorListeners.clear();
		},
		sendToolResult: (result: JarvisRealtimeToolResult) => {
			sendRaw(buildToolResponseMessage([result]));
		},
		injectContextItem: (text: string, contextOptions) => {
			sendRaw(buildClientTextTurnMessage(text, contextOptions?.requestResponse ?? false));
		},
		requestResponse: () => {
			// Gemini Live resumes on its own after a tool response, so an explicit
			// "respond now" trigger is unnecessary for this provider.
		},
		speakProactive: (text: string) => {
			// A completed client turn prompts Gemini Live to respond immediately, so
			// the proactive narration is spoken without waiting for the user.
			sendRaw(buildClientTextTurnMessage(text, true));
		},
		setMicrophoneMuted: (muted: boolean) => {
			micMuted = muted;
			microphone?.setMuted(muted);
		},
		onToolCall: (handler) => toolCallListeners.subscribe(handler),
		onStateChange: (handler) => stateListeners.subscribe(handler),
		onLevels: (handler) => levelListeners.subscribe(handler),
		onTranscript: (handler) => transcriptListeners.subscribe(handler),
		onError: (handler) => errorListeners.subscribe(handler),
	};
}
