// Owns the single embedded code-server child process: resolves/downloads the
// binary, spawns it bound to loopback, tracks a small status state machine, and
// drives "open this file" requests into the already-open browser session.
//
// Exactly one instance per Kanban server (the workspace is multi-root across all
// projects), so this is constructed once in createRuntimeServer and shared.
import { type ChildProcess, spawn } from "node:child_process";
import { access, constants as fsConstants } from "node:fs/promises";
import { createServer } from "node:net";
import { delimiter, isAbsolute, join, relative, resolve } from "node:path";
import { type CodeServerConfig, loadCodeServerConfig } from "./code-server-config";
import { type CodeServerDownloadProgress, ensureCodeServerDownloaded } from "./code-server-download";
import { CODE_SERVER_DATA_DIR, CODE_SERVER_EXTENSIONS_DIR } from "./code-server-paths";
import { writeWorkspaceFile } from "./code-server-workspace";

export type CodeServerStatus = "disabled" | "stopped" | "downloading" | "starting" | "ready" | "error";

// Path the browser iframe loads; the runtime server reverse-proxies it to the
// child. Trailing slash matters so code-server resolves its relative assets under
// the prefix instead of 302-ing to the Kanban app root.
export const CODE_SERVER_IFRAME_PATH = "/api/code-server/";

export interface CodeServerStatusSnapshot {
	status: CodeServerStatus;
	iframePath: string | null;
	error: string | null;
	downloadProgress: CodeServerDownloadProgress | null;
	version: string | null;
}

export interface CodeServerOpenFileInput {
	path: string;
	line?: number;
	column?: number;
}

export interface CodeServerManager {
	getStatus(): CodeServerStatusSnapshot;
	ensureRunning(): Promise<CodeServerStatusSnapshot>;
	openFile(input: CodeServerOpenFileInput): Promise<{ ok: boolean; error?: string }>;
	getProxyTarget(): string | null;
	stop(): Promise<void>;
}

export interface CreateCodeServerManagerOptions {
	// All project roots currently open in this Kanban instance. Used both to build
	// the multi-root workspace and to validate openFile() paths.
	getProjectRoots: () => Promise<string[]>;
	loadConfig?: () => Promise<CodeServerConfig>;
	warn?: (message: string) => void;
	// Injectable for tests.
	now?: () => number;
}

const HEALTH_TIMEOUT_MS = 30_000;
const HEALTH_POLL_INTERVAL_MS = 250;

function pathInside(child: string, parent: string): boolean {
	const rel = relative(parent, child);
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

async function isExecutable(path: string): Promise<boolean> {
	try {
		await access(path, fsConstants.X_OK);
		return true;
	} catch {
		return false;
	}
}

async function pathExists(path: string): Promise<boolean> {
	try {
		await access(path);
		return true;
	} catch {
		return false;
	}
}

// Resolves a (possibly relative) path from chat / a changed-files list to an
// absolute path inside one of the open project roots. Relative paths are searched
// against each root; absolute paths must already live under a root. Returns null
// when the file can't be placed in an open project.
export async function resolveFileWithinProjects(
	rawPath: string,
	projectRoots: readonly string[],
): Promise<string | null> {
	const trimmed = rawPath.trim();
	if (trimmed.length === 0) {
		return null;
	}
	const roots = projectRoots.map((root) => resolve(root));
	if (isAbsolute(trimmed)) {
		const absolute = resolve(trimmed);
		return roots.some((root) => pathInside(absolute, root)) ? absolute : null;
	}
	for (const root of roots) {
		const candidate = resolve(root, trimmed);
		if (pathInside(candidate, root) && (await pathExists(candidate))) {
			return candidate;
		}
	}
	return null;
}

// Direct PATH scan (no shell spawn — see AGENTS.md hot-path guidance).
async function findOnPath(binaryName: string): Promise<string | null> {
	const pathEnv = process.env.PATH;
	if (!pathEnv) {
		return null;
	}
	for (const dir of pathEnv.split(delimiter)) {
		if (!dir) {
			continue;
		}
		const candidate = join(dir, binaryName);
		if (await isExecutable(candidate)) {
			return candidate;
		}
	}
	return null;
}

async function findFreePort(): Promise<number> {
	return await new Promise<number>((resolvePort, reject) => {
		const server = createServer();
		server.unref();
		server.on("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			if (address && typeof address === "object") {
				const { port } = address;
				server.close(() => resolvePort(port));
				return;
			}
			server.close(() => reject(new Error("Could not determine a free port for code-server.")));
		});
	});
}

const delay = (ms: number): Promise<void> => new Promise((resolveDelay) => setTimeout(resolveDelay, ms));

