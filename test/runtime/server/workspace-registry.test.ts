import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RuntimeConfigState } from "../../../src/config/runtime-config";
import type { RemovedWorkspaceNotice } from "../../../src/server/workspace-registry";
import type { RuntimeWorkspaceIndexEntry } from "../../../src/state/workspace-state";
import type { DirectoryPresence, GitRepositoryStatus } from "../../../src/workspace/repository-presence";

const workspaceStateMocks = vi.hoisted(() => ({
	listWorkspaceIndexEntries: vi.fn(),
	removeWorkspaceIndexEntry: vi.fn(),
	removeWorkspaceStateFiles: vi.fn(),
	loadWorkspaceContext: vi.fn(),
	loadWorkspaceContextById: vi.fn(),
	loadWorkspaceState: vi.fn(),
	loadWorkspaceBoardByIdCached: vi.fn(),
	mutateWorkspaceState: vi.fn(),
}));

vi.mock("../../../src/state/workspace-state", () => workspaceStateMocks);

vi.mock("../../../src/terminal/session-manager", () => ({
	TerminalSessionManager: class {
		hydrateFromRecord(): void {}
		recoverInterruptedSessionsOnStartup(): never[] {
			return [];
		}
		listSummaries(): never[] {
			return [];
		}
		markInterruptedAndStopAll(): void {}
	},
}));

import {
	type CreateWorkspaceRegistryDependencies,
	createWorkspaceRegistry,
} from "../../../src/server/workspace-registry";

const SERVER_CWD = "/server-cwd";
const PROJECT_ONE: RuntimeWorkspaceIndexEntry = { workspaceId: "ws-1", repoPath: "/projects/one" };
const PROJECT_TWO: RuntimeWorkspaceIndexEntry = { workspaceId: "ws-2", repoPath: "/projects/two" };

const STRIKE_SPACING_MS = 10_000;
const BASE_TIME_MS = 1_700_000_000_000;

