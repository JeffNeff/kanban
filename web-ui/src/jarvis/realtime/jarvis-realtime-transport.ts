// Provider-neutral seam for the Jarvis realtime voice connection. Both the
// primary Gemini Live transport (backend-proxied WebSocket) and the secondary
// OpenAI Realtime transport (browser-direct WebRTC) implement this interface, so
// the widget/session layer never depends on a specific provider's wire protocol.
//
// The model is the "brain": it listens to mic audio, speaks back, and drives the
// board by emitting function-tool calls that the dispatcher runs against existing
// Kanban surfaces. This interface carries audio implicitly (the transport owns
// mic capture + playback) and surfaces only the control/coordination signals the
// rest of Jarvis needs: tool calls, connection state, audio levels, transcripts.
import type { RuntimeJarvisRealtimeProvider } from "@/runtime/types";

/**
 * Lifecycle of a realtime connection, as a small state machine. `failed` is the
 * TERMINAL state: the transport has stopped retrying (reconnect cap exceeded or a
 * fatal close code) and will not recover on its own — the UI must offer a manual
 * retry/reload rather than imply an in-progress reconnect.
 */
export type JarvisRealtimeConnectionState =
	| "idle"
	| "connecting"
	| "connected"
	| "reconnecting"
	| "closed"
	| "error"
	| "failed";

/** A function-tool call emitted by the realtime model. */
export interface JarvisRealtimeToolCall {
	/** Provider-assigned id; echoed back verbatim with the tool result. */
	id: string;
	name: string;
	args: Record<string, unknown>;
}

/** The result of running a tool, returned to the model so it can speak the outcome. */
export interface JarvisRealtimeToolResult {
	id: string;
	name: string;
	/** Arbitrary JSON the model reads; conventionally `{ ok, ... }`. */
	response: Record<string, unknown>;
}

/** Normalized input/output audio levels in [0, 1] for the orb visualizer. */
export interface JarvisRealtimeAudioLevels {
	input: number;
	output: number;
}

/** An incremental transcript fragment (mic transcription or model speech). */
export interface JarvisRealtimeTranscriptDelta {
	role: "user" | "assistant";
	text: string;
	/** True once the turn that produced this text is complete. */
	final: boolean;
}

/** A function declaration advertised to the model at session setup. */
export interface JarvisRealtimeFunctionDeclaration {
	name: string;
	description: string;
	/** JSON-Schema-shaped parameter definition (provider transports adapt as needed). */
	parameters: JarvisRealtimeJsonSchema;
}

/** The JSON-Schema subset both providers accept for function parameters. */
export interface JarvisRealtimeJsonSchema {
	type: "object";
	properties: Record<string, JarvisRealtimeJsonSchemaProperty>;
	required?: string[];
}

export interface JarvisRealtimeJsonSchemaProperty {
	type: "string" | "number" | "integer" | "boolean";
	description?: string;
	enum?: string[];
}

/** The non-secret session descriptor returned by the backend mint. */
export interface JarvisRealtimeSessionDescriptor {
	provider: RuntimeJarvisRealtimeProvider;
	model: string;
	voice: string;
	/** Present only for the secondary openai-realtime provider (ephemeral secret). */
	clientSecret?: string | null;
	expiresAt?: number | null;
}

export type JarvisUnsubscribe = () => void;

/**
 * What every Jarvis realtime transport exposes. Construction-time options
 * (`JarvisRealtimeTransportOptions`) carry the static session config; this
 * interface is the live control surface.
 */
export interface JarvisRealtimeTransport {
	/** Open the connection, capture the mic, and send the Live setup. */
	connect: () => Promise<void>;
	/** Tear down audio + socket. Idempotent. */
	disconnect: () => Promise<void>;
	/** Return a tool result to the model (then call `requestResponse` to make it speak). */
	sendToolResult: (result: JarvisRealtimeToolResult) => void;
	/** Inject a text context item (e.g. a compact board digest) into the conversation. */
	injectContextItem: (text: string, options?: { requestResponse?: boolean }) => void;
	/** Ask the model to produce its next spoken response now. */
	requestResponse: () => void;
	/**
	 * Make Jarvis speak a short proactive announcement out loud (board narration
	 * such as "task X is ready for review"). The text is an instruction to the
	 * model, not user speech; the proactive-narration hook decides when to call it.
	 */
	speakProactive: (text: string) => void;
	/** Mute/unmute the local mic without dropping the session (privacy kill switch). */
	setMicrophoneMuted: (muted: boolean) => void;
	onToolCall: (handler: (call: JarvisRealtimeToolCall) => void) => JarvisUnsubscribe;
	onStateChange: (handler: (state: JarvisRealtimeConnectionState) => void) => JarvisUnsubscribe;
	onLevels: (handler: (levels: JarvisRealtimeAudioLevels) => void) => JarvisUnsubscribe;
	onTranscript: (handler: (delta: JarvisRealtimeTranscriptDelta) => void) => JarvisUnsubscribe;
	onError: (handler: (message: string) => void) => JarvisUnsubscribe;
}

/** Construction-time configuration shared by all transports. */
export interface JarvisRealtimeTransportOptions {
	workspaceId: string | null;
	session: JarvisRealtimeSessionDescriptor;
	/** Persona / behavior instructions for the realtime model. */
	systemInstruction: string;
	/** Tool declarations advertised at setup; calls arrive via `onToolCall`. */
	tools: JarvisRealtimeFunctionDeclaration[];
	/** Optional compact board digest injected right after setup. */
	initialContext?: string;
}
