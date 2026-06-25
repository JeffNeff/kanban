import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
	RuntimeBoardData,
	RuntimeTaskSessionSummary,
	RuntimeWorkspaceChangesResponse,
	RuntimeWorkspaceStateResponse,
} from "../../../src/core/api-contract";
import type * as WorkspaceStateModule from "../../../src/state/workspace-state";

const workspaceTaskWorktreeMocks = vi.hoisted(() => ({
	resolveTaskCwd: vi.fn(),
}));

const workspaceChangesMocks = vi.hoisted(() => ({
	createEmptyWorkspaceChangesResponse: vi.fn(),
	getWorkspaceChanges: vi.fn(),
	getWorkspaceChangesBetweenRefs: vi.fn(),
	getWorkspaceChangesFromRef: vi.fn(),
}));

const workspaceStateMocks = vi.hoisted(() => ({
	mutateWorkspaceState: vi.fn(),
}));

vi.mock("../../../src/workspace/task-worktree.js", () => ({
	deleteTaskWorktree: vi.fn(),
	ensureTaskWorktreeIfDoesntExist: vi.fn(),
	getTaskWorkspaceInfo: vi.fn(),
	resolveTaskCwd: workspaceTaskWorktreeMocks.resolveTaskCwd,
}));

vi.mock("../../../src/workspace/get-workspace-changes.js", () => ({
	createEmptyWorkspaceChangesResponse: workspaceChangesMocks.createEmptyWorkspaceChangesResponse,
	getWorkspaceChanges: workspaceChangesMocks.getWorkspaceChanges,
	getWorkspaceChangesBetweenRefs: workspaceChangesMocks.getWorkspaceChangesBetweenRefs,
	getWorkspaceChangesFromRef: workspaceChangesMocks.getWorkspaceChangesFromRef,
}));

// Preserve the real workspace-state module (helpers, conflict error) and override
// only the atomic mutation primitive so the board-thread handlers run against an
// in-memory board instead of touching disk.
vi.mock("../../../src/state/workspace-state.js", async (importActual) => {
	const actual = await importActual<typeof WorkspaceStateModule>();
	return { ...actual, mutateWorkspaceState: workspaceStateMocks.mutateWorkspaceState };
});

import { createHomeAgentSessionId } from "../../../src/core/home-agent-session";
import {
	addBoardThread,
	DEFAULT_SPRINT_THREAD_ID,
	normalizeBoardThreads,
	REVIEW_MERGE_THREAD_ID,
	setCardThreadId,
} from "../../../src/core/task-board-mutations";
import { type CreateWorkspaceApiDependencies, createWorkspaceApi } from "../../../src/trpc/workspace-api";

function createSummary(overrides: Partial<RuntimeTaskSessionSummary> = {}): RuntimeTaskSessionSummary {
	return {
		taskId: "task-1",
		state: "running",
		agentId: "claude",
		workspacePath: "/tmp/worktree",
		pid: 1234,
		startedAt: Date.now(),
		updatedAt: Date.now(),
		lastOutputAt: Date.now(),
		reviewReason: null,
		exitCode: null,
		lastHookAt: null,
		latestHookActivity: null,
		latestTurnCheckpoint: null,
		previousTurnCheckpoint: null,
		...overrides,
	};
}

function createChangesResponse(): RuntimeWorkspaceChangesResponse {
	return {
		repoRoot: "/tmp/worktree",
		generatedAt: Date.now(),
		files: [],
	};
}

