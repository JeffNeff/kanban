// Wire protocol for the Vertex AI Gemini Live (BidiGenerateContent) session.
// Encapsulates every Live JSON shape — client message builders and server event
// parsing — so `gemini-live-transport.ts` deals in typed events, not raw JSON.
//
// Vertex notes baked in here: messages are camelCase JSON over the socket;
// function-declaration parameter types are UPPERCASE OpenAPI types; the `model`
// field is sent as the bare configured id (the backend proxy rewrites it to the
// `projects/.../models/...` resource path). Input audio is PCM16 16 kHz, output
// audio is PCM16 24 kHz, both base64 inside JSON.
import type {
	JarvisRealtimeFunctionDeclaration,
	JarvisRealtimeJsonSchema,
	JarvisRealtimeToolResult,
} from "./jarvis-realtime-transport";

const INPUT_AUDIO_MIME_TYPE = "audio/pcm;rate=16000";

// ── Client → server message builders ────────────────────────────────────────

export interface GeminiLiveSetupOptions {
	/** Bare model id; the proxy upgrades it to a Vertex resource path. */
	model: string;
	voice: string;
	systemInstruction: string;
	tools: JarvisRealtimeFunctionDeclaration[];
	/** Resumption handle from a prior connection, to continue context across reconnects. */
	sessionResumptionHandle?: string | null;
}

interface GeminiSchema {
	type: string;
	description?: string;
	properties?: Record<string, GeminiSchema>;
	required?: string[];
	enum?: string[];
}

function toGeminiSchema(schema: JarvisRealtimeJsonSchema): GeminiSchema {
	const properties: Record<string, GeminiSchema> = {};
	for (const [name, property] of Object.entries(schema.properties)) {
		properties[name] = {
			type: property.type.toUpperCase(),
			...(property.description ? { description: property.description } : {}),
			...(property.enum ? { enum: property.enum } : {}),
		};
	}
	return {
		type: "OBJECT",
		properties,
		...(schema.required && schema.required.length > 0 ? { required: schema.required } : {}),
	};
}

export function buildSetupMessage(options: GeminiLiveSetupOptions): string {
	const functionDeclarations = options.tools.map((tool) => ({
		name: tool.name,
		description: tool.description,
		parameters: toGeminiSchema(tool.parameters),
	}));
	return JSON.stringify({
		setup: {
			model: options.model,
			generationConfig: {
				responseModalities: ["AUDIO"],
				speechConfig: {
					voiceConfig: {
						prebuiltVoiceConfig: { voiceName: options.voice },
					},
				},
			},
			systemInstruction: {
				parts: [{ text: options.systemInstruction }],
			},
			tools: functionDeclarations.length > 0 ? [{ functionDeclarations }] : [],
			inputAudioTranscription: {},
			outputAudioTranscription: {},
			realtimeInputConfig: {
				automaticActivityDetection: {},
			},
			sessionResumption: options.sessionResumptionHandle ? { handle: options.sessionResumptionHandle } : {},
			contextWindowCompression: {
				slidingWindow: {},
			},
		},
	});
}

export function buildAudioChunkMessage(base64Pcm16: string): string {
	return JSON.stringify({
		realtimeInput: {
			mediaChunks: [{ mimeType: INPUT_AUDIO_MIME_TYPE, data: base64Pcm16 }],
		},
	});
}

export function buildClientTextTurnMessage(text: string, turnComplete: boolean): string {
	return JSON.stringify({
		clientContent: {
			turns: [{ role: "user", parts: [{ text }] }],
			turnComplete,
		},
	});
}

export function buildToolResponseMessage(results: JarvisRealtimeToolResult[]): string {
	return JSON.stringify({
		toolResponse: {
			// Do NOT send `id` here. Vertex's Live FunctionResponse has no `id` field
			// and rejects the entire frame with close 1007 ("Unknown name 'id' ...
			// Cannot find field"), which tore the session down right after every tool
			// call (the widget showed "Reconnecting…"). Vertex correlates responses to
			// calls by name + turn order, so name + response is sufficient.
			functionResponses: results.map((result) => ({
				name: result.name,
				response: result.response,
			})),
		},
	});
}

// ── Server → client event parsing ───────────────────────────────────────────

