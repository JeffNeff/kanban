// Server-only resolution and storage of the Jarvis realtime credential.
//
// Two provider credentials live behind one seam, BOTH persisted to
// ~/.cline/kanban/jarvis-credentials.json (mode 600) and never read from any
// host key file:
//   - gemini-live (primary): a Google service-account JSON pasted into Settings.
//     The stored JSON is read server-side to mint a Vertex OAuth token (inline
//     `credentials`, no temp file) and to derive the non-secret project id; the
//     key material is never returned or logged.
//   - openai-realtime (secondary): a user-entered API key, env fallback
//     JARVIS_REALTIME_API_KEY. getOpenAiApiKey is only ever called server-side
//     by the realtime token mint; the key is never added to a response schema.
//
// Nothing here is ever serialized into config.json or any browser-facing
// response — the only browser-visible signal is the `isConfigured` boolean.
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { RuntimeJarvisRealtimeProvider } from "../core/api-contract";
import { lockedFileSystem } from "../fs/locked-file-system";

const VERTEX_PROJECT_ENV_VARS = ["GOOGLE_CLOUD_PROJECT", "GCLOUD_PROJECT", "GCP_PROJECT"] as const;
const OPENAI_API_KEY_ENV = "JARVIS_REALTIME_API_KEY";

const RUNTIME_HOME_PARENT_DIR = ".cline";
const RUNTIME_HOME_DIR = "kanban";
const CREDENTIALS_FILENAME = "jarvis-credentials.json";
const CREDENTIALS_FILE_MODE = 0o600;
const CREDENTIALS_VERSION = 1 as const;

// Persisted shape, keyed per provider so additional providers can be added
// without a migration.
interface JarvisCredentialsFileShape {
	version: typeof CREDENTIALS_VERSION;
	providers?: {
		"gemini-live"?: { serviceAccountJson?: string };
		"openai-realtime"?: { apiKey?: string };
	};
}

export interface JarvisCredentialService {
	/** Server-only: the stored Vertex service-account JSON, or null. Never expose to the browser. */
	getVertexServiceAccountJson(): Promise<string | null>;
	/**
	 * Persist (or clear, when null/empty) the Vertex service-account JSON at mode 600.
	 * Throws if the value is not parseable service-account JSON.
	 */
	setVertexServiceAccountKey(serviceAccountJson: string | null): Promise<void>;
	/** True when a Vertex service-account JSON is stored. */
	isVertexConfigured(): Promise<boolean>;
	/** Non-secret Vertex project id (from the stored SA JSON or a GCP project env var), or null. */
	getProjectId(): Promise<string | null>;
	/** Server-only: the stored OpenAI realtime key (file or env), or null. Never expose to the browser. */
	getOpenAiApiKey(): Promise<string | null>;
	/** Persist (or clear, when null/empty) the OpenAI realtime key at mode 600. */
	setOpenAiApiKey(apiKey: string | null): Promise<void>;
	/** True when an OpenAI realtime key is available (file or env). */
	isOpenAiConfigured(): Promise<boolean>;
	/** True when the active provider's credential is available server-side. */
	isConfigured(provider: RuntimeJarvisRealtimeProvider): Promise<boolean>;
}

function getCredentialsFilePath(): string {
	return join(homedir(), RUNTIME_HOME_PARENT_DIR, RUNTIME_HOME_DIR, CREDENTIALS_FILENAME);
}

function readProjectIdFromEnv(): string | null {
	for (const name of VERTEX_PROJECT_ENV_VARS) {
		const value = process.env[name]?.trim();
		if (value) {
			return value;
		}
	}
	return null;
}

async function readJsonFile<T>(path: string): Promise<T | null> {
	try {
		const raw = await readFile(path, "utf8");
		return JSON.parse(raw) as T;
	} catch {
		return null;
	}
}