describe("createWorkspaceApi loadChanges", () => {
	beforeEach(() => {
		workspaceTaskWorktreeMocks.resolveTaskCwd.mockReset();
		workspaceChangesMocks.createEmptyWorkspaceChangesResponse.mockReset();
		workspaceChangesMocks.getWorkspaceChanges.mockReset();
		workspaceChangesMocks.getWorkspaceChangesBetweenRefs.mockReset();
		workspaceChangesMocks.getWorkspaceChangesFromRef.mockReset();

		workspaceTaskWorktreeMocks.resolveTaskCwd.mockResolvedValue("/tmp/worktree");
		workspaceChangesMocks.createEmptyWorkspaceChangesResponse.mockResolvedValue(createChangesResponse());
		workspaceChangesMocks.getWorkspaceChanges.mockResolvedValue(createChangesResponse());
		workspaceChangesMocks.getWorkspaceChangesBetweenRefs.mockResolvedValue(createChangesResponse());
		workspaceChangesMocks.getWorkspaceChangesFromRef.mockResolvedValue(createChangesResponse());
	});

	it("shows the completed turn diff while awaiting review", async () => {
		const terminalManager = {
			getSummary: vi.fn(() =>
				createSummary({
					state: "awaiting_review",
					latestTurnCheckpoint: {
						turn: 2,
						ref: "refs/kanban/checkpoints/task-1/turn/2",
						commit: "2222222",
						createdAt: 2,
					},
					previousTurnCheckpoint: {
						turn: 1,
						ref: "refs/kanban/checkpoints/task-1/turn/1",
						commit: "1111111",
						createdAt: 1,
					},
				}),
			),
		};

		const api = createWorkspaceApi({
			ensureTerminalManagerForWorkspace: vi.fn(async () => terminalManager as never),
			getScopedClineTaskSessionService: vi.fn(async () => ({ getSummary: vi.fn(() => null) }) as never),
			broadcastRuntimeWorkspaceStateUpdated: vi.fn(),
			broadcastRuntimeProjectsUpdated: vi.fn(),
			buildWorkspaceStateSnapshot: vi.fn(),
		});

		await api.loadChanges(
			{
				workspaceId: "workspace-1",
				workspacePath: "/tmp/repo",
			},
			{
				taskId: "task-1",
				baseRef: "main",
				mode: "last_turn",
			},
		);

		expect(workspaceChangesMocks.getWorkspaceChangesBetweenRefs).toHaveBeenCalledWith({
			cwd: "/tmp/worktree",
			fromRef: "1111111",
			toRef: "2222222",
			options: { knownStateKey: undefined, lazyText: undefined, textPath: undefined },
		});
		expect(workspaceChangesMocks.getWorkspaceChangesFromRef).not.toHaveBeenCalled();
	});

	it("tracks the current turn from the latest checkpoint while running", async () => {
		const terminalManager = {
			getSummary: vi.fn(() =>
				createSummary({
					state: "running",
					latestTurnCheckpoint: {
						turn: 2,
						ref: "refs/kanban/checkpoints/task-1/turn/2",
						commit: "2222222",
						createdAt: 2,
					},
					previousTurnCheckpoint: {
						turn: 1,
						ref: "refs/kanban/checkpoints/task-1/turn/1",
						commit: "1111111",
						createdAt: 1,
					},
				}),
			),
		};

		const api = createWorkspaceApi({
			ensureTerminalManagerForWorkspace: vi.fn(async () => terminalManager as never),
			getScopedClineTaskSessionService: vi.fn(async () => ({ getSummary: vi.fn(() => null) }) as never),
			broadcastRuntimeWorkspaceStateUpdated: vi.fn(),
			broadcastRuntimeProjectsUpdated: vi.fn(),
			buildWorkspaceStateSnapshot: vi.fn(),
		});

		await api.loadChanges(
			{
				workspaceId: "workspace-1",
				workspacePath: "/tmp/repo",
			},
			{
				taskId: "task-1",
				baseRef: "main",
				mode: "last_turn",
			},
		);

		expect(workspaceChangesMocks.getWorkspaceChangesFromRef).toHaveBeenCalledWith({
			cwd: "/tmp/worktree",
			fromRef: "2222222",
			options: { knownStateKey: undefined, lazyText: undefined, textPath: undefined },
		});
		expect(workspaceChangesMocks.getWorkspaceChangesBetweenRefs).not.toHaveBeenCalled();
	});

	it("uses native cline session checkpoints when terminal summaries are unavailable", async () => {
		const terminalManager = {
			getSummary: vi.fn(() => null),
		};
		const clineTaskSessionService = {
			getSummary: vi.fn(() =>
				createSummary({
					state: "awaiting_review",
					latestTurnCheckpoint: {
						turn: 3,
						ref: "refs/kanban/checkpoints/task-1/turn/3",
						commit: "3333333",
						createdAt: 3,
					},
					previousTurnCheckpoint: {
						turn: 2,
						ref: "refs/kanban/checkpoints/task-1/turn/2",
						commit: "2222222",
						createdAt: 2,
					},
				}),
			),
		};

		const api = createWorkspaceApi({
			ensureTerminalManagerForWorkspace: vi.fn(async () => terminalManager as never),
			getScopedClineTaskSessionService: vi.fn(async () => clineTaskSessionService as never),
			broadcastRuntimeWorkspaceStateUpdated: vi.fn(),
			broadcastRuntimeProjectsUpdated: vi.fn(),
			buildWorkspaceStateSnapshot: vi.fn(),
		});

		await api.loadChanges(
			{
				workspaceId: "workspace-1",
				workspacePath: "/tmp/repo",
			},
			{
				taskId: "task-1",
				baseRef: "main",
				mode: "last_turn",
			},
		);

		expect(clineTaskSessionService.getSummary).toHaveBeenCalledWith("task-1");
		expect(workspaceChangesMocks.getWorkspaceChangesBetweenRefs).toHaveBeenCalledWith({
			cwd: "/tmp/worktree",
			fromRef: "2222222",
			toRef: "3333333",
			options: { knownStateKey: undefined, lazyText: undefined, textPath: undefined },
		});
	});

	it("prefers the newer live cline summary over a stale terminal summary", async () => {
		const terminalManager = {
			getSummary: vi.fn(() =>
				createSummary({
					state: "awaiting_review",
					agentId: "claude",
					updatedAt: 10,
					latestTurnCheckpoint: {
						turn: 2,
						ref: "refs/kanban/checkpoints/task-1/turn/2",
						commit: "terminal-2",
						createdAt: 2,
					},
					previousTurnCheckpoint: {
						turn: 1,
						ref: "refs/kanban/checkpoints/task-1/turn/1",
						commit: "terminal-1",
						createdAt: 1,
					},
				}),
			),
		};
		const clineTaskSessionService = {
			getSummary: vi.fn(() =>
				createSummary({
					state: "awaiting_review",
					agentId: "cline",
					updatedAt: 20,
					latestTurnCheckpoint: {
						turn: 3,
						ref: "refs/kanban/checkpoints/task-1/turn/3",
						commit: "cline-3",
						createdAt: 3,
					},
					previousTurnCheckpoint: {
						turn: 2,
						ref: "refs/kanban/checkpoints/task-1/turn/2",
						commit: "cline-2",
						createdAt: 2,
					},
				}),
			),
		};

		const api = createWorkspaceApi({
			ensureTerminalManagerForWorkspace: vi.fn(async () => terminalManager as never),
			getScopedClineTaskSessionService: vi.fn(async () => clineTaskSessionService as never),
			broadcastRuntimeWorkspaceStateUpdated: vi.fn(),
			broadcastRuntimeProjectsUpdated: vi.fn(),
			buildWorkspaceStateSnapshot: vi.fn(),
		});

		await api.loadChanges(
			{
				workspaceId: "workspace-1",
				workspacePath: "/tmp/repo",
			},
			{
				taskId: "task-1",
				baseRef: "main",
				mode: "last_turn",
			},
		);

		expect(workspaceChangesMocks.getWorkspaceChangesBetweenRefs).toHaveBeenCalledWith({
			cwd: "/tmp/worktree",
			fromRef: "cline-2",
			toRef: "cline-3",
			options: { knownStateKey: undefined, lazyText: undefined, textPath: undefined },
		});
	});

	it("returns an empty diff when the task worktree does not exist yet", async () => {
		workspaceTaskWorktreeMocks.resolveTaskCwd.mockRejectedValue(
			new Error('Task worktree not found for task "task-1".'),
		);

		const emptyResponse = createChangesResponse();
		workspaceChangesMocks.createEmptyWorkspaceChangesResponse.mockResolvedValue(emptyResponse);

		const api = createWorkspaceApi({
			ensureTerminalManagerForWorkspace: vi.fn(),
			getScopedClineTaskSessionService: vi.fn(),
			broadcastRuntimeWorkspaceStateUpdated: vi.fn(),
			broadcastRuntimeProjectsUpdated: vi.fn(),
			buildWorkspaceStateSnapshot: vi.fn(),
		});

		const response = await api.loadChanges(
			{
				workspaceId: "workspace-1",
				workspacePath: "/tmp/repo",
			},
			{
				taskId: "task-1",
				baseRef: "main",
				mode: "working_copy",
			},
		);

		expect(response).toBe(emptyResponse);
		expect(workspaceChangesMocks.createEmptyWorkspaceChangesResponse).toHaveBeenCalledWith("/tmp/repo", {
			knownStateKey: undefined,
			lazyText: undefined,
			textPath: undefined,
		});
		expect(workspaceChangesMocks.getWorkspaceChanges).not.toHaveBeenCalled();
	});
});

