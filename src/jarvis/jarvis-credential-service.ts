// Server-only resolution and storage of the Jarvis realtime credential.
//
// Two provider credentials live behind one seam:
//   - gemini-live (primary): a Google service-account key resolved via
//     Application Default Credentials (GOOGLE_APPLICATION_CREDENTIALS, default
//     /home/support/gcr_key.json). The SA JSON is read ONLY to derive the
//     non-secret project id; the key material is never returned or logged.
//   - openai-realtime (secondary): a user-entered API key persisted to
//     ~/.cline/kanban/jarvis-credentials.json (mode 600), env fallback
//     JARVIS_REALTIME_API_KEY. getOpenAiApiKey is only ever called server-side
//     by the realtime token mint; the key is never added to a response schema.
//
// Nothing here is ever serialized into config.json or any browser-facing
// response — the only browser-visible signal is the `isConfigured` boolean.
import { chmod, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { RuntimeJarvisRealtimeProvider } from "../core/api-contract";
import { lockedFileSystem } from "../fs/locked-file-system";

/** Default Vertex service-account key path when GOOGLE_APPLICATION_CREDENTIALS is unset. */
export const JARVIS_DEFAULT_VERTEX_KEY_FILE = "/home/support/gcr_key.json";

const VERTEX_KEY_FILE_ENV = "GOOGLE_APPLICATION_CREDENTIALS";
const VERTEX_PROJECT_ENV_VARS = ["GOOGLE_CLOUD_PROJECT", "GCLOUD_PROJECT", "GCP_PROJECT"] as const;
const OPENAI_API_KEY_ENV = "JARVIS_REALTIME_API_KEY";

const RUNTIME_HOME_PARENT_DIR = ".cline";
const RUNTIME_HOME_DIR = "kanban";
const CREDENTIALS_FILENAME = "jarvis-credentials.json";
const CREDENTIALS_FILE_MODE = 0o600;
const CREDENTIALS_VERSION = 1 as const;

// Persisted shape, keyed per provider so additional secondary providers can be
// added without a migration. Only the openai-realtime branch is written today.
interface JarvisCredentialsFileShape {
	version: typeof CREDENTIALS_VERSION;
	providers?: {
		"openai-realtime"?: { apiKey?: string };
	};
}

export interface JarvisCredentialService {
	/** Resolved absolute path to the Vertex SA key file (existence not guaranteed). */
	getVertexKeyFilePath(): string;
	/** True when the Vertex SA key file is present and readable. */
	isVertexConfigured(): Promise<boolean>;
	/** Non-secret Vertex project id (from the SA JSON or a GCP project env var), or null. */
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

function resolveVertexKeyFilePath(): string {
	const fromEnv = process.env[VERTEX_KEY_FILE_ENV]?.trim();
	return fromEnv && fromEnv.length > 0 ? fromEnv : JARVIS_DEFAULT_VERTEX_KEY_FILE;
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

export function createJarvisCredentialService(): JarvisCredentialService {
	const getVertexKeyFilePath = (): string => resolveVertexKeyFilePath();

	const isVertexConfigured = async (): Promise<boolean> => {
		// Reading the file (rather than statting it) also confirms readability,
		// which is what the realtime mint actually needs.
		try {
			await readFile(getVertexKeyFilePath(), "utf8");
			return true;
		} catch {
			return false;
		}
	};

	const getProjectId = async (): Promise<string | null> => {
		const fromFile = await readJsonFile<{ project_id?: unknown; quota_project_id?: unknown }>(getVertexKeyFilePath());
		const candidates = [fromFile?.project_id, fromFile?.quota_project_id];
		for (const candidate of candidates) {
			if (typeof candidate === "string" && candidate.trim().length > 0) {
				return candidate.trim();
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
			await lockedFileSystem.writeJsonFileAtomic(path, next, { lock: null });
			await chmod(path, CREDENTIALS_FILE_MODE);
		});
	};

	const isOpenAiConfigured = async (): Promise<boolean> => (await getOpenAiApiKey()) !== null;

	const isConfigured = async (provider: RuntimeJarvisRealtimeProvider): Promise<boolean> => {
		return provider === "openai-realtime" ? await isOpenAiConfigured() : await isVertexConfigured();
	};

	return {
		getVertexKeyFilePath,
		isVertexConfigured,
		getProjectId,
		getOpenAiApiKey,
		setOpenAiApiKey,
		isOpenAiConfigured,
		isConfigured,
	};
}