function normalizeApiKey(value: unknown): string | null {
	if (typeof value !== "string") {
		return null;
	}
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

/**
 * Validate and normalize a pasted Vertex service-account key. Returns the
 * trimmed JSON string, or throws with a user-facing message when it is not
 * parseable service-account JSON (surfaced by saveConfig as a 400). An empty
 * value normalizes to null (clear the stored credential).
 */
function normalizeServiceAccountJson(value: string | null): string | null {
	const trimmed = value?.trim();
	if (!trimmed) {
		return null;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(trimmed);
	} catch {
		throw new Error("Service-account key must be valid JSON.");
	}
	if (!parsed || typeof parsed !== "object") {
		throw new Error("Service-account key must be a JSON object.");
	}
	const { client_email, private_key } = parsed as { client_email?: unknown; private_key?: unknown };
	if (typeof client_email !== "string" || client_email.trim().length === 0) {
		throw new Error('Service-account key is missing "client_email".');
	}
	if (typeof private_key !== "string" || private_key.trim().length === 0) {
		throw new Error('Service-account key is missing "private_key".');
	}
	return trimmed;
}

export function createJarvisCredentialService(): JarvisCredentialService {
	const getVertexServiceAccountJson = async (): Promise<string | null> => {
		const stored = await readJsonFile<JarvisCredentialsFileShape>(getCredentialsFilePath());
		const value = stored?.providers?.["gemini-live"]?.serviceAccountJson;
		return typeof value === "string" && value.trim().length > 0 ? value : null;
	};

	const setVertexServiceAccountKey = async (serviceAccountJson: string | null): Promise<void> => {
		const path = getCredentialsFilePath();
		const normalized = normalizeServiceAccountJson(serviceAccountJson);
		await lockedFileSystem.withLock({ path, type: "file" }, async () => {
			const existing = (await readJsonFile<JarvisCredentialsFileShape>(path)) ?? {
				version: CREDENTIALS_VERSION,
			};
			const providers = { ...existing.providers };
			if (normalized) {
				providers["gemini-live"] = { serviceAccountJson: normalized };
			} else {
				delete providers["gemini-live"];
			}
			const next: JarvisCredentialsFileShape = {
				version: CREDENTIALS_VERSION,
				...(Object.keys(providers).length > 0 ? { providers } : {}),
			};
			await lockedFileSystem.writeJsonFileAtomic(path, next, { lock: null, mode: CREDENTIALS_FILE_MODE });
		});
	};

	const isVertexConfigured = async (): Promise<boolean> => (await getVertexServiceAccountJson()) !== null;

	const getProjectId = async (): Promise<string | null> => {
		const raw = await getVertexServiceAccountJson();
		if (raw) {
			let parsed: { project_id?: unknown; quota_project_id?: unknown } | null = null;
			try {
				parsed = JSON.parse(raw) as { project_id?: unknown; quota_project_id?: unknown };
			} catch {
				parsed = null;
			}
			const candidates = [parsed?.project_id, parsed?.quota_project_id];
			for (const candidate of candidates) {
				if (typeof candidate === "string" && candidate.trim().length > 0) {
					return candidate.trim();
				}
			}
		}
		return readProjectIdFromEnv();
	};

	const getOpenAiApiKey = async (): Promise<string | null> => {
		const stored = await readJsonFile<JarvisCredentialsFileShape>(getCredentialsFilePath());
		const fromFile = normalizeApiKey(stored?.providers?.["openai-realtime"]?.apiKey);
		if (fromFile) {
			return fromFile;
		}
		return normalizeApiKey(process.env[OPENAI_API_KEY_ENV]);
	};

	const setOpenAiApiKey = async (apiKey: string | null): Promise<void> => {
		const path = getCredentialsFilePath();
		const normalized = normalizeApiKey(apiKey);
		await lockedFileSystem.withLock({ path, type: "file" }, async () => {
			const existing = (await readJsonFile<JarvisCredentialsFileShape>(path)) ?? {
				version: CREDENTIALS_VERSION,
			};
			const providers = { ...existing.providers };
			if (normalized) {
				providers["openai-realtime"] = { apiKey: normalized };
			} else {
				delete providers["openai-realtime"];
			}
			const next: JarvisCredentialsFileShape = {
				version: CREDENTIALS_VERSION,
				...(Object.keys(providers).length > 0 ? { providers } : {}),
			};
			await lockedFileSystem.writeJsonFileAtomic(path, next, { lock: null, mode: CREDENTIALS_FILE_MODE });
		});
	};

	const isOpenAiConfigured = async (): Promise<boolean> => (await getOpenAiApiKey()) !== null;

	const isConfigured = async (provider: RuntimeJarvisRealtimeProvider): Promise<boolean> => {
		return provider === "openai-realtime" ? await isOpenAiConfigured() : await isVertexConfigured();
	};

	return {
		getVertexServiceAccountJson,
		setVertexServiceAccountKey,
		isVertexConfigured,
		getProjectId,
		getOpenAiApiKey,
		setOpenAiApiKey,
		isOpenAiConfigured,
		isConfigured,
	};
}
