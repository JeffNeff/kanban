import { describe, expect, it } from "vitest";

import {
	buildAudioChunkMessage,
	buildSetupMessage,
	buildToolResponseMessage,
	parseGeminiLiveServerMessage,
} from "./gemini-live-protocol";
import type { JarvisRealtimeFunctionDeclaration } from "./jarvis-realtime-transport";

const TOOL: JarvisRealtimeFunctionDeclaration = {
	name: "start_task",
	description: "Start a task",
	parameters: {
		type: "object",
		properties: { taskId: { type: "string", description: "The task" } },
		required: ["taskId"],
	},
};

describe("gemini-live-protocol", () => {
	it("builds a setup message with audio modality, voice, tools, and transcription", () => {
		const setup = JSON.parse(
			buildSetupMessage({
				model: "gemini-live-2.5-flash",
				voice: "Puck",
				systemInstruction: "Be Jarvis.",
				tools: [TOOL],
			}),
		);
		expect(setup.setup.model).toBe("gemini-live-2.5-flash");
		expect(setup.setup.generationConfig.responseModalities).toEqual(["AUDIO"]);
		expect(setup.setup.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe("Puck");
		expect(setup.setup.systemInstruction.parts[0].text).toBe("Be Jarvis.");
		// Function-declaration parameter types are UPPERCASE on Vertex.
		const declaration = setup.setup.tools[0].functionDeclarations[0];
		expect(declaration.name).toBe("start_task");
		expect(declaration.parameters.type).toBe("OBJECT");
		expect(declaration.parameters.properties.taskId.type).toBe("STRING");
		expect(declaration.parameters.required).toEqual(["taskId"]);
		expect(setup.setup.inputAudioTranscription).toEqual({});
		expect(setup.setup.outputAudioTranscription).toEqual({});
	});

	it("includes a resumption handle when reconnecting", () => {
		const setup = JSON.parse(
			buildSetupMessage({
				model: "m",
				voice: "Puck",
				systemInstruction: "x",
				tools: [],
				sessionResumptionHandle: "handle-123",
			}),
		);
		expect(setup.setup.sessionResumption).toEqual({ handle: "handle-123" });
	});

	it("builds audio + tool-response frames", () => {
		expect(JSON.parse(buildAudioChunkMessage("AAAA"))).toEqual({
			realtimeInput: { mediaChunks: [{ mimeType: "audio/pcm;rate=16000", data: "AAAA" }] },
		});
		expect(JSON.parse(buildToolResponseMessage([{ id: "c1", name: "start_task", response: { ok: true } }]))).toEqual({
			// Vertex's Live FunctionResponse has no `id` field; we send only name + response.
			toolResponse: { functionResponses: [{ name: "start_task", response: { ok: true } }] },
		});
	});

	it("omits the `id` from tool responses even when the caller supplies one (Vertex rejects it with close 1007)", () => {
		// Regression for the shipped bug: forwarding the call `id` on the FunctionResponse
		// made Vertex close the whole session with 1007 ("Unknown name 'id' ... Cannot
		// find field") right after every tool call. Vertex correlates by name + turn order.
		const frame = buildToolResponseMessage([{ id: "call-123", name: "list_tasks", response: { ok: true } }]);
		const parsed = JSON.parse(frame);
		expect(parsed.toolResponse.functionResponses[0]).not.toHaveProperty("id");
		expect(Object.keys(parsed.toolResponse.functionResponses[0]).sort()).toEqual(["name", "response"]);
		// And it must not leak in verbatim anywhere in the serialized frame.
		expect(frame).not.toContain("call-123");
	});

	it("parses audio, transcripts, and turn lifecycle from serverContent", () => {
		const events = parseGeminiLiveServerMessage(
			JSON.stringify({
				serverContent: {
					modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: "QUJD" } }] },
					outputTranscription: { text: "Three in review." },
					turnComplete: true,
				},
			}),
		);
		expect(events).toContainEqual({ kind: "audio", pcm16Base64: "QUJD" });
		expect(events).toContainEqual({ kind: "outputTranscript", text: "Three in review." });
		expect(events).toContainEqual({ kind: "turnComplete" });
	});

	it("parses a tool call with id, name, and args", () => {
		const events = parseGeminiLiveServerMessage(
			JSON.stringify({
				toolCall: { functionCalls: [{ id: "fc1", name: "mark_task_done", args: { taskId: "t1" } }] },
			}),
		);
		expect(events).toEqual([
			{ kind: "toolCall", calls: [{ id: "fc1", name: "mark_task_done", args: { taskId: "t1" } }] },
		]);
	});

	it("parses setupComplete, goAway duration, and session resumption updates", () => {
		expect(parseGeminiLiveServerMessage(JSON.stringify({ setupComplete: {} }))).toEqual([{ kind: "setupComplete" }]);
		expect(parseGeminiLiveServerMessage(JSON.stringify({ goAway: { timeLeft: "5s" } }))).toEqual([
			{ kind: "goAway", timeLeftMs: 5000 },
		]);
		expect(
			parseGeminiLiveServerMessage(
				JSON.stringify({ sessionResumptionUpdate: { newHandle: "h1", resumable: true } }),
			),
		).toEqual([{ kind: "sessionResumptionUpdate", handle: "h1", resumable: true }]);
	});

	it("ignores unparseable frames", () => {
		expect(parseGeminiLiveServerMessage("not json")).toEqual([]);
	});
});
