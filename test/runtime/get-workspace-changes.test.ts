import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { getWorkspaceChanges, getWorkspaceChangesBetweenRefs } from "../../src/workspace/get-workspace-changes";
import { createGitTestEnv } from "../utilities/git-env";
import { createTempDir } from "../utilities/temp-dir";

function runGit(cwd: string, args: string[]): string {
	const result = spawnSync("git", args, {
		cwd,
		encoding: "utf8",
		env: createGitTestEnv(),
	});
	if (result.status !== 0) {
		throw new Error(result.stderr || result.stdout || `git ${args.join(" ")} failed`);
	}
	return result.stdout.trim();
}

function initRepository(path: string): void {
	runGit(path, ["init", "-q"]);
	runGit(path, ["config", "user.name", "Test User"]);
	runGit(path, ["config", "user.email", "test@example.com"]);
}

function commitAll(cwd: string, message: string): string {
	runGit(cwd, ["add", "."]);
	runGit(cwd, ["commit", "-qm", message]);
	return runGit(cwd, ["rev-parse", "HEAD"]);
}

describe.sequential("getWorkspaceChanges", () => {
	it("loads full text for every file by default", async () => {
		const { path: repoPath, cleanup } = createTempDir("kanban-changes-full-");
		try {
			initRepository(repoPath);
			writeFileSync(join(repoPath, "tracked.txt"), "hello\nworld\n", "utf8");
			commitAll(repoPath, "init");
			writeFileSync(join(repoPath, "tracked.txt"), "hello\nthere\nfriend\n", "utf8");
			writeFileSync(join(repoPath, "untracked.txt"), "one\ntwo\n", "utf8");

			const response = await getWorkspaceChanges(repoPath);

			expect(response.truncated).toBe(false);
			expect(response.totalFileCount).toBe(2);
			expect(response.stateKey).toBeTruthy();
			expect(response.files.map((file) => file.path)).toEqual(["tracked.txt", "untracked.txt"]);
			const tracked = response.files[0];
			expect(tracked).toMatchObject({
				status: "modified",
				additions: 2,
				deletions: 1,
			});
			expect(tracked?.textOmitted).toBeUndefined();
			expect(tracked?.oldText).toContain("world");
			expect(tracked?.newText).toContain("friend");
			const untracked = response.files[1];
			expect(untracked).toMatchObject({
				status: "untracked",
				additions: 3,
				deletions: 0,
			});
			expect(untracked?.newText).toContain("two");
		} finally {
			cleanup();
		}
	});

	it("omits text in lazy mode except for the requested file and accumulates loaded text", async () => {
		const { path: repoPath, cleanup } = createTempDir("kanban-changes-lazy-");
		try {
			initRepository(repoPath);
			writeFileSync(join(repoPath, "a.txt"), "alpha\n", "utf8");
			writeFileSync(join(repoPath, "b.txt"), "beta\n", "utf8");
			commitAll(repoPath, "init");
			writeFileSync(join(repoPath, "a.txt"), "alpha-2\n", "utf8");
			writeFileSync(join(repoPath, "b.txt"), "beta-2\n", "utf8");

			const metadataOnly = await getWorkspaceChanges(repoPath, { lazyText: true });
			expect(metadataOnly.files).toHaveLength(2);
			for (const file of metadataOnly.files) {
				expect(file.textOmitted).toBe(true);
				expect(file.omitReason).toBe("not-loaded");
				expect(file.oldText).toBeNull();
				expect(file.newText).toBeNull();
			}

			const withSelected = await getWorkspaceChanges(repoPath, { lazyText: true, textPath: "a.txt" });
			const selected = withSelected.files.find((file) => file.path === "a.txt");
			const unselected = withSelected.files.find((file) => file.path === "b.txt");
			expect(selected?.textOmitted).toBeUndefined();
			expect(selected?.oldText).toContain("alpha");
			expect(selected?.newText).toContain("alpha-2");
			expect(unselected?.textOmitted).toBe(true);

			// Text accumulates per state key: loading b.txt keeps a.txt loaded.
			const withBoth = await getWorkspaceChanges(repoPath, { lazyText: true, textPath: "b.txt" });
			expect(withBoth.files.find((file) => file.path === "a.txt")?.textOmitted).toBeUndefined();
			expect(withBoth.files.find((file) => file.path === "b.txt")?.newText).toContain("beta-2");
		} finally {
			cleanup();
		}
	});

	it("short-circuits with an unchanged stub when the client echoes the current state key", async () => {
		const { path: repoPath, cleanup } = createTempDir("kanban-changes-unchanged-");
		try {
			initRepository(repoPath);
			writeFileSync(join(repoPath, "a.txt"), "alpha\n", "utf8");
			commitAll(repoPath, "init");
			writeFileSync(join(repoPath, "a.txt"), "alpha-2\n", "utf8");

			const first = await getWorkspaceChanges(repoPath, { lazyText: true });
			expect(first.stateKey).toBeTruthy();

			const second = await getWorkspaceChanges(repoPath, {
				lazyText: true,
				knownStateKey: first.stateKey,
			});
			expect(second.unchanged).toBe(true);
			expect(second.files).toHaveLength(0);
			expect(second.stateKey).toBe(first.stateKey);

			// A real change invalidates the echoed key and yields a fresh payload.
			writeFileSync(join(repoPath, "a.txt"), "alpha-3\n", "utf8");
			const third = await getWorkspaceChanges(repoPath, {
				lazyText: true,
				knownStateKey: first.stateKey,
				textPath: "a.txt",
			});
			expect(third.unchanged).toBeUndefined();
			expect(third.stateKey).not.toBe(first.stateKey);
			expect(third.files.find((file) => file.path === "a.txt")?.newText).toContain("alpha-3");
		} finally {
			cleanup();
		}
	});

	it("returns a truncated response when the change set exceeds the file cap", async () => {
		const { path: repoPath, cleanup } = createTempDir("kanban-changes-truncated-");
		try {
			initRepository(repoPath);
			writeFileSync(join(repoPath, "base.txt"), "base\n", "utf8");
			commitAll(repoPath, "init");
			for (let index = 0; index < 251; index += 1) {
				writeFileSync(join(repoPath, `file-${String(index).padStart(3, "0")}.txt`), `${index}\n`, "utf8");
			}

			const response = await getWorkspaceChanges(repoPath, { lazyText: true });
			expect(response.truncated).toBe(true);
			expect(response.totalFileCount).toBe(251);
			expect(response.files).toHaveLength(0);
			expect(response.warning).toContain("Too many changes");
			expect(response.stateKey).toBeTruthy();

			const echoed = await getWorkspaceChanges(repoPath, {
				lazyText: true,
				knownStateKey: response.stateKey,
			});
			expect(echoed.unchanged).toBe(true);
		} finally {
			cleanup();
		}
	});

	it("excludes binary files from text loading using numstat markers", async () => {
		const { path: repoPath, cleanup } = createTempDir("kanban-changes-binary-");
		try {
			initRepository(repoPath);
			writeFileSync(join(repoPath, "blob.bin"), Buffer.from([0, 1, 2, 3, 0, 255]));
			commitAll(repoPath, "init");
			writeFileSync(join(repoPath, "blob.bin"), Buffer.from([0, 9, 9, 9, 0, 254, 7]));

			const response = await getWorkspaceChanges(repoPath, { lazyText: true, textPath: "blob.bin" });
			const file = response.files.find((entry) => entry.path === "blob.bin");
			expect(file?.textOmitted).toBe(true);
			expect(file?.omitReason).toBe("binary");
			expect(file?.oldText).toBeNull();
			expect(file?.newText).toBeNull();
		} finally {
			cleanup();
		}
	});
});

