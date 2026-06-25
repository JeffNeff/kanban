import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { LockOptions } from "proper-lockfile";
import * as lockfile from "proper-lockfile";

const DEFAULT_LOCK_STALE_MS = 10_000;
const DEFAULT_LOCK_RETRIES: NonNullable<LockOptions["retries"]> = {
	retries: 200,
	factor: 1,
	minTimeout: 25,
	maxTimeout: 50,
	randomize: false,
};

export interface LockWaitProgress {
	/** Milliseconds elapsed since this acquisition started waiting. */
	elapsedMs: number;
	/** Number of contended attempts so far. */
	attempts: number;
}

interface BaseLockRequest {
	path: string;
	staleMs?: number;
	retries?: LockOptions["retries"];
	onCompromised?: LockOptions["onCompromised"];
	/**
	 * When true, contention (ELOCKED) never fails the acquisition. The lock is
	 * retried indefinitely until it can be held — or until the current holder's
	 * lockfile goes stale and is reclaimed. Use for operations that must queue
	 * rather than hard-fail under heavy concurrency (e.g. task worktree setup when
	 * many tasks start at once), where the previous fixed retry budget caused
	 * queued callers to throw ELOCKED.
	 */
	waitForever?: boolean;
	/**
	 * Invoked while waiting for a contended `waitForever` lock so callers can
	 * surface "still waiting" progress. Never invoked once the lock is held, and
	 * never invoked for non-`waitForever` requests.
	 */
	onWaiting?: (progress: LockWaitProgress) => void;
}

export interface FileLockRequest extends BaseLockRequest {
	type?: "file";
	lockfilePath?: string;
}

export interface DirectoryLockRequest extends BaseLockRequest {
	type: "directory";
	lockfileName?: string;
	lockfilePath?: string;
}

export type LockRequest = FileLockRequest | DirectoryLockRequest;

interface NormalizedLockRequest {
	path: string;
	lockfilePath: string;
	options: LockOptions;
	sortKey: string;
	waitForever: boolean;
	onWaiting?: (progress: LockWaitProgress) => void;
}

// How long to pause between contended attempts for a `waitForever` lock. Each
// underlying proper-lockfile attempt already spends its own retry budget (and
// reclaims a stale lock) before throwing ELOCKED, so this only paces the outer
// loop; it does not gate stale-lock recovery.
const WAIT_FOREVER_RETRY_DELAY_MS = 250;

function isLockedError(error: unknown): boolean {
	return (
		typeof error === "object" && error !== null && "code" in error && (error as { code?: unknown }).code === "ELOCKED"
	);
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface AtomicTextWriteOptions {
	lock?: LockRequest | null;
	executable?: boolean;
	/**
	 * POSIX permission bits applied to the file. The temp file is created with this
	 * mode (so a secret never lands on disk at the umask-default 0o644 before a
	 * later chmod), and the mode is re-asserted after rename and on the
	 * unchanged-content fast path. Use 0o600 for credential files.
	 */
	mode?: number;
}

const compromisedLockfilePaths = new Set<string>();

function createDefaultOnCompromisedHandler(lockfilePath: string): NonNullable<LockOptions["onCompromised"]> {
	return (error) => {
		// proper-lockfile invokes onCompromised from a timer callback, where its
		// default handler rethrows and kills the whole process. It also marks the
		// lock as released before calling this, so there is no lockfile cleanup to
		// do here — just record the compromise and keep the process alive.
		compromisedLockfilePaths.add(lockfilePath);
		const message = error instanceof Error ? error.message : String(error);
		process.stderr.write(`[kanban] File lock compromised; continuing without it: ${lockfilePath} (${message})\n`);
	};
}

function createLockOptions(request: LockRequest, lockfilePath: string): LockOptions {
	return {
		stale: request.staleMs ?? DEFAULT_LOCK_STALE_MS,
		retries: request.retries ?? DEFAULT_LOCK_RETRIES,
		realpath: false,
		lockfilePath,
		onCompromised: request.onCompromised ?? createDefaultOnCompromisedHandler(lockfilePath),
	};
}

async function readFileIfExists(path: string): Promise<string | null> {
	try {
		return await readFile(path, "utf8");
	} catch (error) {
		if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
			return null;
		}
		throw error;
	}
}