describe("createWorkspaceApi board-thread mutations", () => {
	const workspaceScope = { workspaceId: "ws-1", workspacePath: "/tmp/repo" };

	// A normalized board with a single card on the default sprint lane so deleting
	// that lane can exercise the "non-empty lane" rejection.
	function boardFixture(): RuntimeBoardData {
		return normalizeBoardThreads({
			columns: [
				{
					id: "backlog",
					title: "Backlog",
					cards: [
						{
							id: "task-1",
							title: "Task 1",
							prompt: "Task 1",
							startInPlanMode: false,
							baseRef: "main",
							threadId: DEFAULT_SPRINT_THREAD_ID,
							createdAt: 1,
							updatedAt: 1,
						},
					],
				},
				{ id: "in_progress", title: "In Progress", cards: [] },
				{ id: "review", title: "Review", cards: [] },
				{ id: "trash", title: "Done", cards: [] },
			],
			dependencies: [],
			threads: [],
		});
	}

	function stateFixture(): RuntimeWorkspaceStateResponse {
		return {
			repoPath: "/tmp/repo",
			statePath: "/tmp/repo/.kanban",
			git: { currentBranch: "main", defaultBranch: "main", branches: ["main"] },
			board: boardFixture(),
			sessions: {},
			revision: 1,
		};
	}

	beforeEach(() => {
		workspaceStateMocks.mutateWorkspaceState.mockReset();
		// Run the supplied mutation against the in-memory state and report the result
		// exactly like the real atomic primitive (value + saved next state).
		workspaceStateMocks.mutateWorkspaceState.mockImplementation(
			async (
				_cwd: string,
				mutate: (state: RuntimeWorkspaceStateResponse) => {
					board: RuntimeBoardData;
					value: unknown;
					sessions?: Record<string, RuntimeTaskSessionSummary>;
					save?: boolean;
				},
			) => {
				const state = stateFixture();
				const mutation = mutate(state);
				return {
					value: mutation.value,
					state: {
						...state,
						board: mutation.board,
						sessions: mutation.sessions ?? state.sessions,
						revision: state.revision + 1,
					},
					saved: mutation.save !== false,
				};
			},
		);
	});

	function makeApi() {
		const broadcastState: CreateWorkspaceApiDependencies["broadcastRuntimeWorkspaceStateUpdated"] = vi.fn();
		const broadcastProjects: CreateWorkspaceApiDependencies["broadcastRuntimeProjectsUpdated"] = vi.fn();
		const api = createWorkspaceApi({
			ensureTerminalManagerForWorkspace: vi.fn(),
			getScopedClineTaskSessionService: vi.fn(),
			broadcastRuntimeWorkspaceStateUpdated: broadcastState,
			broadcastRuntimeProjectsUpdated: broadcastProjects,
			buildWorkspaceStateSnapshot: vi.fn(),
		});
		return { api, broadcastState, broadcastProjects };
	}

	it("createBoardThread adds a sprint lane atomically and broadcasts the new state", async () => {
		const { api, broadcastState, broadcastProjects } = makeApi();
		const response = await api.createBoardThread(workspaceScope, { name: "Sprint 2", color: "#4C9AFF" });

		expect(response.thread).toMatchObject({ name: "Sprint 2", role: "sprint" });
		expect(response.thread?.personaKey).toBeUndefined();
		expect(response.state.board.threads.some((thread) => thread.id === response.thread?.id)).toBe(true);
		expect(workspaceStateMocks.mutateWorkspaceState).toHaveBeenCalledWith("/tmp/repo", expect.any(Function));
		expect(broadcastState).toHaveBeenCalledWith("ws-1", "/tmp/repo", { workspaceState: response.state });
		expect(broadcastProjects).toHaveBeenCalledWith("ws-1");
	});

	it("createBoardThread with a personaKey derives name/color and stores the key", async () => {
		const { api } = makeApi();
		// Picker flow: only a persona key is supplied; the server fills name + color
		// from the persona and stores the key as a first-class property.
		const response = await api.createBoardThread(workspaceScope, { name: "", color: "", personaKey: "qa" });

		expect(response.thread).toMatchObject({
			role: "sprint",
			name: "QA & Test Engineering",
			color: "#3FB950",
			personaKey: "qa",
		});
		// The created lane resolves its persona at the snapshot boundary for rendering.
		const created = response.state.board.threads.find((thread) => thread.id === response.thread?.id);
		expect(created?.persona).toMatchObject({ key: "qa", title: "QA & Test Engineering", icon: "FlaskConical" });
	});

	it("createBoardThread ignores an unknown personaKey and keeps the explicit name/color", async () => {
		const { api } = makeApi();
		const response = await api.createBoardThread(workspaceScope, {
			name: "Frontend",
			color: "#4C9AFF",
			personaKey: "bogus",
		});

		expect(response.thread).toMatchObject({ name: "Frontend", color: "#4C9AFF" });
		expect(response.thread?.personaKey).toBeUndefined();
	});

	it("renameBoardThread returns the renamed lane", async () => {
		const { api } = makeApi();
		const response = await api.renameBoardThread(workspaceScope, {
			threadId: DEFAULT_SPRINT_THREAD_ID,
			name: "Backlog Lane",
		});
		expect(response.thread).toMatchObject({ id: DEFAULT_SPRINT_THREAD_ID, name: "Backlog Lane" });
	});

	it("deleteBoardThread rejects the protected review/merge lane and never broadcasts", async () => {
		const { api, broadcastState } = makeApi();
		await expect(api.deleteBoardThread(workspaceScope, { threadId: REVIEW_MERGE_THREAD_ID })).rejects.toThrow(
			/cannot be removed/i,
		);
		expect(broadcastState).not.toHaveBeenCalled();
	});

	it("deleteBoardThread rejects a non-empty sprint lane", async () => {
		const { api } = makeApi();
		await expect(api.deleteBoardThread(workspaceScope, { threadId: DEFAULT_SPRINT_THREAD_ID })).rejects.toThrow(
			/still has/i,
		);
	});

	it("deleteBoardThread reassigns cards, prunes the lane's sessions, and tears down its live agent", async () => {
		const sprintSessionId = createHomeAgentSessionId("ws-1", "sprint-2", "claude");
		const defaultSessionId = createHomeAgentSessionId("ws-1", DEFAULT_SPRINT_THREAD_ID, "claude");

		// State fixture: a sprint-2 lane that owns the single card, plus home-agent
		// sessions for both sprint-2 (to be torn down) and the default lane (kept).
		const board = (() => {
			const withLane = addBoardThread(boardFixture(), {
				name: "Sprint 2",
				color: "#4C9AFF",
				threadId: "sprint-2",
			}).board;
			return setCardThreadId(withLane, "task-1", "sprint-2");
		})();
		const sessions: Record<string, RuntimeTaskSessionSummary> = {
			[sprintSessionId]: createSummary({ taskId: sprintSessionId }),
			[defaultSessionId]: createSummary({ taskId: defaultSessionId }),
		};
		workspaceStateMocks.mutateWorkspaceState.mockImplementationOnce(
			async (
				_cwd: string,
				mutate: (state: RuntimeWorkspaceStateResponse) => {
					board: RuntimeBoardData;
					value: unknown;
					sessions?: Record<string, RuntimeTaskSessionSummary>;
					save?: boolean;
				},
			) => {
				const state = { ...stateFixture(), board, sessions };
				const mutation = mutate(state);
				return {
					value: mutation.value,
					state: {
						...state,
						board: mutation.board,
						sessions: mutation.sessions ?? state.sessions,
						revision: state.revision + 1,
					},
					saved: true,
				};
			},
		);

		const stopTaskSession = vi.fn(async () => null);
		const disposeTaskSession = vi.fn(async () => undefined);
		const listSummaries = vi.fn(() => Object.values(sessions));
		const terminalStop = vi.fn(() => null);
		const api = createWorkspaceApi({
			ensureTerminalManagerForWorkspace: vi.fn(async () => ({ stopTaskSession: terminalStop }) as never),
			getScopedClineTaskSessionService: vi.fn(
				async () => ({ listSummaries, stopTaskSession, disposeTaskSession }) as never,
			),
			broadcastRuntimeWorkspaceStateUpdated: vi.fn(),
			broadcastRuntimeProjectsUpdated: vi.fn(),
			buildWorkspaceStateSnapshot: vi.fn(),
		});

		const response = await api.deleteBoardThread(workspaceScope, {
			threadId: "sprint-2",
			reassignCardsToThreadId: DEFAULT_SPRINT_THREAD_ID,
		});

		// Lane removed, and its card reassigned to the default lane (not lost).
		expect(response.state.board.threads.some((thread) => thread.id === "sprint-2")).toBe(false);
		const movedCard = response.state.board.columns
			.flatMap((column) => column.cards)
			.find((card) => card.id === "task-1");
		expect(movedCard?.threadId).toBe(DEFAULT_SPRINT_THREAD_ID);
		// The lane's home-agent session is pruned from the persisted map; the default
		// lane's session is untouched.
		expect(response.state.sessions[sprintSessionId]).toBeUndefined();
		expect(response.state.sessions[defaultSessionId]).toBeDefined();
		// The live session is stopped + disposed (Cline) and the terminal stopped.
		expect(stopTaskSession).toHaveBeenCalledWith(sprintSessionId);
		expect(disposeTaskSession).toHaveBeenCalledWith(sprintSessionId);
		expect(terminalStop).toHaveBeenCalledWith(sprintSessionId);
		// The default lane's session is left alone.
		expect(stopTaskSession).not.toHaveBeenCalledWith(defaultSessionId);
		expect(disposeTaskSession).not.toHaveBeenCalledWith(defaultSessionId);
	});

	it("setCardThread repoints a card at another existing lane", async () => {
		const { api, broadcastState } = makeApi();
		const response = await api.setCardThread(workspaceScope, {
			taskId: "task-1",
			threadId: REVIEW_MERGE_THREAD_ID,
		});
		const movedCard = response.state.board.columns
			.flatMap((column) => column.cards)
			.find((card) => card.id === "task-1");
		expect(movedCard?.threadId).toBe(REVIEW_MERGE_THREAD_ID);
		expect(broadcastState).toHaveBeenCalled();
	});

	it("setCardThread rejects an unknown lane", async () => {
		const { api } = makeApi();
		await expect(api.setCardThread(workspaceScope, { taskId: "task-1", threadId: "ghost" })).rejects.toThrow(
			/not found/i,
		);
	});
});
