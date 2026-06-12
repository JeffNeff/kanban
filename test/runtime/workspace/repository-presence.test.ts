import { describe, expect, it, vi } from "vitest";

const fsMocks = vi.hoisted(() => ({
	stat: vi.fn(),
}));

vi.mock("node:fs/promises", () => ({
	stat: fsMocks.stat,
}));

import {
	checkDirectoryPresence,
	classifyGitRepositoryProbe,
	createGitRepositoryStatusChecker,
	type GitRepositoryProbeResult,
} from "../../../src/workspace/repository-presence";

function probeResult(overrides: Partial<GitRepositoryProbeResult>): GitRepositoryProbeResult {
	return {
		ok: false,
		stdout: "",
		stderr: "",
		exitCode: -1,
		...overrides,
	};
}

describe("classifyGitRepositoryProbe", () => {
	it("returns repository for a clean exit reporting a work tree", () => {
		expect(classifyGitRepositoryProbe(probeResult({ ok: true, stdout: "true", exitCode: 0 }))).toBe("repository");
	});

	it("returns not-repository for a clean exit reporting no work tree", () => {
		expect(classifyGitRepositoryProbe(probeResult({ ok: true, stdout: "false", exitCode: 0 }))).toBe(
			"not-repository",
		);
	});

	it("returns not-repository for exit 128 with a 'not a git repository' stderr", () => {
		expect(
			classifyGitRepositoryProbe(
				probeResult({
					exitCode: 128,
					stderr: "fatal: not a git repository (or any of the parent directories): .git",
				}),
			),
		).toBe("not-repository");
	});

	it("returns unknown for spawn failures such as EAGAIN under fork pressure", () => {
		// runGit normalizes string errno codes (EAGAIN, ENOENT, ...) to exit code -1.
		expect(classifyGitRepositoryProbe(probeResult({ exitCode: -1, stderr: "spawn git EAGAIN" }))).toBe("unknown");
	});

	it("returns unknown for exit 128 with an unrelated error", () => {
		expect(
			classifyGitRepositoryProbe(
				probeResult({ exitCode: 128, stderr: "fatal: detected dubious ownership in repository" }),
			),
		).toBe("unknown");
	});

	it("returns unknown for other non-zero exit codes", () => {
		expect(classifyGitRepositoryProbe(probeResult({ exitCode: 1, stderr: "unexpected failure" }))).toBe("unknown");
	});
});

describe("createGitRepositoryStatusChecker", () => {
	it("caches results per path within the TTL", async () => {
		let now = 1_000;
		const probe = vi.fn(async () => probeResult({ ok: true, stdout: "true", exitCode: 0 }));
		const checker = createGitRepositoryStatusChecker({ probe, now: () => now, cacheTtlMs: 10_000 });

		await expect(checker.checkGitRepositoryStatus("/repo")).resolves.toBe("repository");
		now += 5_000;
		await expect(checker.checkGitRepositoryStatus("/repo")).resolves.toBe("repository");
		expect(probe).toHaveBeenCalledTimes(1);

		now += 10_000;
		await expect(checker.checkGitRepositoryStatus("/repo")).resolves.toBe("repository");
		expect(probe).toHaveBeenCalledTimes(2);
	});

	it("dedupes concurrent probes for the same path", async () => {
		let resolveProbe: (result: GitRepositoryProbeResult) => void = () => {};
		const probe = vi.fn(
			() =>
				new Promise<GitRepositoryProbeResult>((resolve) => {
					resolveProbe = resolve;
				}),
		);
		const checker = createGitRepositoryStatusChecker({ probe, now: () => 0 });

		const first = checker.checkGitRepositoryStatus("/repo");
		const second = checker.checkGitRepositoryStatus("/repo");
		resolveProbe(probeResult({ ok: true, stdout: "true", exitCode: 0 }));

		await expect(first).resolves.toBe("repository");
		await expect(second).resolves.toBe("repository");
		expect(probe).toHaveBeenCalledTimes(1);
	});

	it("caches results per path, not globally", async () => {
		const probe = vi.fn(async (path: string) =>
			path === "/repo"
				? probeResult({ ok: true, stdout: "true", exitCode: 0 })
				: probeResult({ exitCode: 128, stderr: "fatal: not a git repository" }),
		);
		const checker = createGitRepositoryStatusChecker({ probe, now: () => 0 });

		await expect(checker.checkGitRepositoryStatus("/repo")).resolves.toBe("repository");
		await expect(checker.checkGitRepositoryStatus("/plain-folder")).resolves.toBe("not-repository");
		expect(probe).toHaveBeenCalledTimes(2);
	});

	it("treats a probe that throws as unknown instead of rejecting", async () => {
		const probe = vi.fn(async (): Promise<GitRepositoryProbeResult> => {
			throw new Error("unexpected");
		});
		const checker = createGitRepositoryStatusChecker({ probe, now: () => 0 });

		await expect(checker.checkGitRepositoryStatus("/repo")).resolves.toBe("unknown");
	});
});

describe("checkDirectoryPresence", () => {
	it("returns directory when stat reports a directory", async () => {
		fsMocks.stat.mockResolvedValueOnce({ isDirectory: () => true });
		await expect(checkDirectoryPresence("/projects/one")).resolves.toBe("directory");
	});

	it("returns not-directory when the path is a file", async () => {
		fsMocks.stat.mockResolvedValueOnce({ isDirectory: () => false });
		await expect(checkDirectoryPresence("/projects/file.txt")).resolves.toBe("not-directory");
	});

	it("returns not-directory for ENOENT", async () => {
		fsMocks.stat.mockRejectedValueOnce(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));
		await expect(checkDirectoryPresence("/projects/missing")).resolves.toBe("not-directory");
	});

	it("returns unknown for transient stat failures such as EMFILE", async () => {
		fsMocks.stat.mockRejectedValueOnce(Object.assign(new Error("EMFILE"), { code: "EMFILE" }));
		await expect(checkDirectoryPresence("/projects/one")).resolves.toBe("unknown");
	});
});
