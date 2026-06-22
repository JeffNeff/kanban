import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createJarvisCredentialService } from "../../../src/jarvis/jarvis-credential-service";
import { createTempDir } from "../../utilities/temp-dir";

const ENV_KEYS = ["HOME", "USERPROFILE", "GOOGLE_APPLICATION_CREDENTIALS", "JARVIS_REALTIME_API_KEY"] as const;

let savedEnv: Record<(typeof ENV_KEYS)[number], string | undefined>;
let tempHome: string;
let cleanupHome: () => void;

function credentialsPath(): string {
	return join(tempHome, ".cline", "kanban", "jarvis-credentials.json");
}

function configPath(): string {
	return join(tempHome, ".cline", "kanban", "config.json");
}

beforeEach(() => {
	savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]])) as typeof savedEnv;
	const created = createTempDir("kanban-jarvis-cred-");
	tempHome = created.path;
	cleanupHome = created.cleanup;
	process.env.HOME = tempHome;
	process.env.USERPROFILE = tempHome;
	delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
	delete process.env.JARVIS_REALTIME_API_KEY;
});

afterEach(() => {
	for (const key of ENV_KEYS) {
		if (savedEnv[key] === undefined) {
			delete process.env[key];
		} else {
			process.env[key] = savedEnv[key];
		}
	}
	cleanupHome();
});

describe("jarvis-credential-service openai key storage", () => {
	it("persists the realtime key to jarvis-credentials.json and never to config.json", async () => {
		const service = createJarvisCredentialService();
		await service.setOpenAiApiKey("sk-super-secret");

		expect(existsSync(credentialsPath())).toBe(true);
		const raw = readFileSync(credentialsPath(), "utf8");
		expect(raw).toContain("sk-super-secret");
		expect(JSON.parse(raw)).toMatchObject({
			version: 1,
			providers: { "openai-realtime": { apiKey: "sk-super-secret" } },
		});

		// The key must never leak into the non-secret runtime config file.
		expect(existsSync(configPath())).toBe(false);

		expect(await service.getOpenAiApiKey()).toBe("sk-super-secret");
		expect(await service.isOpenAiConfigured()).toBe(true);
		expect(await service.isConfigured("openai-realtime")).toBe(true);
	});

	it("writes the credentials file with owner-only permissions", async () => {
		if (process.platform === "win32") {
			return;
		}
		const service = createJarvisCredentialService();
		await service.setOpenAiApiKey("sk-mode-check");
		const mode = statSync(credentialsPath()).mode & 0o777;
		expect(mode).toBe(0o600);
	});

	it("clears the stored key when set to null", async () => {
		const service = createJarvisCredentialService();
		await service.setOpenAiApiKey("sk-to-remove");
		await service.setOpenAiApiKey(null);

		expect(await service.getOpenAiApiKey()).toBeNull();
		expect(await service.isOpenAiConfigured()).toBe(false);
		const parsed = JSON.parse(readFileSync(credentialsPath(), "utf8")) as { providers?: unknown };
		expect(parsed.providers).toBeUndefined();
	});

	it("falls back to the JARVIS_REALTIME_API_KEY env var when no file is present", async () => {
		process.env.JARVIS_REALTIME_API_KEY = "sk-from-env";
		const service = createJarvisCredentialService();
		expect(await service.getOpenAiApiKey()).toBe("sk-from-env");
		expect(await service.isConfigured("openai-realtime")).toBe(true);
	});
});

describe("jarvis-credential-service vertex resolution", () => {
	it("reports configured and resolves the project id from the SA key file", async () => {
		const keyFile = join(tempHome, "gcr_key.json");
		writeFileSync(keyFile, JSON.stringify({ type: "service_account", project_id: "bermuda-office" }), "utf8");
		process.env.GOOGLE_APPLICATION_CREDENTIALS = keyFile;

		const service = createJarvisCredentialService();
		expect(service.getVertexKeyFilePath()).toBe(keyFile);
		expect(await service.isVertexConfigured()).toBe(true);
		expect(await service.isConfigured("gemini-live")).toBe(true);
		expect(await service.getProjectId()).toBe("bermuda-office");
	});

	it("reports not configured when the SA key file is missing", async () => {
		process.env.GOOGLE_APPLICATION_CREDENTIALS = join(tempHome, "does-not-exist.json");
		const service = createJarvisCredentialService();
		expect(await service.isVertexConfigured()).toBe(false);
		expect(await service.isConfigured("gemini-live")).toBe(false);
	});
});
