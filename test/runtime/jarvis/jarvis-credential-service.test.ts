import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createJarvisCredentialService } from "../../../src/jarvis/jarvis-credential-service";
import { createTempDir } from "../../utilities/temp-dir";

const ENV_KEYS = [
	"HOME",
	"USERPROFILE",
	"JARVIS_REALTIME_API_KEY",
	"GOOGLE_CLOUD_PROJECT",
	"GCLOUD_PROJECT",
	"GCP_PROJECT",
] as const;

/** Minimal but validator-complete service-account JSON (needs client_email + private_key). */
const SERVICE_ACCOUNT_JSON = JSON.stringify({
	type: "service_account",
	project_id: "bermuda-office",
	client_email: "jarvis@bermuda-office.iam.gserviceaccount.com",
	private_key: "-----BEGIN PRIVATE KEY-----\nMIIfake\n-----END PRIVATE KEY-----\n",
});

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
	delete process.env.JARVIS_REALTIME_API_KEY;
	delete process.env.GOOGLE_CLOUD_PROJECT;
	delete process.env.GCLOUD_PROJECT;
	delete process.env.GCP_PROJECT;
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

describe("jarvis-credential-service vertex service-account storage", () => {
	it("persists the SA JSON to jarvis-credentials.json (never config.json) and resolves the project id", async () => {
		const service = createJarvisCredentialService();
		await service.setVertexServiceAccountKey(SERVICE_ACCOUNT_JSON);

		expect(existsSync(credentialsPath())).toBe(true);
		expect(JSON.parse(readFileSync(credentialsPath(), "utf8"))).toMatchObject({
			version: 1,
			providers: { "gemini-live": { serviceAccountJson: SERVICE_ACCOUNT_JSON } },
		});
		// The key must never leak into the non-secret runtime config file.
		expect(existsSync(configPath())).toBe(false);

		expect(await service.getVertexServiceAccountJson()).toBe(SERVICE_ACCOUNT_JSON);
		expect(await service.isVertexConfigured()).toBe(true);
		expect(await service.isConfigured("gemini-live")).toBe(true);
		expect(await service.getProjectId()).toBe("bermuda-office");
	});

	it("writes the credentials file with owner-only permissions", async () => {
		if (process.platform === "win32") {
			return;
		}
		const service = createJarvisCredentialService();
		await service.setVertexServiceAccountKey(SERVICE_ACCOUNT_JSON);
		const mode = statSync(credentialsPath()).mode & 0o777;
		expect(mode).toBe(0o600);
	});

	it("clears the stored SA JSON when set to null", async () => {
		const service = createJarvisCredentialService();
		await service.setVertexServiceAccountKey(SERVICE_ACCOUNT_JSON);
		await service.setVertexServiceAccountKey(null);

		expect(await service.getVertexServiceAccountJson()).toBeNull();
		expect(await service.isVertexConfigured()).toBe(false);
		const parsed = JSON.parse(readFileSync(credentialsPath(), "utf8")) as { providers?: unknown };
		expect(parsed.providers).toBeUndefined();
	});

	it("rejects malformed or incomplete service-account JSON", async () => {
		const service = createJarvisCredentialService();
		await expect(service.setVertexServiceAccountKey("not json")).rejects.toThrow(/valid JSON/);
		await expect(service.setVertexServiceAccountKey(JSON.stringify({ private_key: "x" }))).rejects.toThrow(
			/client_email/,
		);
		await expect(service.setVertexServiceAccountKey(JSON.stringify({ client_email: "a@b.iam" }))).rejects.toThrow(
			/private_key/,
		);
		expect(await service.isVertexConfigured()).toBe(false);
	});

	it("reports not configured when nothing is stored", async () => {
		const service = createJarvisCredentialService();
		expect(await service.isVertexConfigured()).toBe(false);
		expect(await service.isConfigured("gemini-live")).toBe(false);
		expect(await service.getVertexServiceAccountJson()).toBeNull();
	});

	it("coexists with the stored OpenAI key without clobbering it", async () => {
		const service = createJarvisCredentialService();
		await service.setOpenAiApiKey("sk-coexist");
		await service.setVertexServiceAccountKey(SERVICE_ACCOUNT_JSON);

		expect(await service.getOpenAiApiKey()).toBe("sk-coexist");
		expect(await service.getVertexServiceAccountJson()).toBe(SERVICE_ACCOUNT_JSON);
	});
});
