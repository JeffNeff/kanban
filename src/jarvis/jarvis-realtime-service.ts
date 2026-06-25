// Mints the short-lived realtime access token for a Jarvis voice session.
//
// PRIMARY (gemini-live): reads the stored Vertex service-account JSON (entered in
// Settings, never a host file) and mints a short-lived OAuth2 access token (scope
// cloud-platform) using google-auth-library inline `credentials`. This token is
// broadly scoped, so it is consumed ONLY by the backend Live WebSocket proxy
// (built in the realtime task) and is NEVER returned to the browser. The tRPC
// layer maps the result through runtimeJarvisRealtimeSessionResponseSchema, which
// intentionally omits the token.
//
// SECONDARY (openai-realtime): a clearly-marked branch behind the same seam that
// exchanges the stored API key for an OpenAI ephemeral client secret via fetch.
//
// Enforcement: jarvisEnabled gate + a per-workspace mint rate limit (modeled on
// the passcode-manager limiter shape). Secrets and audio are never logged.

import type { JWTInput } from "google-auth-library";
import { GoogleAuth } from "google-auth-library";
import type { RuntimeJarvisRealtimeProvider } from "../core/api-contract";
import type { JarvisCredentialService } from "./jarvis-credential-service";

/** Vertex AI OAuth2 scope required to open a Live bidirectional session. */
export const JARVIS_VERTEX_OAUTH_SCOPE = "https://www.googleapis.com/auth/cloud-platform";

const OPENAI_REALTIME_SESSIONS_URL = "https://api.openai.com/v1/realtime/sessions";

const DEFAULT_MINT_RATE_LIMIT_MAX = 30;
const DEFAULT_MINT_RATE_LIMIT_WINDOW_MS = 60_000;

// Non-secret realtime settings the mint needs, supplied by the caller from the
// runtime config so the service never reaches back into config storage itself.
export interface JarvisRealtimeConfig {
	jarvisEnabled: boolean;
	provider: RuntimeJarvisRealtimeProvider;
	model: string;
	voice: string;
}

export interface JarvisRealtimeMintRequest {
	workspaceId: string;
	config: JarvisRealtimeConfig;
}

interface JarvisRealtimeMintBase {
	provider: RuntimeJarvisRealtimeProvider;
	model: string;
	voice: string;
}

// Internal, server-only result. `token` is held for the backend proxy and is
// stripped before the response ever crosses the tRPC boundary.
export type JarvisRealtimeMintResult =
	| (JarvisRealtimeMintBase & { ok: true; token: string; expiresAt: number | null })
	| (JarvisRealtimeMintBase & { ok: false; error: string });

// Browser-facing session descriptor. For gemini-live this is pure non-secret
// metadata (the backend Live proxy is the SINGLE minter of the Vertex token, so
// the browser never mints one). For openai-realtime it carries the ephemeral
// `client_secret` the browser-direct WebRTC handshake needs.
export type JarvisRealtimeDescribeResult =
	| (JarvisRealtimeMintBase & { ok: true; clientSecret: string | null; expiresAt: number | null })
	| (JarvisRealtimeMintBase & { ok: false; error: string });

export interface JarvisVertexAccessToken {
	token: string;
	expiresAt: number | null;
}

// Seam over google-auth-library so unit tests can mint without network/ADC.
export interface JarvisVertexAuthClient {
	mintAccessToken(): Promise<JarvisVertexAccessToken>;
}

export type JarvisVertexAuthClientFactory = (input: {
	credentialsJson: string;
	scopes: string;
}) => JarvisVertexAuthClient;

export interface CreateJarvisRealtimeServiceOptions {
	credentialService: JarvisCredentialService;
	createVertexAuthClient?: JarvisVertexAuthClientFactory;
	fetchImpl?: typeof fetch;
	now?: () => number;
	maxMintsPerWindow?: number;
	rateLimitWindowMs?: number;
}

