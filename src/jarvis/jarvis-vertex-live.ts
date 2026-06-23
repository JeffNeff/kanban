// Vertex AI Gemini Live (BidiGenerateContent) endpoint helpers, shared by the
// backend Live WebSocket proxy. Kept dependency-free and pure so the URL/region
// derivation can be unit-tested without opening a socket.
//
// Vertex specifics that differ from the AI-Studio Live API (and trip up most
// blog posts):
//   - Host is regional: `{region}-aiplatform.googleapis.com` — the `global`
//     location is NOT supported for Live, so a concrete region is required.
//   - Auth is an OAuth2 Bearer header (no `?key=`), attached server-side only.
//   - `setup.model` must be a fully-qualified resource path
//     (`projects/{project}/locations/{region}/publishers/google/models/{model}`),
//     not a bare model id.

/** Default Vertex region for Live; `us-central1` is the universally available one. */
export const JARVIS_VERTEX_DEFAULT_REGION = "us-central1";

const VERTEX_REGION_ENV = "JARVIS_VERTEX_REGION";

/** Service path for the v1 bidirectional Live endpoint on Vertex. */
const VERTEX_LIVE_SERVICE_PATH = "/ws/google.cloud.aiplatform.v1.LlmBidiService/BidiGenerateContent";

/**
 * Resolve the Vertex region for a Live session.
 *
 * Resolution order (highest precedence first):
 *   1. `configRegion` — the per-install `jarvisVertexRegion` setting, threaded
 *      through from the runtime config / live session config.
 *   2. `JARVIS_VERTEX_REGION` env var.
 *   3. `us-central1` default.
 *
 * Blank/whitespace-only values at any level fall through to the next.
 */
export function resolveVertexRegion(configRegion?: string | null): string {
	const fromConfig = configRegion?.trim();
	if (fromConfig && fromConfig.length > 0) {
		return fromConfig;
	}
	const fromEnv = process.env[VERTEX_REGION_ENV]?.trim();
	return fromEnv && fromEnv.length > 0 ? fromEnv : JARVIS_VERTEX_DEFAULT_REGION;
}

/** Build the regional Vertex Live WebSocket URL the proxy connects to upstream. */
export function buildVertexLiveWebSocketUrl(region: string): string {
	return `wss://${region}-aiplatform.googleapis.com${VERTEX_LIVE_SERVICE_PATH}`;
}

/**
 * Build the fully-qualified model resource path required in the Live `setup`
 * message on Vertex. A value that is already a resource path is returned as-is
 * so the caller can pass either form safely.
 */
export function buildVertexModelResourcePath(input: { projectId: string; region: string; model: string }): string {
	if (input.model.startsWith("projects/")) {
		return input.model;
	}
	return `projects/${input.projectId}/locations/${input.region}/publishers/google/models/${input.model}`;
}

/**
 * Rewrite a client `setup` frame so its `model` is the Vertex resource path.
 * The browser sends the bare configured model id (it does not know the GCP
 * project/region, which stay server-side); the proxy upgrades it in place.
 * Non-setup frames, or unparseable frames, are returned unchanged.
 */
export function rewriteSetupModelToResourcePath(
	frameText: string,
	context: { projectId: string; region: string },
): string {
	let parsed: unknown;
	try {
		parsed = JSON.parse(frameText);
	} catch {
		return frameText;
	}
	if (!parsed || typeof parsed !== "object") {
		return frameText;
	}
	const setup = (parsed as { setup?: unknown }).setup;
	if (!setup || typeof setup !== "object") {
		return frameText;
	}
	const model = (setup as { model?: unknown }).model;
	if (typeof model !== "string" || model.length === 0) {
		return frameText;
	}
	(setup as { model: string }).model = buildVertexModelResourcePath({
		projectId: context.projectId,
		region: context.region,
		model,
	});
	return JSON.stringify(parsed);
}