export function createCodeServerManager(options: CreateCodeServerManagerOptions): CodeServerManager {
	const loadConfig = options.loadConfig ?? loadCodeServerConfig;
	const now = options.now ?? Date.now;
	const warn = options.warn ?? (() => {});

	let status: CodeServerStatus = "stopped";
	let error: string | null = null;
	let downloadProgress: CodeServerDownloadProgress | null = null;
	let version: string | null = null;
	let port: number | null = null;
	let child: ChildProcess | null = null;
	let binaryPath: string | null = null;
	let inflight: Promise<CodeServerStatusSnapshot> | null = null;

	const snapshot = (): CodeServerStatusSnapshot => ({
		status,
		iframePath: status === "ready" ? CODE_SERVER_IFRAME_PATH : null,
		error,
		downloadProgress,
		version,
	});

	const isAlive = (): boolean => child !== null && child.exitCode === null && !child.killed;

	const resolveBinary = async (config: CodeServerConfig): Promise<string> => {
		if (config.binaryPath) {
			if (await isExecutable(config.binaryPath)) {
				return config.binaryPath;
			}
			throw new Error(`Configured code-server binary is not executable: ${config.binaryPath}`);
		}
		const onPath = await findOnPath("code-server");
		if (onPath) {
			return onPath;
		}
		status = "downloading";
		downloadProgress = { receivedBytes: 0, totalBytes: null };
		return await ensureCodeServerDownloaded({
			version: config.version,
			onProgress: (progress) => {
				downloadProgress = progress;
			},
		});
	};

	const pollHealth = async (healthPort: number): Promise<void> => {
		const deadline = now() + HEALTH_TIMEOUT_MS;
		while (now() < deadline) {
			if (!isAlive()) {
				throw new Error("code-server exited before becoming ready.");
			}
			try {
				const response = await fetch(`http://127.0.0.1:${healthPort}/healthz`);
				if (response.status < 500) {
					return;
				}
			} catch {
				// Not up yet — keep polling.
			}
			await delay(HEALTH_POLL_INTERVAL_MS);
		}
		throw new Error("code-server did not become ready within the timeout.");
	};

	const spawnServer = async (resolvedBinary: string): Promise<void> => {
		const projectRoots = await options.getProjectRoots();
		const workspaceFile = await writeWorkspaceFile(projectRoots);
		const chosenPort = await findFreePort();
		const args = [
			workspaceFile,
			"--bind-addr",
			`127.0.0.1:${chosenPort}`,
			"--auth",
			"none",
			"--disable-telemetry",
			"--disable-update-check",
			"--disable-workspace-trust",
			"--user-data-dir",
			CODE_SERVER_DATA_DIR,
			"--extensions-dir",
			CODE_SERVER_EXTENSIONS_DIR,
		];
		// detached so we can SIGTERM the whole process group on stop (code-server
		// forks the extension-host child).
		const proc = spawn(resolvedBinary, args, {
			cwd: projectRoots[0] ?? undefined,
			env: process.env,
			detached: true,
			stdio: "ignore",
		});
		child = proc;
		port = chosenPort;
		binaryPath = resolvedBinary;
		proc.on("exit", (code) => {
			if (child === proc) {
				child = null;
				port = null;
				if (status === "ready") {
					status = "stopped";
				}
				if (code && code !== 0) {
					warn(`code-server exited with code ${code}.`);
				}
			}
		});
		proc.on("error", (spawnError) => {
			warn(`code-server failed to launch: ${spawnError.message}`);
		});
		await pollHealth(chosenPort);
	};

	const ensureRunning = async (): Promise<CodeServerStatusSnapshot> => {
		if (status === "ready" && isAlive()) {
			return snapshot();
		}
		if (inflight) {
			return await inflight;
		}
		inflight = (async () => {
			try {
				const config = await loadConfig();
				version = config.version;
				if (!config.enabled) {
					status = "disabled";
					error = null;
					return snapshot();
				}
				error = null;
				const resolvedBinary = await resolveBinary(config);
				downloadProgress = null;
				status = "starting";
				await spawnServer(resolvedBinary);
				status = "ready";
				error = null;
				return snapshot();
			} catch (caught) {
				status = "error";
				error = caught instanceof Error ? caught.message : String(caught);
				downloadProgress = null;
				return snapshot();
			} finally {
				inflight = null;
			}
		})();
		return await inflight;
	};

	const openFile = async (input: CodeServerOpenFileInput): Promise<{ ok: boolean; error?: string }> => {
		const targetPath = input.path.trim();
		if (!targetPath) {
			return { ok: false, error: "File path is empty." };
		}
		const projectRoots = await options.getProjectRoots();
		const absolutePath = await resolveFileWithinProjects(targetPath, projectRoots);
		if (!absolutePath) {
			return { ok: false, error: "Could not locate that file in any open project." };
		}
		const running = await ensureRunning();
		if (running.status !== "ready" || !binaryPath) {
			return { ok: false, error: running.error ?? "Editor is not running." };
		}
		// `code-server --reuse-window <file>` drives the already-open browser session
		// to the file; `--goto file:line:col` adds line targeting. Run with the same
		// user-data/extensions dirs so it targets THIS instance. Line targeting is
		// best-effort across versions (see plan: verify against the pinned release).
		const fileSpec =
			input.line && input.line > 0
				? `${absolutePath}:${input.line}:${input.column && input.column > 0 ? input.column : 1}`
				: absolutePath;
		const args = [
			"--reuse-window",
			"--user-data-dir",
			CODE_SERVER_DATA_DIR,
			"--extensions-dir",
			CODE_SERVER_EXTENSIONS_DIR,
			...(input.line && input.line > 0 ? ["--goto", fileSpec] : [fileSpec]),
		];
		try {
			await new Promise<void>((resolveRun, reject) => {
				const proc = spawn(binaryPath as string, args, { env: process.env, stdio: "ignore" });
				proc.on("error", reject);
				proc.on("exit", () => resolveRun());
			});
			return { ok: true };
		} catch (caught) {
			return { ok: false, error: caught instanceof Error ? caught.message : String(caught) };
		}
	};

	const stop = async (): Promise<void> => {
		inflight = null;
		const proc = child;
		child = null;
		port = null;
		if (status === "ready" || status === "starting" || status === "downloading") {
			status = "stopped";
		}
		if (!proc || proc.exitCode !== null) {
			return;
		}
		try {
			if (proc.pid && process.platform !== "win32") {
				process.kill(-proc.pid, "SIGTERM");
			} else {
				proc.kill("SIGTERM");
			}
		} catch {
			// Best effort — the process may already be gone.
		}
	};

	return {
		getStatus: snapshot,
		ensureRunning,
		openFile,
		getProxyTarget: () => (status === "ready" && port !== null ? `http://127.0.0.1:${port}` : null),
		stop,
	};
}