export class LockedFileSystem {
	private async normalizeLockRequest(request: LockRequest): Promise<NormalizedLockRequest> {
		if (request.type === "directory") {
			await mkdir(request.path, { recursive: true });
			const lockfilePath = request.lockfilePath ?? join(request.path, request.lockfileName ?? ".lock");
			return {
				path: request.path,
				lockfilePath,
				options: createLockOptions(request, lockfilePath),
				sortKey: lockfilePath,
				waitForever: request.waitForever ?? false,
				onWaiting: request.onWaiting,
			};
		}

		await mkdir(dirname(request.path), { recursive: true });
		const lockfilePath = request.lockfilePath ?? `${request.path}.lock`;
		return {
			path: request.path,
			lockfilePath,
			options: createLockOptions(request, lockfilePath),
			sortKey: lockfilePath,
			waitForever: request.waitForever ?? false,
			onWaiting: request.onWaiting,
		};
	}

	private async acquireLock(request: NormalizedLockRequest): Promise<() => Promise<void>> {
		if (!request.waitForever) {
			return await lockfile.lock(request.path, request.options);
		}
		const startedAt = Date.now();
		let attempts = 0;
		for (;;) {
			try {
				return await lockfile.lock(request.path, request.options);
			} catch (error) {
				if (!isLockedError(error)) {
					throw error;
				}
				attempts += 1;
				request.onWaiting?.({ elapsedMs: Date.now() - startedAt, attempts });
				await delay(WAIT_FOREVER_RETRY_DELAY_MS);
			}
		}
	}

	async withLock<T>(request: LockRequest, operation: () => Promise<T>): Promise<T> {
		return await this.withLocks([request], operation);
	}

	async withLocks<T>(requests: readonly LockRequest[], operation: () => Promise<T>): Promise<T> {
		const normalizedRequests = await Promise.all(
			requests.map(async (request) => await this.normalizeLockRequest(request)),
		);
		const orderedRequests = normalizedRequests
			.slice()
			.sort((left, right) => left.sortKey.localeCompare(right.sortKey));
		const heldLocks: Array<{ lockfilePath: string; release: () => Promise<void> }> = [];
		try {
			for (const request of orderedRequests) {
				heldLocks.push({
					lockfilePath: request.lockfilePath,
					release: await this.acquireLock(request),
				});
			}
			return await operation();
		} finally {
			for (const heldLock of heldLocks.reverse()) {
				try {
					await heldLock.release();
				} catch (error) {
					// A compromised lock is already marked released by proper-lockfile,
					// so releasing it rejects with ERELEASED. Release failures must not
					// mask the operation result or crash the server.
					const wasCompromised = compromisedLockfilePaths.delete(heldLock.lockfilePath);
					if (!wasCompromised) {
						const message = error instanceof Error ? error.message : String(error);
						process.stderr.write(`[kanban] Failed to release file lock: ${heldLock.lockfilePath} (${message})\n`);
					}
				}
			}
		}
	}

	async writeTextFileAtomic(path: string, content: string, options: AtomicTextWriteOptions = {}): Promise<void> {
		const lockRequest: LockRequest | null =
			options.lock === undefined
				? {
						path,
						type: "file" as const,
					}
				: options.lock;
		const writeOperation = async () => {
			const existingContent = await readFileIfExists(path);
			if (existingContent === content) {
				if (options.executable) {
					await chmod(path, 0o755);
				}
				// Re-assert the restricted mode even when the content is unchanged, so a
				// legacy file written before `mode` was honored gets tightened.
				if (options.mode !== undefined) {
					await chmod(path, options.mode);
				}
				return;
			}
			await mkdir(dirname(path), { recursive: true });
			const tempPath = `${path}.tmp.${process.pid}.${Date.now()}.${randomUUID()}`;
			// Create the temp file with the target mode up front (0o600 is umask-safe)
			// so a secret is never briefly readable at 0o644 before a post-hoc chmod.
			await writeFile(
				tempPath,
				content,
				options.mode !== undefined ? { encoding: "utf8", mode: options.mode } : "utf8",
			);
			await rename(tempPath, path);
			if (options.executable) {
				await chmod(path, 0o755);
			}
			if (options.mode !== undefined) {
				await chmod(path, options.mode);
			}
		};
		if (lockRequest) {
			await this.withLock(lockRequest, writeOperation);
			return;
		}
		await writeOperation();
	}

	async writeJsonFileAtomic(
		path: string,
		payload: unknown,
		options: Omit<AtomicTextWriteOptions, "executable"> = {},
	): Promise<void> {
		await this.writeTextFileAtomic(path, JSON.stringify(payload, null, 2), options);
	}

	async removePath(path: string, options: { lock: LockRequest; recursive?: boolean; force?: boolean }): Promise<void> {
		await this.withLock(options.lock, async () => {
			await rm(path, {
				recursive: options.recursive,
				force: options.force,
			});
		});
	}
}

export const lockedFileSystem = new LockedFileSystem();