describe.sequential("getWorkspaceChangesBetweenRefs", () => {
	it("supports lazy text and unchanged echo between two refs", async () => {
		const { path: repoPath, cleanup } = createTempDir("kanban-changes-range-");
		try {
			initRepository(repoPath);
			writeFileSync(join(repoPath, "a.txt"), "alpha\n", "utf8");
			const firstCommit = commitAll(repoPath, "first");
			writeFileSync(join(repoPath, "a.txt"), "alpha\nbeta\n", "utf8");
			const secondCommit = commitAll(repoPath, "second");

			const metadataOnly = await getWorkspaceChangesBetweenRefs({
				cwd: repoPath,
				fromRef: firstCommit,
				toRef: secondCommit,
				options: { lazyText: true },
			});
			expect(metadataOnly.files).toHaveLength(1);
			expect(metadataOnly.files[0]).toMatchObject({
				path: "a.txt",
				status: "modified",
				additions: 1,
				deletions: 0,
				textOmitted: true,
			});

			const withText = await getWorkspaceChangesBetweenRefs({
				cwd: repoPath,
				fromRef: firstCommit,
				toRef: secondCommit,
				options: { lazyText: true, textPath: "a.txt" },
			});
			expect(withText.files[0]?.oldText).toContain("alpha");
			expect(withText.files[0]?.newText).toContain("beta");

			const echoed = await getWorkspaceChangesBetweenRefs({
				cwd: repoPath,
				fromRef: firstCommit,
				toRef: secondCommit,
				options: { lazyText: true, knownStateKey: withText.stateKey },
			});
			expect(echoed.unchanged).toBe(true);
		} finally {
			cleanup();
		}
	});
});