export interface JarvisRealtimeService {
	/**
	 * Mint a provider access token. For gemini-live this is the broadly-scoped
	 * Vertex OAuth token consumed ONLY by the backend Live proxy; for
	 * openai-realtime it is the ephemeral client secret. Rate-limited per call.
	 */
	mintRealtimeToken(request: JarvisRealtimeMintRequest): Promise<JarvisRealtimeMintResult>;
	/**
	 * Describe a session for the browser. gemini-live returns non-secret metadata
	 * WITHOUT minting (the proxy is the single minter), halving rate-limit
	 * pressure; openai-realtime mints and returns the ephemeral client secret.
	 */
	describeRealtimeSession(request: JarvisRealtimeMintRequest): Promise<JarvisRealtimeDescribeResult>;
	resetRateLimit(workspaceId?: string): void;
}

const defaultVertexAuthClientFactory: JarvisVertexAuthClientFactory = ({ credentialsJson, scopes }) => {
	const auth = new GoogleAuth({ credentials: JSON.parse(credentialsJson) as JWTInput, scopes });
	return {
		mintAccessToken: async (): Promise<JarvisVertexAccessToken> => {
			const client = await auth.getClient();
			const accessTokenResponse = await client.getAccessToken();
			const token = accessTokenResponse.token;
			if (!token) {
				throw new Error("Vertex authentication returned an empty access token.");
			}
			const expiry = client.credentials.expiry_date;
			return {
				token,
				expiresAt: typeof expiry === "number" ? expiry : null,
			};
		},
	};
};

interface MintRateLimitEntry {
	windowStartedAt: number;
	count: number;
}

function createMintRateLimiter(options: { now: () => number; max: number; windowMs: number }) {
	const byWorkspace = new Map<string, MintRateLimitEntry>();

	const currentEntry = (workspaceId: string, timestamp: number): MintRateLimitEntry => {
		const existing = byWorkspace.get(workspaceId);
		if (!existing || timestamp - existing.windowStartedAt >= options.windowMs) {
			const fresh: MintRateLimitEntry = { windowStartedAt: timestamp, count: 0 };
			byWorkspace.set(workspaceId, fresh);
			return fresh;
		}
		return existing;
	};

	return {
		check(workspaceId: string): { allowed: boolean; retryAtMs: number | null } {
			const entry = currentEntry(workspaceId, options.now());
			if (entry.count >= options.max) {
				return { allowed: false, retryAtMs: entry.windowStartedAt + options.windowMs };
			}
			return { allowed: true, retryAtMs: null };
		},
		record(workspaceId: string): void {
			currentEntry(workspaceId, options.now()).count += 1;
		},
		reset(workspaceId?: string): void {
			if (workspaceId === undefined) {
				byWorkspace.clear();
			} else {
				byWorkspace.delete(workspaceId);
			}
		},
	};
}

function toErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function createJarvisRealtimeService(options: CreateJarvisRealtimeServiceOptions): JarvisRealtimeService {
	const { credentialService } = options;
	const createVertexAuthClient = options.createVertexAuthClient ?? defaultVertexAuthClientFactory;
	const fetchImpl = options.fetchImpl ?? fetch;
	const now = options.now ?? Date.now;
	const rateLimiter = createMintRateLimiter({
		now,
		max: options.maxMintsPerWindow ?? DEFAULT_MINT_RATE_LIMIT_MAX,
		windowMs: options.rateLimitWindowMs ?? DEFAULT_MINT_RATE_LIMIT_WINDOW_MS,
	});

	const mintVertexToken = async (base: JarvisRealtimeMintBase): Promise<JarvisRealtimeMintResult> => {
		const credentialsJson = await credentialService.getVertexServiceAccountJson();
		if (!credentialsJson) {
			return { ...base, ok: false, error: "Vertex credential is not configured." };
		}
		const authClient = createVertexAuthClient({
			credentialsJson,
			scopes: JARVIS_VERTEX_OAUTH_SCOPE,
		});
		const { token, expiresAt } = await authClient.mintAccessToken();
		return { ...base, ok: true, token, expiresAt };
	};

	// ⚠️ EXPERIMENTAL / UNTESTED: the openai-realtime branch (this mint + the
	// browser-direct openai-webrtc-transport.ts) is implemented but has NOT been
	// verified against the live OpenAI Realtime API. The settings UI labels the
	// provider "(experimental)". Keep it (do not remove); treat its behavior as
	// unproven until exercised end-to-end. The verified path is gemini-live.
	const mintOpenAiToken = async (base: JarvisRealtimeMintBase): Promise<JarvisRealtimeMintResult> => {
		const apiKey = await credentialService.getOpenAiApiKey();
		if (!apiKey) {
			return { ...base, ok: false, error: "OpenAI realtime API key is not configured." };
		}
		const response = await fetchImpl(OPENAI_REALTIME_SESSIONS_URL, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${apiKey}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ model: base.model, voice: base.voice }),
		});
		if (!response.ok) {
			// Body may echo request context; never surface it (could include the key).
			return { ...base, ok: false, error: `OpenAI realtime session request failed (${response.status}).` };
		}
		const payload = (await response.json()) as {
			client_secret?: { value?: string; expires_at?: number };
		};
		const token = payload.client_secret?.value;
		if (!token) {
			return { ...base, ok: false, error: "OpenAI realtime session response did not include a client secret." };
		}
		const expiresAtSeconds = payload.client_secret?.expires_at;
		return {
			...base,
			ok: true,
			token,
			expiresAt: typeof expiresAtSeconds === "number" ? expiresAtSeconds * 1000 : null,
		};
	};

	const mintRealtimeToken = async ({
		workspaceId,
		config,
	}: JarvisRealtimeMintRequest): Promise<JarvisRealtimeMintResult> => {
		const base: JarvisRealtimeMintBase = {
			provider: config.provider,
			model: config.model,
			voice: config.voice,
		};
		if (!config.jarvisEnabled) {
			return { ...base, ok: false, error: "Jarvis voice mode is disabled." };
		}
		const limit = rateLimiter.check(workspaceId);
		if (!limit.allowed) {
			return { ...base, ok: false, error: "Jarvis realtime token rate limit exceeded. Try again shortly." };
		}
		rateLimiter.record(workspaceId);
		try {
			return config.provider === "openai-realtime" ? await mintOpenAiToken(base) : await mintVertexToken(base);
		} catch (error) {
			// Surface a generic message; the underlying error may reference auth state.
			return { ...base, ok: false, error: toErrorMessage(error) };
		}
	};

	const describeRealtimeSession = async ({
		workspaceId,
		config,
	}: JarvisRealtimeMintRequest): Promise<JarvisRealtimeDescribeResult> => {
		const base: JarvisRealtimeMintBase = {
			provider: config.provider,
			model: config.model,
			voice: config.voice,
		};
		if (!config.jarvisEnabled) {
			return { ...base, ok: false, error: "Jarvis voice mode is disabled." };
		}
		if (config.provider === "openai-realtime") {
			// openai-realtime is browser-direct WebRTC, so the browser genuinely needs
			// an ephemeral client secret: mint one (rate-limited like any mint).
			const minted = await mintRealtimeToken({ workspaceId, config });
			if (!minted.ok) {
				return { ...base, ok: false, error: minted.error };
			}
			return { ...base, ok: true, clientSecret: minted.token, expiresAt: minted.expiresAt };
		}
		// gemini-live: the backend Live proxy is the single minter of the Vertex
		// token, so the browser only needs non-secret metadata. Validate the
		// credential is present and return WITHOUT minting — no wasted OAuth
		// round-trip and no rate-limit consumption on this path.
		if (!(await credentialService.isVertexConfigured())) {
			return { ...base, ok: false, error: "Vertex credential is not configured." };
		}
		return { ...base, ok: true, clientSecret: null, expiresAt: null };
	};

	return {
		mintRealtimeToken,
		describeRealtimeSession,
		resetRateLimit(workspaceId?: string): void {
			rateLimiter.reset(workspaceId);
		},
	};
}
