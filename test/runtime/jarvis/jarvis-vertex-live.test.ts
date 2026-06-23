import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
	buildVertexLiveWebSocketUrl,
	buildVertexModelResourcePath,
	JARVIS_VERTEX_DEFAULT_REGION,
	resolveVertexRegion,
	rewriteSetupModelToResourcePath,
} from "../../../src/jarvis/jarvis-vertex-live";

describe("jarvis-vertex-live", () => {
	const originalRegion = process.env.JARVIS_VERTEX_REGION;

	beforeEach(() => {
		delete process.env.JARVIS_VERTEX_REGION;
	});

	afterEach(() => {
		if (originalRegion === undefined) {
			delete process.env.JARVIS_VERTEX_REGION;
		} else {
			process.env.JARVIS_VERTEX_REGION = originalRegion;
		}
	});

	it("builds the regional Live websocket url (no global endpoint)", () => {
		expect(buildVertexLiveWebSocketUrl("us-central1")).toBe(
			"wss://us-central1-aiplatform.googleapis.com/ws/google.cloud.aiplatform.v1.LlmBidiService/BidiGenerateContent",
		);
	});

	it("resolves region from env, defaulting to us-central1", () => {
		expect(resolveVertexRegion()).toBe(JARVIS_VERTEX_DEFAULT_REGION);
		process.env.JARVIS_VERTEX_REGION = "europe-west4";
		expect(resolveVertexRegion()).toBe("europe-west4");
	});

	it("prefers the config region over env and default (config > env > default)", () => {
		// No config, no env → default.
		expect(resolveVertexRegion()).toBe(JARVIS_VERTEX_DEFAULT_REGION);
		expect(resolveVertexRegion("")).toBe(JARVIS_VERTEX_DEFAULT_REGION);
		expect(resolveVertexRegion("   ")).toBe(JARVIS_VERTEX_DEFAULT_REGION);

		// Env set, no config → env wins over default.
		process.env.JARVIS_VERTEX_REGION = "europe-west4";
		expect(resolveVertexRegion()).toBe("europe-west4");
		expect(resolveVertexRegion("  ")).toBe("europe-west4");

		// Config set → config wins over both env and default, and is trimmed.
		expect(resolveVertexRegion("asia-northeast1")).toBe("asia-northeast1");
		expect(resolveVertexRegion("  us-east4  ")).toBe("us-east4");

		// Config wins even with no env present.
		delete process.env.JARVIS_VERTEX_REGION;
		expect(resolveVertexRegion("us-west1")).toBe("us-west1");
	});

	it("builds a fully-qualified model resource path", () => {
		expect(
			buildVertexModelResourcePath({
				projectId: "bermuda-office",
				region: "us-central1",
				model: "gemini-live-2.5-flash-native-audio",
			}),
		).toBe(
			"projects/bermuda-office/locations/us-central1/publishers/google/models/gemini-live-2.5-flash-native-audio",
		);
	});

	it("leaves an already-qualified model path untouched", () => {
		const resourcePath = "projects/p/locations/us-central1/publishers/google/models/m";
		expect(buildVertexModelResourcePath({ projectId: "other", region: "us-east1", model: resourcePath })).toBe(
			resourcePath,
		);
	});

	it("rewrites setup.model to the Vertex resource path", () => {
		const frame = JSON.stringify({ setup: { model: "gemini-live-2.5-flash", generationConfig: {} } });
		const rewritten = rewriteSetupModelToResourcePath(frame, { projectId: "proj", region: "us-central1" });
		expect(JSON.parse(rewritten)).toEqual({
			setup: {
				model: "projects/proj/locations/us-central1/publishers/google/models/gemini-live-2.5-flash",
				generationConfig: {},
			},
		});
	});

	it("passes through non-setup and unparseable frames unchanged", () => {
		const realtimeInput = JSON.stringify({ realtimeInput: { mediaChunks: [] } });
		expect(rewriteSetupModelToResourcePath(realtimeInput, { projectId: "p", region: "r" })).toBe(realtimeInput);
		expect(rewriteSetupModelToResourcePath("not json", { projectId: "p", region: "r" })).toBe("not json");
	});
});
