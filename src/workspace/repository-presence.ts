import { stat } from "node:fs/promises";
import { runGit } from "./git-utils";

/**
 * Tri-state result of probing a path for a git repository.
 *
 * "unknown" means the probe itself failed (spawn errors such as EAGAIN under
 * fork pressure, signal kills, unexpected git exit codes). Callers must treat
 * "unknown" as "no information" — destructive decisions (pruning workspaces,
 * deleting state, stopping sessions) require an authoritative answer.
 */
export type GitRepositoryStatus = "repository" | "not-repository" | "unknown";

/**
 * Tri-state result of checking whether a path is an existing directory.
 * "unknown" covers transient stat failures (e.g. EMFILE/EAGAIN under fd
 * pressure) that must not be mistaken for a deleted project.
 */
export type DirectoryPresence = "directory" | "not-directory" | "unknown";

export interface GitRepositoryProbeResult {
	ok: boolean;
	stdout: string;
	stderr: string;
	exitCode: number;
}

export const GIT_REPOSITORY_STATUS_CACHE_TTL_MS = 10_000;

const NOT_A_GIT_REPOSITORY_STDERR_MARKER = "not a git repository";

/**
 * Classify a `git rev-parse --is-inside-work-tree` probe. Only authoritative
 * git answers count: a clean exit, or exit code 128 with "not a git
 * repository" on stderr. Everything else (spawn failures, signal kills, other
 * exit codes, other 128 errors such as dubious-ownership) is "unknown".
 */
export function classifyGitRepositoryProbe(result: GitRepositoryProbeResult): GitRepositoryStatus {
	if (result.ok) {
		return result.stdout.trim() === "true" ? "repository" : "not-repository";
	}
	if (result.exitCode === 128 && result.stderr.toLowerCase().includes(NOT_A_GIT_REPOSITORY_STDERR_MARKER)) {
		return "not-repository";
	}
	return "unknown";
}

async function probeGitRepository(path: string): Promise<GitRepositoryProbeResult> {
	return await runGit(path, ["rev-parse", "--is-inside-work-tree"]);
}

export interface GitRepositoryStatusCheckerOptions {
	cacheTtlMs?: number;
	probe?: (path: string) => Promise<GitRepositoryProbeResult>;
	now?: () => number;
}

export interface GitRepositoryStatusChecker {
	checkGitRepositoryStatus: (path: string) => Promise<GitRepositoryStatus>;
}

/**
 * Create a checker that caches per-path results for a short TTL and dedupes
 * concurrent probes, so reconnect storms do not spawn one git process per
 * project per connection. "unknown" results are cached too: when probes fail
 * because the host is under fork pressure, hammering it with more probes only
 * makes things worse.
 */
export function createGitRepositoryStatusChecker(
	options: GitRepositoryStatusCheckerOptions = {},
): GitRepositoryStatusChecker {
	const cacheTtlMs = options.cacheTtlMs ?? GIT_REPOSITORY_STATUS_CACHE_TTL_MS;
	const probe = options.probe ?? probeGitRepository;
	const now = options.now ?? Date.now;
	const cachedStatusByPath = new Map<string, { status: GitRepositoryStatus; expiresAt: number }>();
	const inFlightChecksByPath = new Map<string, Promise<GitRepositoryStatus>>();

	const checkGitRepositoryStatus = async (path: string): Promise<GitRepositoryStatus> => {
		const cached = cachedStatusByPath.get(path);
		if (cached && cached.expiresAt > now()) {
			return cached.status;
		}
		const inFlight = inFlightChecksByPath.get(path);
		if (inFlight) {
			return await inFlight;
		}
		const check = (async () => {
			let status: GitRepositoryStatus;
			try {
				status = classifyGitRepositoryProbe(await probe(path));
			} catch {
				status = "unknown";
			}
			cachedStatusByPath.set(path, { status, expiresAt: now() + cacheTtlMs });
			return status;
		})().finally(() => {
			inFlightChecksByPath.delete(path);
		});
		inFlightChecksByPath.set(path, check);
		return await check;
	};

	return { checkGitRepositoryStatus };
}

function isErrnoCode(error: unknown, ...codes: string[]): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		"code" in error &&
		typeof (error as NodeJS.ErrnoException).code === "string" &&
		codes.includes((error as NodeJS.ErrnoException).code as string)
	);
}

/**
 * Check whether a path is an existing directory without mistaking transient
 * stat failures for a deleted project. Only ENOENT/ENOTDIR (and a path that
 * exists but is not a directory) are authoritative "not-directory" answers.
 */
export async function checkDirectoryPresence(path: string): Promise<DirectoryPresence> {
	try {
		const info = await stat(path);
		return info.isDirectory() ? "directory" : "not-directory";
	} catch (error) {
		return isErrnoCode(error, "ENOENT", "ENOTDIR") ? "not-directory" : "unknown";
	}
}