const runtimeConfigStub: RuntimeConfigState = {
	globalConfigPath: "/tmp/global-config.json",
	projectConfigPath: null,
	selectedAgentId: "cline",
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

let indexEntries: RuntimeWorkspaceIndexEntry[];

function createDeps(overrides: Partial<CreateWorkspaceRegistryDependencies> = {}): CreateWorkspaceRegistryDependencies {
	return {
		cwd: SERVER_CWD,
		loadGlobalRuntimeConfig: vi.fn(async () => runtimeConfigStub),
		loadRuntimeConfig: vi.fn(async () => runtimeConfigStub),
		checkGitRepositoryStatus: vi.fn(
			async (path: string): Promise<GitRepositoryStatus> => (path === SERVER_CWD ? "not-repository" : "repository"),
		),
		checkDirectoryPresence: vi.fn(async (): Promise<DirectoryPresence> => "directory"),
		...overrides,
	};
}

function gitStatusByPath(statusByPath: Record<string, GitRepositoryStatus>) {
	return vi.fn(async (path: string): Promise<GitRepositoryStatus> => statusByPath[path] ?? "not-repository");
}

describe("workspace registry stream resolution", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(BASE_TIME_MS);
		indexEntries = [PROJECT_ONE, PROJECT_TWO];
		workspaceStateMocks.listWorkspaceIndexEntries.mockReset();
		workspaceStateMocks.listWorkspaceIndexEntries.mockImplementation(async () => [...indexEntries]);
		workspaceStateMocks.removeWorkspaceIndexEntry.mockReset();
		workspaceStateMocks.removeWorkspaceIndexEntry.mockImplementation(async (workspaceId: string) => {
			indexEntries = indexEntries.filter((entry) => entry.workspaceId !== workspaceId);
			return true;
		});
		workspaceStateMocks.removeWorkspaceStateFiles.mockReset();
		workspaceStateMocks.removeWorkspaceStateFiles.mockResolvedValue(undefined);
		workspaceStateMocks.loadWorkspaceState.mockReset();
		workspaceStateMocks.loadWorkspaceState.mockResolvedValue({ sessions: {} });
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("keeps a project and deletes nothing when the git check is unknown", async () => {
		const deps = createDeps({
			checkGitRepositoryStatus: gitStatusByPath({
				[SERVER_CWD]: "not-repository",
				[PROJECT_ONE.repoPath]: "repository",
				[PROJECT_TWO.repoPath]: "unknown",
			}),
		});
		const registry = await createWorkspaceRegistry(deps);

		const resolved = await registry.resolveWorkspaceForStream("ws-2");

		expect(resolved.workspaceId).toBe("ws-2");
		expect(resolved.didPruneProjects).toBe(false);
		expect(workspaceStateMocks.removeWorkspaceIndexEntry).not.toHaveBeenCalled();
		expect(workspaceStateMocks.removeWorkspaceStateFiles).not.toHaveBeenCalled();
	});

	it("keeps a project when the directory check is unknown", async () => {
		const deps = createDeps({
			checkDirectoryPresence: vi.fn(
				async (path: string): Promise<DirectoryPresence> =>
					path === PROJECT_TWO.repoPath ? "unknown" : "directory",
			),
		});
		const registry = await createWorkspaceRegistry(deps);

		const resolved = await registry.resolveWorkspaceForStream("ws-2");

		expect(resolved.workspaceId).toBe("ws-2");
		expect(workspaceStateMocks.removeWorkspaceIndexEntry).not.toHaveBeenCalled();
		expect(workspaceStateMocks.removeWorkspaceStateFiles).not.toHaveBeenCalled();
	});

	it("repeated unknown checks never accumulate toward removal", async () => {
		const deps = createDeps({
			checkGitRepositoryStatus: gitStatusByPath({
				[SERVER_CWD]: "not-repository",
				[PROJECT_ONE.repoPath]: "repository",
				[PROJECT_TWO.repoPath]: "unknown",
			}),
		});
		const registry = await createWorkspaceRegistry(deps);

		for (let sweep = 0; sweep < 6; sweep += 1) {
			await registry.resolveWorkspaceForStream(null);
			vi.setSystemTime(BASE_TIME_MS + (sweep + 1) * STRIKE_SPACING_MS);
		}

		expect(workspaceStateMocks.removeWorkspaceIndexEntry).not.toHaveBeenCalled();
	});

	it("prunes the index entry only after three spaced authoritative negatives and never deletes state files", async () => {
		const deps = createDeps({
			checkGitRepositoryStatus: gitStatusByPath({
				[SERVER_CWD]: "not-repository",
				[PROJECT_ONE.repoPath]: "repository",
				[PROJECT_TWO.repoPath]: "not-repository",
			}),
		});
		const registry = await createWorkspaceRegistry(deps);
		const removedNotices: RemovedWorkspaceNotice[] = [];
		const options = {
			onRemovedWorkspace: (notice: RemovedWorkspaceNotice) => {
				removedNotices.push(notice);
			},
		};

		const firstSweep = await registry.resolveWorkspaceForStream("ws-2", options);
		expect(firstSweep.workspaceId).toBe("ws-2");
		expect(firstSweep.didPruneProjects).toBe(false);

		vi.setSystemTime(BASE_TIME_MS + STRIKE_SPACING_MS);
		const secondSweep = await registry.resolveWorkspaceForStream("ws-2", options);
		expect(secondSweep.didPruneProjects).toBe(false);
		expect(workspaceStateMocks.removeWorkspaceIndexEntry).not.toHaveBeenCalled();

		vi.setSystemTime(BASE_TIME_MS + 2 * STRIKE_SPACING_MS);
		const thirdSweep = await registry.resolveWorkspaceForStream("ws-2", options);
		expect(thirdSweep.didPruneProjects).toBe(true);
		expect(thirdSweep.workspaceId).toBe("ws-1");
		expect(thirdSweep.removedRequestedWorkspacePath).toBe(PROJECT_TWO.repoPath);
		expect(workspaceStateMocks.removeWorkspaceIndexEntry).toHaveBeenCalledTimes(1);
		expect(workspaceStateMocks.removeWorkspaceIndexEntry).toHaveBeenCalledWith("ws-2");
		expect(workspaceStateMocks.removeWorkspaceStateFiles).not.toHaveBeenCalled();
		expect(removedNotices).toHaveLength(1);
		expect(removedNotices[0]?.workspaceId).toBe("ws-2");
	});

	it("counts a reconnect storm as a single strike", async () => {
		const deps = createDeps({
			checkGitRepositoryStatus: gitStatusByPath({
				[SERVER_CWD]: "not-repository",
				[PROJECT_ONE.repoPath]: "repository",
				[PROJECT_TWO.repoPath]: "not-repository",
			}),
		});
		const registry = await createWorkspaceRegistry(deps);

		// Burst of reconnects within one strike window: still one strike.
		for (let sweep = 0; sweep < 5; sweep += 1) {
			await registry.resolveWorkspaceForStream(null);
		}
		vi.setSystemTime(BASE_TIME_MS + STRIKE_SPACING_MS);
		for (let sweep = 0; sweep < 5; sweep += 1) {
			await registry.resolveWorkspaceForStream(null);
		}

		expect(workspaceStateMocks.removeWorkspaceIndexEntry).not.toHaveBeenCalled();
	});

	it("resets the strike counter when the project becomes present again", async () => {
		let projectTwoStatus: GitRepositoryStatus = "not-repository";
		const deps = createDeps({
			checkGitRepositoryStatus: vi.fn(async (path: string): Promise<GitRepositoryStatus> => {
				if (path === PROJECT_TWO.repoPath) {
					return projectTwoStatus;
				}
				return path === SERVER_CWD ? "not-repository" : "repository";
			}),
		});
		const registry = await createWorkspaceRegistry(deps);

		await registry.resolveWorkspaceForStream(null);
		vi.setSystemTime(BASE_TIME_MS + STRIKE_SPACING_MS);
		await registry.resolveWorkspaceForStream(null);

		projectTwoStatus = "repository";
		vi.setSystemTime(BASE_TIME_MS + 2 * STRIKE_SPACING_MS);
		await registry.resolveWorkspaceForStream(null);

		projectTwoStatus = "not-repository";
		vi.setSystemTime(BASE_TIME_MS + 3 * STRIKE_SPACING_MS);
		await registry.resolveWorkspaceForStream(null);
		vi.setSystemTime(BASE_TIME_MS + 4 * STRIKE_SPACING_MS);
		await registry.resolveWorkspaceForStream(null);

		expect(workspaceStateMocks.removeWorkspaceIndexEntry).not.toHaveBeenCalled();
	});

	it("does not flip the global active workspace when a stream requests another project", async () => {
		const registry = await createWorkspaceRegistry(createDeps());
		expect(registry.getActiveWorkspaceId()).toBe("ws-1");

		const resolved = await registry.resolveWorkspaceForStream("ws-2");

		expect(resolved.workspaceId).toBe("ws-2");
		expect(resolved.workspacePath).toBe(PROJECT_TWO.repoPath);
		expect(registry.getActiveWorkspaceId()).toBe("ws-1");
	});

	it("repairs the active workspace once its project is confirmed missing", async () => {
		const deps = createDeps({
			checkDirectoryPresence: vi.fn(
				async (path: string): Promise<DirectoryPresence> =>
					path === PROJECT_ONE.repoPath ? "not-directory" : "directory",
			),
		});
		const registry = await createWorkspaceRegistry(deps);
		expect(registry.getActiveWorkspaceId()).toBe("ws-1");
		const removedNotices: RemovedWorkspaceNotice[] = [];
		const options = {
			onRemovedWorkspace: (notice: RemovedWorkspaceNotice) => {
				removedNotices.push(notice);
			},
		};

		await registry.resolveWorkspaceForStream(null, options);
		vi.setSystemTime(BASE_TIME_MS + STRIKE_SPACING_MS);
		await registry.resolveWorkspaceForStream(null, options);
		expect(registry.getActiveWorkspaceId()).toBe("ws-1");

		vi.setSystemTime(BASE_TIME_MS + 2 * STRIKE_SPACING_MS);
		const resolved = await registry.resolveWorkspaceForStream(null, options);

		expect(resolved.workspaceId).toBe("ws-2");
		expect(registry.getActiveWorkspaceId()).toBe("ws-2");
		expect(removedNotices).toHaveLength(1);
		expect(removedNotices[0]?.message).toContain("no longer exists on disk");
		expect(workspaceStateMocks.removeWorkspaceStateFiles).not.toHaveBeenCalled();
	});
});
