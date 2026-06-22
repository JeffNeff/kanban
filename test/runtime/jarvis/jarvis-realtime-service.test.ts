import { describe, expect, it, vi } from "vitest";

import type { JarvisCredentialService } from "../../../src/jarvis/jarvis-credential-service";
import {
	createJarvisRealtimeService,
	JARVIS_VERTEX_OAUTH_SCOPE,
	type JarvisRealtimeConfig,
	type JarvisVertexAuthClientFactory,
} from "../../../src/jarvis/jarvis-realtime-service";

const VERTEX_KEY_FILE = "/tmp/fake-gcr_key.json";

function createCredentialServiceStub(overrides: Partial<JarvisCredentialService> = {}): JarvisCredentialService {
	return {
		getVertexKeyFilePath: () => VERTEX_KEY_FILE,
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
			keyFile: VERTEX_KEY_FILE,
			scopes: JARVIS_VERTEX_OAUTH_SCOPE,
		});
	});

	it("fails closed when the Vertex credential is not configured", async () => {
		const createVertexAuthClient = vi.fn();
		const service = createJarvisRealtimeService({
			credentialService: createCredentialServiceStub({ isVertexConfigured: async () => false }),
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
