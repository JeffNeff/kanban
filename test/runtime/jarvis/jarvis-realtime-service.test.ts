import { describe, expect, it, vi } from "vitest";

import type { JarvisCredentialService } from "../../../src/jarvis/jarvis-credential-service";
import {
	createJarvisRealtimeService,
	JARVIS_VERTEX_OAUTH_SCOPE,
	type JarvisRealtimeConfig,
	type JarvisVertexAuthClientFactory,
} from "../../../src/jarvis/jarvis-realtime-service";

const SERVICE_ACCOUNT_JSON = JSON.stringify({
	type: "service_account",
	project_id: "bermuda-office",
	client_email: "jarvis@bermuda-office.iam.gserviceaccount.com",
	private_key: "-----BEGIN PRIVATE KEY-----\nMIIfake\n-----END PRIVATE KEY-----\n",
});

function createCredentialServiceStub(overrides: Partial<JarvisCredentialService> = {}): JarvisCredentialService {
	return {
		getVertexServiceAccountJson: async () => SERVICE_ACCOUNT_JSON,
		setVertexServiceAccountKey: async () => {},
		isVertexConfigured: async () => true,
		getProjectId: async () => "bermuda-office",
		getOpenAiApiKey: async () => null,
		setOpenAiApiKey: async () => {},
		isOpenAiConfigured: async () => false,
		isConfigured: async () => true,
		...overrides,
	};
}

const geminiConfig: JarvisRealtimeConfig = {
	jarvisEnabled: true,
	provider: "gemini-live",
	model: "gemini-live-model",
	voice: "Aoede",
};

