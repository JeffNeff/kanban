import { chmodSync, statSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";

import { createTempDir } from "../utilities/temp-dir";

const lockfileMocks = vi.hoisted(() => ({
	lock: vi.fn(),
	release: vi.fn(async () => {}),
}));

vi.mock("proper-lockfile", () => ({
	lock: lockfileMocks.lock,
}));

import { LockedFileSystem } from "../../src/fs/locked-file-system";

function getLockOptions(callIndex = 0): Record<string, unknown> {
	return lockfileMocks.lock.mock.calls[callIndex]?.[1] as Record<string, unknown>;
}

describe("LockedFileSystem", () => {
	let stderrSpy: MockInstance<typeof process.stderr.write>;

	beforeEach(() => {
		lockfileMocks.release.mockReset();
		lockfileMocks.release.mockResolvedValue(undefined);
		lockfileMocks.lock.mockReset();
		lockfileMocks.lock.mockResolvedValue(lockfileMocks.release);
		stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
	});

	afterEach(() => {
		vi.restoreAllMocks();
	});

	it("defaults onCompromised to a non-throwing handler when none is provided", async () => {
		const tempDir = createTempDir("kanban-locked-fs-");
		try {
			const filePath = join(tempDir.path, "state.json");
			const lockedFileSystem = new LockedFileSystem();

			await lockedFileSystem.withLock({ path: filePath, type: "file" }, async () => {});

			expect(lockfileMocks.lock).toHaveBeenCalledTimes(1);
			const options = getLockOptions();
			expect(typeof options.onCompromised).toBe("function");
			const onCompromised = options.onCompromised as (error: Error) => void;
			// proper-lockfile invokes this from a timer callback: a throw here
			// becomes an uncaught exception that kills the whole process.
			expect(() => onCompromised(new Error("ECOMPROMISED test"))).not.toThrow();
			expect(stderrSpy).toHaveBeenCalledTimes(1);
			expect(String(stderrSpy.mock.calls[0]?.[0])).toContain("File lock compromised");
		} finally {
			tempDir.cleanup();
		}
	});

	it("forwards onCompromised when a handler is provided", async () => {
		const tempDir = createTempDir("kanban-locked-fs-");
		try {
			const filePath = join(tempDir.path, "state.json");
			const lockedFileSystem = new LockedFileSystem();
			const onCompromised = vi.fn();

			await lockedFileSystem.withLock({ path: filePath, type: "file", onCompromised }, async () => {});

			const options = getLockOptions();
			expect(options.onCompromised).toBe(onCompromised);
		} finally {
			tempDir.cleanup();
		}
	});

	it("resolves withLock when releasing a compromised lock rejects with ERELEASED", async () => {
		const tempDir = createTempDir("kanban-locked-fs-");
		try {
			const filePath = join(tempDir.path, "state.json");
			const lockedFileSystem = new LockedFileSystem();
			lockfileMocks.release.mockRejectedValue(
				Object.assign(new Error("Lock is already released"), { code: "ERELEASED" }),
			);

			const result = await lockedFileSystem.withLock({ path: filePath, type: "file" }, async () => {
				// Simulate proper-lockfile compromising the lock mid-operation.
				const onCompromised = getLockOptions().onCompromised as (error: Error) => void;
				onCompromised(Object.assign(new Error("Unable to update lock"), { code: "ECOMPROMISED" }));
				return "operation-result";
			});

			expect(result).toBe("operation-result");
			expect(lockfileMocks.release).toHaveBeenCalledTimes(1);
			// The compromise was already reported via the default handler; the
			// expected ERELEASED rejection must not produce an extra warning.
			expect(stderrSpy).toHaveBeenCalledTimes(1);
			expect(String(stderrSpy.mock.calls[0]?.[0])).toContain("File lock compromised");
		} finally {
			tempDir.cleanup();
		}
	});

	it("logs and resolves when release fails without a recorded compromise", async () => {
		const tempDir = createTempDir("kanban-locked-fs-");
		try {
			const filePath = join(tempDir.path, "state.json");
			const lockedFileSystem = new LockedFileSystem();
			lockfileMocks.release.mockRejectedValue(new Error("EPERM: cannot remove lockfile"));

			const result = await lockedFileSystem.withLock({ path: filePath, type: "file" }, async () => "ok");

			expect(result).toBe("ok");
			expect(stderrSpy).toHaveBeenCalledTimes(1);
			expect(String(stderrSpy.mock.calls[0]?.[0])).toContain("Failed to release file lock");
		} finally {
			tempDir.cleanup();
		}
	});

	it("propagates the operation error even when release also rejects", async () => {
		const tempDir = createTempDir("kanban-locked-fs-");
		try {
			const filePath = join(tempDir.path, "state.json");
			const lockedFileSystem = new LockedFileSystem();
			lockfileMocks.release.mockRejectedValue(
				Object.assign(new Error("Lock is already released"), { code: "ERELEASED" }),
			);

			await expect(
				lockedFileSystem.withLock({ path: filePath, type: "file" }, async () => {
					throw new Error("operation failed");
				}),
			).rejects.toThrow("operation failed");
		} finally {
			tempDir.cleanup();
		}
	});

	it("retries indefinitely on ELOCKED when waitForever is set, reporting progress", async () => {
		const tempDir = createTempDir("kanban-locked-fs-");
		try {
			const filePath = join(tempDir.path, "state.json");
			const lockedFileSystem = new LockedFileSystem();
			const elocked = Object.assign(new Error("Lock file is already being held"), { code: "ELOCKED" });
			lockfileMocks.lock
				.mockReset()
				.mockRejectedValueOnce(elocked)
				.mockRejectedValueOnce(elocked)
				.mockResolvedValueOnce(lockfileMocks.release);
			const onWaiting = vi.fn();
			const operation = vi.fn(async () => "done");

			const result = await lockedFileSystem.withLock(
				{ path: filePath, type: "file", waitForever: true, onWaiting },
				operation,
			);

			expect(result).toBe("done");
			expect(lockfileMocks.lock).toHaveBeenCalledTimes(3);
			expect(operation).toHaveBeenCalledTimes(1);
			expect(onWaiting).toHaveBeenCalledTimes(2);
			expect(onWaiting.mock.calls[0]?.[0]).toMatchObject({ attempts: 1 });
			expect(onWaiting.mock.calls[1]?.[0]).toMatchObject({ attempts: 2 });
		} finally {
			tempDir.cleanup();
		}
	});

	it("rethrows a non-ELOCKED error immediately even when waitForever is set", async () => {
		const tempDir = createTempDir("kanban-locked-fs-");
		try {
			const filePath = join(tempDir.path, "state.json");
			const lockedFileSystem = new LockedFileSystem();
			lockfileMocks.lock.mockReset().mockRejectedValue(new Error("EACCES: permission denied"));
			const onWaiting = vi.fn();

			await expect(
				lockedFileSystem.withLock({ path: filePath, type: "file", waitForever: true, onWaiting }, async () => "x"),
			).rejects.toThrow("EACCES");
			expect(lockfileMocks.lock).toHaveBeenCalledTimes(1);
			expect(onWaiting).not.toHaveBeenCalled();
		} finally {
			tempDir.cleanup();
		}
	});

	it("writeJsonFileAtomic honors the mode option so a secret is never created at a looser mode", async () => {
		if (process.platform === "win32") {
			return;
		}
		const tempDir = createTempDir("kanban-locked-fs-");
		try {
			const filePath = join(tempDir.path, "secret.json");
			const lockedFileSystem = new LockedFileSystem();

			// Fresh create: the file must end up at exactly 0o600 (and, because the temp
			// file is created with the mode up front, never transiently at 0o644).
			await lockedFileSystem.writeJsonFileAtomic(filePath, { apiKey: "sk-secret" }, { lock: null, mode: 0o600 });
			expect(statSync(filePath).mode & 0o777).toBe(0o600);

			// Unchanged-content fast path re-asserts the mode: loosen it, write the same
			// content, and it must be tightened back to 0o600 without a content rewrite.
			chmodSync(filePath, 0o644);
			await lockedFileSystem.writeJsonFileAtomic(filePath, { apiKey: "sk-secret" }, { lock: null, mode: 0o600 });
			expect(statSync(filePath).mode & 0o777).toBe(0o600);
		} finally {
			tempDir.cleanup();
		}
	});
});
