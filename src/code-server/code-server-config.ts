// Settings for the embedded code-server editor. These are intentionally kept in
// a dedicated file (NOT the shared runtime config.json) because that file is
// rewritten from a fixed set of known keys on every save — co-locating our keys
// there would silently drop them. A focused module also keeps the editor feature
// self-contained.
import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { lockedFileSystem } from "../fs/locked-file-system";
import { CODE_SERVER_CONFIG_FILE } from "./code-server-paths";

export interface CodeServerConfig {
	// Whether the Editor tab may spawn / download code-server at all.
	enabled: boolean;
	// Absolute path to a pre-installed code-server binary. Empty string means
	// "resolve automatically" (PATH lookup, then auto-download the pinned version).
	binaryPath: string;
	// Pinned code-server release used for auto-download and the --version sanity check.
	version: string;
}

// Kept in sync with the latest stable code-server release. Overridable per install
// via the Editor settings section.
export const DEFAULT_CODE_SERVER_VERSION = "4.126.0";

export const DEFAULT_CODE_SERVER_CONFIG: CodeServerConfig = {
	enabled: true,
	binaryPath: "",
	version: DEFAULT_CODE_SERVER_VERSION,
};

export function normalizeCodeServerConfig(raw: Partial<CodeServerConfig> | null | undefined): CodeServerConfig {
	const version = typeof raw?.version === "string" && raw.version.trim().length > 0 ? raw.version.trim() : undefined;
	return {
		enabled: typeof raw?.enabled === "boolean" ? raw.enabled : DEFAULT_CODE_SERVER_CONFIG.enabled,
		binaryPath: typeof raw?.binaryPath === "string" ? raw.binaryPath.trim() : DEFAULT_CODE_SERVER_CONFIG.binaryPath,
		version: version ?? DEFAULT_CODE_SERVER_CONFIG.version,
	};
}

export async function loadCodeServerConfig(): Promise<CodeServerConfig> {
	try {
		const raw = JSON.parse(await readFile(CODE_SERVER_CONFIG_FILE, "utf8")) as Partial<CodeServerConfig>;
		return normalizeCodeServerConfig(raw);
	} catch {
		return { ...DEFAULT_CODE_SERVER_CONFIG };
	}
}

export async function saveCodeServerConfig(updates: Partial<CodeServerConfig>): Promise<CodeServerConfig> {
	const current = await loadCodeServerConfig();
	const next = normalizeCodeServerConfig({ ...current, ...updates });
	await mkdir(dirname(CODE_SERVER_CONFIG_FILE), { recursive: true });
	await lockedFileSystem.writeJsonFileAtomic(CODE_SERVER_CONFIG_FILE, next, { lock: null });
	return next;
}
