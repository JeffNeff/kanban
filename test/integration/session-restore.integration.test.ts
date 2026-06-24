import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { RuntimeConfigState } from "../../src/config/runtime-config";
import type { RuntimeBoardData, RuntimeTaskSessionSummary } from "../../src/core/api-contract";
import { createWorkspaceRegistry } from "../../src/server/workspace-registry";
import { loadWorkspaceState, saveWorkspaceState } from "../../src/state/workspace-state";
import type { DirectoryPresence, GitRepositoryStatus } from "../../src/workspace/repository-presence";
import { createGitTestEnv } from "../utilities/git-env";
import { createTempDir } from "../utilities/temp-dir";

async function withTemporaryHome<T>(run: () => Promise<T>): Promise<T> {
	const { path: tempHome, cleanup } = createTempDir("kanban-home-session-restore-");
	const previousHome = process.env.HOME;
	const previousUserProfile = process.env.USERPROFILE;
	process.env.HOME = tempHome;
	process.env.USERPROFILE = tempHome;
	try {
		return await run();
	} finally {
		if (previousHome === undefined) {
			delete process.env.HOME;
		} else {
			process.env.HOME = previousHome;
		}
		if (previousUserProfile === undefined) {
			delete process.env.USERPROFILE;
		} else {
			process.env.USERPROFILE = previousUserProfile;
		}
		cleanup();
	}
}

function initGitRepository(path: string): void {
	const init = spawnSync("git", ["init"], { cwd: path, stdio: "ignore", env: createGitTestEnv() });
	if (init.status !== 0) {
		throw new Error(`Failed to initialize git repository at ${path}`);
	}
}

function createCard(taskId: string) {
	return {
		id: taskId,
		title: `Task ${taskId}`,
		prompt: `Task ${taskId}`,
		startInPlanMode: false,
		baseRef: "main",
		agentId: "codex" as const,
		createdAt: Date.now(),
		updatedAt: Date.now(),
	};
}

function createBoard(): RuntimeBoardData {
	return {
		columns: [
			{ id: "backlog", title: "Backlog", cards: [] },
			{ id: "in_progress", title: "In Progress", cards: [createCard("run-task")] },
			{ id: "review", title: "Review", cards: [createCard("review-task")] },
			{ id: "trash", title: "Done", cards: [] },
		],
		dependencies: [],
		threads: [],
	};
}

function createSession(taskId: string, state: RuntimeTaskSessionSummary["state"]): RuntimeTaskSessionSummary {
	return {
		taskId,
		state,
		agentId: "codex",
		workspacePath: `/tmp/${taskId}`,
		pid: 4321,
		startedAt: Date.now() - 1_000,
		updatedAt: Date.now(),
		lastOutputAt: Date.now(),
		reviewReason: state === "awaiting_review" ? "hook" : null,
		exitCode: null,
		lastHookAt: null,
		latestHookActivity: null,
	};
}

function createRuntimeConfigStub(): RuntimeConfigState {
	return {
		globalConfigPath: "/tmp/global-config.json",
		projectConfigPath: null,
		selectedAgentId: "codex",
		selectedShortcutLabel: null,
		agentAutonomousModeEnabled: true,
		readyForReviewNotificationsEnabled: true,
		shortcuts: [],
		commitPromptTemplate: "",
		openPrPromptTemplate: "",
		reviewMergePromptTemplate: "",
		commitPromptTemplateDefault: "",
		openPrPromptTemplateDefault: "",
		reviewMergePromptTemplateDefault: "",
		jarvisEnabled: false,
		jarvisRealtimeProvider: "gemini-live",
		jarvisRealtimeModel: "",
		jarvisVertexRegion: "",
		jarvisVoice: "",
		jarvisProactiveEnabled: false,
		jarvisAllowDestructiveActions: false,
	};
}

describe.sequential("session restore after restart", () => {
	it("recovers in-progress and review sessions in place when the server restarts (#411)", async () => {
		await withTemporaryHome(async () => {
			const { path: sandboxRoot, cleanup } = createTempDir("kanban-session-restore-");
			try {
				const projectPath = join(sandboxRoot, "project");
				mkdirSync(projectPath, { recursive: true });
				initGitRepository(projectPath);

				// Simulate the persisted state left behind by a crash: in-flight
				// sessions still recorded as running / awaiting_review.
				const initial = await loadWorkspaceState(projectPath);
				await saveWorkspaceState(projectPath, {
					board: createBoard(),
					sessions: {
						"run-task": createSession("run-task", "running"),
						"review-task": createSession("review-task", "awaiting_review"),
					},
					expectedRevision: initial.revision,
				});

				// Boot a fresh registry — this is the "restart": it hydrates the
				// persisted sessions and runs startup recovery.
				const registry = await createWorkspaceRegistry({
					cwd: projectPath,
					loadGlobalRuntimeConfig: async () => createRuntimeConfigStub(),
					loadRuntimeConfig: async () => createRuntimeConfigStub(),
					checkGitRepositoryStatus: async (path: string): Promise<GitRepositoryStatus> =>
						path === projectPath ? "repository" : "not-repository",
					checkDirectoryPresence: async (): Promise<DirectoryPresence> => "directory",
				});

				const workspaceId = registry.getActiveWorkspaceId();
				expect(workspaceId).toBeTruthy();

				const snapshot = await registry.buildWorkspaceStateSnapshot(workspaceId ?? "", projectPath);

				const columnIds = (columnId: string) =>
					(snapshot.board.columns.find((column) => column.id === columnId)?.cards ?? [])
						.map((card) => card.id)
						.sort();

				// Cards stay in their columns; none are evaporated to Done.
				expect(columnIds("in_progress")).toEqual(["run-task"]);
				expect(columnIds("review")).toEqual(["review-task"]);
				expect(columnIds("trash")).toEqual([]);

				// The running session is now interrupted-but-resumable.
				expect(snapshot.sessions["run-task"]?.state).toBe("interrupted");
				expect(snapshot.sessions["run-task"]?.pid).toBeNull();
				expect(snapshot.sessions["run-task"]?.recovery).toMatchObject({
					resumeColumn: "in_progress",
					restoreResult: "pending",
				});

				// The review session stays in review and remains resumable.
				expect(snapshot.sessions["review-task"]?.state).toBe("awaiting_review");
				expect(snapshot.sessions["review-task"]?.recovery).toMatchObject({
					resumeColumn: "review",
					restoreResult: "pending",
				});

				// Recovery is persisted back to disk so other readers agree.
				const persisted = await loadWorkspaceState(projectPath);
				expect(persisted.sessions["run-task"]?.state).toBe("interrupted");
				expect(persisted.sessions["run-task"]?.recovery?.resumeColumn).toBe("in_progress");
				expect(persisted.sessions["review-task"]?.recovery?.resumeColumn).toBe("review");
			} finally {
				cleanup();
			}
		});
	}, 30_000);
});
