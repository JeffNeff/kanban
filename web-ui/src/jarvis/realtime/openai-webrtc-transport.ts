// SECONDARY Jarvis transport: OpenAI Realtime over browser-direct WebRTC. Behind
// the same `JarvisRealtimeTransport` seam as the primary Gemini Live transport.
//
// ⚠️ EXPERIMENTAL / UNTESTED: this transport is implemented but has NOT been
// verified against the live OpenAI Realtime API. The settings UI labels the
// provider "(experimental)". Keep it (do not remove) but treat behavior here as
// unproven until exercised end-to-end against the real service. The verified
// path is the primary Gemini Live transport.
//
// Unlike the Gemini path (which proxies through the Kanban backend), OpenAI's
// Realtime API is designed for a browser-direct WebRTC handshake authorized by a
// short-lived ephemeral `client_secret` (minted server-side and passed in via the
// session descriptor — it is NOT the account API key). Audio rides the peer
// connection's media tracks; control events ride the `oai-events` data channel.
import { createListenerSet } from "./jarvis-listener-set";
import type {
	JarvisRealtimeAudioLevels,
	JarvisRealtimeConnectionState,
	JarvisRealtimeFunctionDeclaration,
	JarvisRealtimeToolCall,
	JarvisRealtimeToolResult,
	JarvisRealtimeTranscriptDelta,
	JarvisRealtimeTransport,
	JarvisRealtimeTransportOptions,
} from "./jarvis-realtime-transport";

const OPENAI_REALTIME_URL = "https://api.openai.com/v1/realtime";
const LEVEL_SAMPLE_INTERVAL_MS = 100;