export type GeminiLiveServerEvent =
	| { kind: "setupComplete" }
	| { kind: "audio"; pcm16Base64: string }
	| { kind: "inputTranscript"; text: string }
	| { kind: "outputTranscript"; text: string }
	| { kind: "turnComplete" }
	| { kind: "interrupted" }
	| { kind: "toolCall"; calls: GeminiLiveFunctionCall[] }
	| { kind: "toolCallCancellation"; ids: string[] }
	| { kind: "goAway"; timeLeftMs: number | null }
	| { kind: "sessionResumptionUpdate"; handle: string | null; resumable: boolean };

export interface GeminiLiveFunctionCall {
	id: string;
	name: string;
	args: Record<string, unknown>;
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string | null {
	return typeof value === "string" ? value : null;
}

function parseDurationToMs(value: unknown): number | null {
	// Durations arrive as a string like "5s" or "1.5s".
	const text = asString(value);
	if (!text) {
		return null;
	}
	const match = text.match(/^([\d.]+)s$/);
	if (!match) {
		return null;
	}
	const seconds = Number.parseFloat(match[1] ?? "");
	return Number.isFinite(seconds) ? Math.round(seconds * 1000) : null;
}

function parseServerContent(serverContent: Record<string, unknown>, events: GeminiLiveServerEvent[]): void {
	const modelTurn = asRecord(serverContent.modelTurn);
	if (modelTurn && Array.isArray(modelTurn.parts)) {
		for (const rawPart of modelTurn.parts) {
			const part = asRecord(rawPart);
			const inlineData = part && asRecord(part.inlineData);
			const data = inlineData && asString(inlineData.data);
			if (data) {
				events.push({ kind: "audio", pcm16Base64: data });
			}
		}
	}
	const inputTranscription = asRecord(serverContent.inputTranscription);
	const inputText = inputTranscription && asString(inputTranscription.text);
	if (inputText) {
		events.push({ kind: "inputTranscript", text: inputText });
	}
	const outputTranscription = asRecord(serverContent.outputTranscription);
	const outputText = outputTranscription && asString(outputTranscription.text);
	if (outputText) {
		events.push({ kind: "outputTranscript", text: outputText });
	}
	if (serverContent.interrupted === true) {
		events.push({ kind: "interrupted" });
	}
	if (serverContent.turnComplete === true) {
		events.push({ kind: "turnComplete" });
	}
}

function parseToolCall(toolCall: Record<string, unknown>, events: GeminiLiveServerEvent[]): void {
	if (!Array.isArray(toolCall.functionCalls)) {
		return;
	}
	const calls: GeminiLiveFunctionCall[] = [];
	for (const rawCall of toolCall.functionCalls) {
		const call = asRecord(rawCall);
		const name = call && asString(call.name);
		if (!call || !name) {
			continue;
		}
		calls.push({
			id: asString(call.id) ?? name,
			name,
			args: asRecord(call.args) ?? {},
		});
	}
	if (calls.length > 0) {
		events.push({ kind: "toolCall", calls });
	}
}

/** Parse one server frame into zero or more normalized events. */
export function parseGeminiLiveServerMessage(frameText: string): GeminiLiveServerEvent[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(frameText);
	} catch {
		return [];
	}
	const message = asRecord(parsed);
	if (!message) {
		return [];
	}
	const events: GeminiLiveServerEvent[] = [];

	if ("setupComplete" in message) {
		events.push({ kind: "setupComplete" });
	}
	const serverContent = asRecord(message.serverContent);
	if (serverContent) {
		parseServerContent(serverContent, events);
	}
	const toolCall = asRecord(message.toolCall);
	if (toolCall) {
		parseToolCall(toolCall, events);
	}
	const toolCallCancellation = asRecord(message.toolCallCancellation);
	if (toolCallCancellation && Array.isArray(toolCallCancellation.ids)) {
		const ids = toolCallCancellation.ids.filter((id): id is string => typeof id === "string");
		events.push({ kind: "toolCallCancellation", ids });
	}
	const goAway = asRecord(message.goAway);
	if (goAway) {
		events.push({ kind: "goAway", timeLeftMs: parseDurationToMs(goAway.timeLeft) });
	}
	const sessionResumptionUpdate = asRecord(message.sessionResumptionUpdate);
	if (sessionResumptionUpdate) {
		events.push({
			kind: "sessionResumptionUpdate",
			handle: asString(sessionResumptionUpdate.newHandle),
			resumable: sessionResumptionUpdate.resumable === true,
		});
	}

	return events;
}