describe("createJarvisRealtimeService", () => {
	it("refuses to mint when Jarvis is disabled and never touches the auth client", async () => {
		const createVertexAuthClient = vi.fn();
		const service = createJarvisRealtimeService({
			credentialService: createCredentialServiceStub(),
			createVertexAuthClient: createVertexAuthClient as unknown as JarvisVertexAuthClientFactory,
		});

		const result = await service.mintRealtimeToken({
			workspaceId: "ws-1",
			config: { ...geminiConfig, jarvisEnabled: false },
		});

		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.error).toMatch(/disabled/i);
		}
		expect(createVertexAuthClient).not.toHaveBeenCalled();
	});

	it("mints a Vertex access token via the injected google-auth client", async () => {
		const mintAccessToken = vi.fn(async () => ({ token: "ya29.vertex-access-token", expiresAt: 1_700_000_000_000 }));
		const createVertexAuthClient = vi.fn(() => ({ mintAccessToken }));
		const service = createJarvisRealtimeService({
			credentialService: createCredentialServiceStub(),
			createVertexAuthClient,
		});

		const result = await service.mintRealtimeToken({ workspaceId: "ws-1", config: geminiConfig });

		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.token).toBe("ya29.vertex-access-token");
			expect(result.expiresAt).toBe(1_700_000_000_000);
			expect(result.provider).toBe("gemini-live");
			expect(result.model).toBe("gemini-live-model");
			expect(result.voice).toBe("Aoede");
		}
		expect(createVertexAuthClient).toHaveBeenCalledWith({
			credentialsJson: SERVICE_ACCOUNT_JSON,
			scopes: JARVIS_VERTEX_OAUTH_SCOPE,
		});
	});

	it("fails closed when the Vertex credential is not configured", async () => {
		const createVertexAuthClient = vi.fn();
		const service = createJarvisRealtimeService({
			credentialService: createCredentialServiceStub({ getVertexServiceAccountJson: async () => null }),
			createVertexAuthClient: createVertexAuthClient as unknown as JarvisVertexAuthClientFactory,
		});

		const result = await service.mintRealtimeToken({ workspaceId: "ws-1", config: geminiConfig });

		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.error).toMatch(/not configured/i);
		}
		expect(createVertexAuthClient).not.toHaveBeenCalled();
	});

	it("enforces the per-workspace mint rate limit and resets after the window elapses", async () => {
		let nowMs = 1_000;
		const mintAccessToken = vi.fn(async () => ({ token: "tok", expiresAt: null }));
		const service = createJarvisRealtimeService({
			credentialService: createCredentialServiceStub(),
			createVertexAuthClient: () => ({ mintAccessToken }),
			now: () => nowMs,
			maxMintsPerWindow: 2,
			rateLimitWindowMs: 60_000,
		});

		const first = await service.mintRealtimeToken({ workspaceId: "ws-1", config: geminiConfig });
		const second = await service.mintRealtimeToken({ workspaceId: "ws-1", config: geminiConfig });
		const third = await service.mintRealtimeToken({ workspaceId: "ws-1", config: geminiConfig });

		expect(first.ok).toBe(true);
		expect(second.ok).toBe(true);
		expect(third.ok).toBe(false);
		if (!third.ok) {
			expect(third.error).toMatch(/rate limit/i);
		}
		// A different workspace has its own independent budget.
		expect((await service.mintRealtimeToken({ workspaceId: "ws-2", config: geminiConfig })).ok).toBe(true);

		// Advancing past the window frees ws-1 again.
		nowMs += 60_000;
		expect((await service.mintRealtimeToken({ workspaceId: "ws-1", config: geminiConfig })).ok).toBe(true);
	});

	it("exchanges the stored key for an OpenAI ephemeral client secret on the secondary branch", async () => {
		const fetchImpl = vi.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => ({ client_secret: { value: "ek_secret", expires_at: 1_700 } }),
		})) as unknown as typeof fetch;
		const service = createJarvisRealtimeService({
			credentialService: createCredentialServiceStub({
				getOpenAiApiKey: async () => "sk-openai-test",
				isOpenAiConfigured: async () => true,
			}),
			fetchImpl,
		});

		const result = await service.mintRealtimeToken({
			workspaceId: "ws-1",
			config: { jarvisEnabled: true, provider: "openai-realtime", model: "gpt-realtime", voice: "verse" },
		});

		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.token).toBe("ek_secret");
			expect(result.expiresAt).toBe(1_700_000);
		}
	});

	it("describes a gemini-live session WITHOUT minting a Vertex token or spending the rate limit", async () => {
		const mintAccessToken = vi.fn(async () => ({ token: "ya29.vertex-access-token", expiresAt: 1_700_000_000_000 }));
		const createVertexAuthClient = vi.fn(() => ({ mintAccessToken }));
		const service = createJarvisRealtimeService({
			credentialService: createCredentialServiceStub(),
			createVertexAuthClient,
			// A budget of one proves describe doesn't consume it: the proxy can still mint.
			maxMintsPerWindow: 1,
		});

		const result = await service.describeRealtimeSession({ workspaceId: "ws-1", config: geminiConfig });

		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.provider).toBe("gemini-live");
			expect(result.model).toBe("gemini-live-model");
			expect(result.voice).toBe("Aoede");
			// No Vertex bearer ever reaches the browser path: only non-secret metadata.
			expect(result.clientSecret).toBeNull();
			expect(result.expiresAt).toBeNull();
			expect("token" in result).toBe(false);
		}
		// The browser describe must not mint — the backend Live proxy is the single minter.
		expect(createVertexAuthClient).not.toHaveBeenCalled();
		expect(mintAccessToken).not.toHaveBeenCalled();

		// Rate-limit budget untouched: the proxy's own mint still succeeds within max=1.
		const proxyMint = await service.mintRealtimeToken({ workspaceId: "ws-1", config: geminiConfig });
		expect(proxyMint.ok).toBe(true);
		expect(mintAccessToken).toHaveBeenCalledTimes(1);
	});

	it("fails the gemini-live describe when the Vertex credential is not configured", async () => {
		const createVertexAuthClient = vi.fn();
		const service = createJarvisRealtimeService({
			credentialService: createCredentialServiceStub({ isVertexConfigured: async () => false }),
			createVertexAuthClient: createVertexAuthClient as unknown as JarvisVertexAuthClientFactory,
		});

		const result = await service.describeRealtimeSession({ workspaceId: "ws-1", config: geminiConfig });

		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.error).toMatch(/not configured/i);
		}
		expect(createVertexAuthClient).not.toHaveBeenCalled();
	});

	it("mints the ephemeral client secret on the openai-realtime describe path", async () => {
		const fetchImpl = vi.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => ({ client_secret: { value: "ek_secret", expires_at: 1_700 } }),
		})) as unknown as typeof fetch;
		const service = createJarvisRealtimeService({
			credentialService: createCredentialServiceStub({
				getOpenAiApiKey: async () => "sk-openai-test",
				isOpenAiConfigured: async () => true,
			}),
			fetchImpl,
		});

		const result = await service.describeRealtimeSession({
			workspaceId: "ws-1",
			config: { jarvisEnabled: true, provider: "openai-realtime", model: "gpt-realtime", voice: "verse" },
		});

		expect(result.ok).toBe(true);
		if (result.ok) {
			expect(result.clientSecret).toBe("ek_secret");
			expect(result.expiresAt).toBe(1_700_000);
		}
	});

	it("refuses to describe when Jarvis is disabled", async () => {
		const service = createJarvisRealtimeService({ credentialService: createCredentialServiceStub() });
		const result = await service.describeRealtimeSession({
			workspaceId: "ws-1",
			config: { ...geminiConfig, jarvisEnabled: false },
		});
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.error).toMatch(/disabled/i);
		}
	});

	it("fails the OpenAI branch when no key is stored", async () => {
		const fetchImpl = vi.fn();
		const service = createJarvisRealtimeService({
			credentialService: createCredentialServiceStub({ getOpenAiApiKey: async () => null }),
			fetchImpl: fetchImpl as unknown as typeof fetch,
		});

		const result = await service.mintRealtimeToken({
			workspaceId: "ws-1",
			config: { jarvisEnabled: true, provider: "openai-realtime", model: "gpt-realtime", voice: "verse" },
		});

		expect(result.ok).toBe(false);
		expect(fetchImpl).not.toHaveBeenCalled();
	});
});