function toOpenAiTool(tool: JarvisRealtimeFunctionDeclaration): Record<string, unknown> {
	// OpenAI Realtime accepts standard JSON Schema (lowercase types) directly.
	return {
		type: "function",
		name: tool.name,
		description: tool.description,
		parameters: tool.parameters,
	};
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function computeStreamLevel(analyser: AnalyserNode, scratch: Float32Array<ArrayBuffer>): number {
	analyser.getFloatTimeDomainData(scratch);
	let sumSquares = 0;
	for (let i = 0; i < scratch.length; i += 1) {
		const value = scratch[i] ?? 0;
		sumSquares += value * value;
	}
	return Math.min(1, Math.sqrt(sumSquares / scratch.length) * 3);
}

export function createOpenAiWebrtcTransport(options: JarvisRealtimeTransportOptions): JarvisRealtimeTransport {
	const toolCallListeners = createListenerSet<JarvisRealtimeToolCall>();
	const stateListeners = createListenerSet<JarvisRealtimeConnectionState>();
	const levelListeners = createListenerSet<JarvisRealtimeAudioLevels>();
	const transcriptListeners = createListenerSet<JarvisRealtimeTranscriptDelta>();
	const errorListeners = createListenerSet<string>();

	let peerConnection: RTCPeerConnection | null = null;
	let dataChannel: RTCDataChannel | null = null;
	let microphoneStream: MediaStream | null = null;
	let remoteAudioElement: HTMLAudioElement | null = null;
	let levelContext: AudioContext | null = null;
	let levelTimer: number | null = null;
	let disposed = false;
	let inputLevel = 0;
	let outputLevel = 0;

	const sendEvent = (event: Record<string, unknown>) => {
		if (dataChannel && dataChannel.readyState === "open") {
			dataChannel.send(JSON.stringify(event));
		}
	};

	const emitLevels = () => {
		levelListeners.emit({ input: inputLevel, output: outputLevel });
	};

	const configureSession = () => {
		sendEvent({
			type: "session.update",
			session: {
				instructions: options.systemInstruction,
				voice: options.session.voice,
				modalities: ["audio", "text"],
				input_audio_transcription: { model: "whisper-1" },
				turn_detection: { type: "server_vad" },
				tools: options.tools.map(toOpenAiTool),
			},
		});
		if (options.initialContext) {
			sendEvent({
				type: "conversation.item.create",
				item: {
					type: "message",
					role: "user",
					content: [{ type: "input_text", text: options.initialContext }],
				},
			});
		}
	};

	const handleEvent = (raw: string) => {
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch {
			return;
		}
		const message = asRecord(parsed);
		const type = message && typeof message.type === "string" ? message.type : null;
		if (!message || !type) {
			return;
		}
		switch (type) {
			case "response.function_call_arguments.done": {
				const name = typeof message.name === "string" ? message.name : null;
				const callId = typeof message.call_id === "string" ? message.call_id : null;
				if (!name || !callId) {
					break;
				}
				let args: Record<string, unknown> = {};
				if (typeof message.arguments === "string" && message.arguments.length > 0) {
					try {
						args = (JSON.parse(message.arguments) as Record<string, unknown>) ?? {};
					} catch {
						args = {};
					}
				}
				toolCallListeners.emit({ id: callId, name, args });
				break;
			}
			case "response.audio_transcript.delta": {
				if (typeof message.delta === "string") {
					transcriptListeners.emit({ role: "assistant", text: message.delta, final: false });
				}
				break;
			}
			case "response.audio_transcript.done": {
				transcriptListeners.emit({ role: "assistant", text: "", final: true });
				break;
			}
			case "conversation.item.input_audio_transcription.completed": {
				if (typeof message.transcript === "string") {
					transcriptListeners.emit({ role: "user", text: message.transcript, final: true });
				}
				break;
			}
			case "error": {
				const errorRecord = asRecord(message.error);
				const errorMessage =
					errorRecord && typeof errorRecord.message === "string" ? errorRecord.message : "OpenAI realtime error.";
				errorListeners.emit(errorMessage);
				break;
			}
		}
	};

	const startLevelMetering = (remoteStream: MediaStream) => {
		if (!microphoneStream) {
			return;
		}
		levelContext = new AudioContext();
		const inputAnalyser = levelContext.createAnalyser();
		inputAnalyser.fftSize = 512;
		levelContext.createMediaStreamSource(microphoneStream).connect(inputAnalyser);
		const outputAnalyser = levelContext.createAnalyser();
		outputAnalyser.fftSize = 512;
		levelContext.createMediaStreamSource(remoteStream).connect(outputAnalyser);
		const scratch = new Float32Array(inputAnalyser.fftSize);
		levelTimer = window.setInterval(() => {
			inputLevel = computeStreamLevel(inputAnalyser, scratch);
			outputLevel = computeStreamLevel(outputAnalyser, scratch);
			emitLevels();
		}, LEVEL_SAMPLE_INTERVAL_MS);
	};

	const teardown = async () => {
		if (levelTimer !== null) {
			window.clearInterval(levelTimer);
			levelTimer = null;
		}
		if (levelContext) {
			await levelContext.close().catch(() => undefined);
			levelContext = null;
		}
		if (dataChannel) {
			dataChannel.onmessage = null;
			dataChannel.onopen = null;
			try {
				dataChannel.close();
			} catch {
				// Already closing.
			}
			dataChannel = null;
		}
		if (peerConnection) {
			peerConnection.onconnectionstatechange = null;
			peerConnection.ontrack = null;
			try {
				peerConnection.close();
			} catch {
				// Already closing.
			}
			peerConnection = null;
		}
		if (microphoneStream) {
			for (const track of microphoneStream.getTracks()) {
				track.stop();
			}
			microphoneStream = null;
		}
		if (remoteAudioElement) {
			remoteAudioElement.srcObject = null;
			remoteAudioElement.remove();
			remoteAudioElement = null;
		}
		inputLevel = 0;
		outputLevel = 0;
	};

	const connect = async () => {
		const clientSecret = options.session.clientSecret;
		if (!clientSecret) {
			throw new Error("OpenAI realtime session is missing an ephemeral client secret.");
		}
		setStateConnecting();
		const pc = new RTCPeerConnection();
		peerConnection = pc;

		remoteAudioElement = document.createElement("audio");
		remoteAudioElement.autoplay = true;
		remoteAudioElement.style.display = "none";
		document.body.appendChild(remoteAudioElement);
		pc.ontrack = (trackEvent) => {
			const [remoteStream] = trackEvent.streams;
			if (remoteStream && remoteAudioElement) {
				remoteAudioElement.srcObject = remoteStream;
				startLevelMetering(remoteStream);
			}
		};
		pc.onconnectionstatechange = () => {
			if (disposed) {
				return;
			}
			if (pc.connectionState === "connected") {
				stateListeners.emit("connected");
			} else if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
				stateListeners.emit("error");
				errorListeners.emit("OpenAI realtime peer connection lost.");
			}
		};

		microphoneStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
		for (const track of microphoneStream.getTracks()) {
			pc.addTrack(track, microphoneStream);
		}

		const channel = pc.createDataChannel("oai-events");
		dataChannel = channel;
		channel.onopen = () => {
			configureSession();
		};
		channel.onmessage = (messageEvent) => {
			handleEvent(String(messageEvent.data));
		};

		const offer = await pc.createOffer();
		await pc.setLocalDescription(offer);

		const response = await fetch(`${OPENAI_REALTIME_URL}?model=${encodeURIComponent(options.session.model)}`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${clientSecret}`,
				"Content-Type": "application/sdp",
			},
			body: offer.sdp ?? "",
		});
		if (!response.ok) {
			throw new Error(`OpenAI realtime handshake failed (${response.status}).`);
		}
		const answerSdp = await response.text();
		await pc.setRemoteDescription({ type: "answer", sdp: answerSdp });
	};

	const setStateConnecting = () => {
		stateListeners.emit("connecting");
	};

	return {
		connect: async () => {
			disposed = false;
			try {
				await connect();
			} catch (error) {
				await teardown();
				const message = error instanceof Error ? error.message : String(error);
				errorListeners.emit(message);
				stateListeners.emit("error");
				throw error;
			}
		},
		disconnect: async () => {
			disposed = true;
			await teardown();
			stateListeners.emit("closed");
			toolCallListeners.clear();
			stateListeners.clear();
			levelListeners.clear();
			transcriptListeners.clear();
			errorListeners.clear();
		},
		sendToolResult: (result: JarvisRealtimeToolResult) => {
			sendEvent({
				type: "conversation.item.create",
				item: {
					type: "function_call_output",
					call_id: result.id,
					output: JSON.stringify(result.response),
				},
			});
		},
		injectContextItem: (text: string, contextOptions) => {
			sendEvent({
				type: "conversation.item.create",
				item: {
					type: "message",
					role: "user",
					content: [{ type: "input_text", text }],
				},
			});
			if (contextOptions?.requestResponse) {
				sendEvent({ type: "response.create" });
			}
		},
		requestResponse: () => {
			sendEvent({ type: "response.create" });
		},
		speakProactive: (text: string) => {
			sendEvent({
				type: "conversation.item.create",
				item: {
					type: "message",
					role: "user",
					content: [{ type: "input_text", text }],
				},
			});
			sendEvent({ type: "response.create" });
		},
		setMicrophoneMuted: (muted: boolean) => {
			if (!microphoneStream) {
				return;
			}
			for (const track of microphoneStream.getAudioTracks()) {
				track.enabled = !muted;
			}
		},
		onToolCall: (handler) => toolCallListeners.subscribe(handler),
		onStateChange: (handler) => stateListeners.subscribe(handler),
		onLevels: (handler) => levelListeners.subscribe(handler),
		onTranscript: (handler) => transcriptListeners.subscribe(handler),
		onError: (handler) => errorListeners.subscribe(handler),
	};
}
