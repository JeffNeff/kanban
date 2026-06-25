import { TRPCError } from "@trpc/server";
import type { ClineTaskSessionService } from "../cline-sdk/cline-task-session-service";
import type {
	RuntimeBoardThread,
	RuntimeBoardThreadCreateRequest,
	RuntimeBoardThreadDeleteRequest,
	RuntimeBoardThreadMutationResponse,
	RuntimeBoardThreadRenameRequest,
	RuntimeBoardThreadReorderRequest,
	RuntimeCardThreadSetRequest,
	RuntimeGitCheckoutResponse,
	RuntimeGitDiscardResponse,
	RuntimeGitSummaryResponse,
	RuntimeGitSyncAction,
	RuntimeGitSyncResponse,
	RuntimeTaskSessionSummary,
	RuntimeWorkspaceChangesMode,
	RuntimeWorkspaceFileSearchResponse,
	RuntimeWorkspaceStateResponse,
} from "../core/api-contract";
import {
	parseGitCheckoutRequest,
	parseWorktreeDeleteRequest,
	parseWorktreeEnsureRequest,
} from "../core/api-validation";
import { attachThreadPersonas } from "../core/board-thread-personas";
import { isHomeAgentSessionIdForWorkspace, parseHomeAgentSessionId } from "../core/home-agent-session";
import {
	addBoardThread,
	reassignBoardThreadCards,
	removeBoardThread,
	renameBoardThread,
	reorderBoardThreads,
	setCardThreadId,
} from "../core/task-board-mutations";
import { getLanePersona } from "../prompts/lane-personas";
import {
	invalidateGitRepositoryInfoCache,
	mutateWorkspaceState,
	saveWorkspaceState,
	WorkspaceStateConflictError,
} from "../state/workspace-state";
import type { TerminalSessionManager } from "../terminal/session-manager";
import {
	createEmptyWorkspaceChangesResponse,
	getWorkspaceChanges,
	getWorkspaceChangesBetweenRefs,
	getWorkspaceChangesFromRef,
	type WorkspaceChangesTextOptions,
} from "../workspace/get-workspace-changes";
import { getCommitDiff, getGitLog, getGitRefs } from "../workspace/git-history";
import { discardGitChanges, getGitSyncSummary, runGitCheckoutAction, runGitSyncAction } from "../workspace/git-sync";
import { searchWorkspaceFiles } from "../workspace/search-workspace-files";
import {
	deleteTaskWorktree,
	ensureTaskWorktreeIfDoesntExist,
	getTaskWorkspaceInfo,
	resolveTaskCwd,
} from "../workspace/task-worktree";
import type { RuntimeTrpcContext } from "./app-router";

export interface CreateWorkspaceApiDependencies {
	ensureTerminalManagerForWorkspace: (workspaceId: string, repoPath: string) => Promise<TerminalSessionManager>;
	getScopedClineTaskSessionService: (scope: {
		workspaceId: string;
		workspacePath: string;
	}) => Promise<ClineTaskSessionService>;
	broadcastRuntimeWorkspaceStateUpdated: (
		workspaceId: string,
		workspacePath: string,
		options?: { workspaceState?: RuntimeWorkspaceStateResponse },
	) => Promise<void> | void;
	broadcastRuntimeProjectsUpdated: (preferredCurrentProjectId: string | null) => Promise<void> | void;
	buildWorkspaceStateSnapshot: (workspaceId: string, workspacePath: string) => Promise<RuntimeWorkspaceStateResponse>;
}

function normalizeOptionalTaskWorkspaceScopeInput(
	input: { taskId: string; baseRef: string } | null,
): { taskId: string; baseRef: string } | null {
	if (!input) {
		return null;
	}
	const taskId = input.taskId.trim();
	const baseRef = input.baseRef.trim();
	if (!taskId || !baseRef) {
		throw new Error("baseRef query parameter requires taskId.");
	}
	return {
		taskId,
		baseRef,
	};
}

function normalizeRequiredTaskWorkspaceScopeInput(input: {
	taskId: string;
	baseRef: string;
	mode?: RuntimeWorkspaceChangesMode;
}): {
	taskId: string;
	baseRef: string;
	mode: RuntimeWorkspaceChangesMode;
} {
	const taskId = input.taskId.trim();
	const baseRef = input.baseRef.trim();
	if (!taskId) {
		throw new Error("Missing taskId query parameter.");
	}
	if (!baseRef) {
		throw new Error("Missing baseRef query parameter.");
	}
	const mode: RuntimeWorkspaceChangesMode = input.mode ?? "working_copy";
	return {
		taskId,
		baseRef,
		mode,
	};
}

function isActiveTaskSessionState(summary: RuntimeTaskSessionSummary | null): boolean {
	return summary?.state === "running" || summary?.state === "awaiting_review";
}

function selectLastTurnSummary(
	terminalSummary: RuntimeTaskSessionSummary | null,
	clineSummary: RuntimeTaskSessionSummary | null,
): RuntimeTaskSessionSummary | null {
	if (!terminalSummary) {
		return clineSummary;
	}
	if (!clineSummary) {
		return terminalSummary;
	}
	const terminalIsActive = isActiveTaskSessionState(terminalSummary);
	const clineIsActive = isActiveTaskSessionState(clineSummary);
	if (terminalIsActive !== clineIsActive) {
		return clineIsActive ? clineSummary : terminalSummary;
	}
	if (terminalSummary.updatedAt !== clineSummary.updatedAt) {
		return terminalSummary.updatedAt > clineSummary.updatedAt ? terminalSummary : clineSummary;
	}
	if (clineSummary.agentId === "cline" && terminalSummary.agentId !== "cline") {
		return clineSummary;
	}
	return terminalSummary;
}

function createEmptyGitSummaryErrorResponse(error: unknown): RuntimeGitSummaryResponse {
	const message = error instanceof Error ? error.message : String(error);
	return {
		ok: false,
		summary: {
			currentBranch: null,
			upstreamBranch: null,
			changedFiles: 0,
			additions: 0,
			deletions: 0,
			aheadCount: 0,
			behindCount: 0,
		},
		error: message,
	};
}

function createEmptyGitSyncErrorResponse(action: RuntimeGitSyncAction, error: unknown): RuntimeGitSyncResponse {
	const message = error instanceof Error ? error.message : String(error);
	return {
		ok: false,
		action,
		summary: {
			currentBranch: null,
			upstreamBranch: null,
			changedFiles: 0,
			additions: 0,
			deletions: 0,
			aheadCount: 0,
			behindCount: 0,
		},
		output: "",
		error: message,
	};
}

function createEmptyGitCheckoutErrorResponse(error: unknown): RuntimeGitCheckoutResponse {
	const message = error instanceof Error ? error.message : String(error);
	return {
		ok: false,
		branch: "",
		summary: {
			currentBranch: null,
			upstreamBranch: null,
			changedFiles: 0,
			additions: 0,
			deletions: 0,
			aheadCount: 0,
			behindCount: 0,
		},
		output: "",
		error: message,
	};
}

function createEmptyGitDiscardErrorResponse(error: unknown): RuntimeGitDiscardResponse {
	const message = error instanceof Error ? error.message : String(error);
	return {
		ok: false,
		summary: {
			currentBranch: null,
			upstreamBranch: null,
			changedFiles: 0,
			additions: 0,
			deletions: 0,
			aheadCount: 0,
			behindCount: 0,
		},
		output: "",
		error: message,
	};
}

function isMissingTaskWorktreeError(error: unknown): boolean {
	if (!(error instanceof Error)) {
		return false;
	}
	return error.message.startsWith("Task worktree not found for task ");
}

export function createWorkspaceApi(deps: CreateWorkspaceApiDependencies): RuntimeTrpcContext["workspaceApi"] {
	// Push a freshly-saved board state to every connected client and refresh the
	// project sidebar counts. Shared by saveState and the board-thread mutations.
	const broadcastWorkspaceStateUpdated = (
		workspaceScope: { workspaceId: string; workspacePath: string },
		state: RuntimeWorkspaceStateResponse,
	): void => {
		void deps.broadcastRuntimeWorkspaceStateUpdated(workspaceScope.workspaceId, workspaceScope.workspacePath, {
			workspaceState: state,
		});
		void deps.broadcastRuntimeProjectsUpdated(workspaceScope.workspaceId);
	};

	// Run a board mutation atomically against board.json, broadcast the new state,
	// and return the affected thread (created/renamed) or null. Helper-thrown
	// invariant violations propagate to the caller as a rejected procedure.
	const mutateBoardThread = async (
		workspaceScope: { workspaceId: string; workspacePath: string },
		mutate: (
			board: RuntimeWorkspaceStateResponse["board"],
			sessions: RuntimeWorkspaceStateResponse["sessions"],
		) => {
			board: RuntimeWorkspaceStateResponse["board"];
			thread: RuntimeBoardThread | null;
			// Optionally rewrite the persisted session map in the same atomic write
			// (used by deleteBoardThread to prune a removed lane's home-agent sessions).
			sessions?: RuntimeWorkspaceStateResponse["sessions"];
		},
	): Promise<RuntimeBoardThreadMutationResponse> => {
		const result = await mutateWorkspaceState<RuntimeBoardThread | null>(workspaceScope.workspacePath, (state) => {
			const { board, thread, sessions } = mutate(state.board, state.sessions);
			return { board, value: thread, ...(sessions ? { sessions } : {}) };
		});
		// Board→client boundary: attach the resolved compact persona for rendering.
		// The mutation wrote a persona-free board to disk; only this outbound copy
		// (broadcast + returned to the caller) carries `persona`.
		const state = { ...result.state, board: attachThreadPersonas(result.state.board) };
		broadcastWorkspaceStateUpdated(workspaceScope, state);
		return { state, thread: result.value };
	};

	// Best-effort teardown of a deleted lane's home-agent ("kanban agent") sessions.
	// Stops and disposes every running session bound to the thread (native Cline +
	// terminal-backed agents). Called AFTER the board mutation commits, so any
	// failure here is swallowed — the lane is already gone, which is the user intent.
	const teardownLaneAgentSessions = async (
		workspaceScope: { workspaceId: string; workspacePath: string },
		threadId: string,
		persistedSessionIds: string[],
	): Promise<void> => {
		const sessionIds = new Set(persistedSessionIds);
		let clineService: ClineTaskSessionService | null = null;
		try {
			clineService = await deps.getScopedClineTaskSessionService(workspaceScope);
			// Union in any live session not yet reflected in the persisted map.
			for (const summary of clineService.listSummaries()) {
				if (
					isHomeAgentSessionIdForWorkspace(summary.taskId, workspaceScope.workspaceId) &&
					parseHomeAgentSessionId(summary.taskId)?.threadId === threadId
				) {
					sessionIds.add(summary.taskId);
				}
			}
		} catch {
			// Service unavailable — fall back to the persisted ids we already have.
		}
		if (sessionIds.size === 0) {
			return;
		}
		let terminalManager: TerminalSessionManager | null = null;
		try {
			terminalManager = await deps.ensureTerminalManagerForWorkspace(
				workspaceScope.workspaceId,
				workspaceScope.workspacePath,
			);
		} catch {
			terminalManager = null;
		}
		for (const sessionId of sessionIds) {
			try {
				await clineService?.stopTaskSession(sessionId);
			} catch {
				// best-effort
			}
			try {
				await clineService?.disposeTaskSession(sessionId);
			} catch {
				// best-effort
			}
			try {
				terminalManager?.stopTaskSession(sessionId);
			} catch {
				// best-effort
			}
		}
	};

	return {
		createBoardThread: async (
			workspaceScope,
			input: RuntimeBoardThreadCreateRequest,
		): Promise<RuntimeBoardThreadMutationResponse> => {
			return await mutateBoardThread(workspaceScope, (board) => {
				// When the picker passes a persona key, default name/color from the
				// persona (an empty/omitted name or color falls back to it) and store
				// the key on the lane so the persona survives a later rename.
				const personaKey = input.personaKey?.trim();
				const persona = personaKey ? getLanePersona(personaKey) : null;
				const { board: nextBoard, thread } = addBoardThread(board, {
					name: input.name.trim() || persona?.title || input.name,
					color: input.color.trim() || persona?.color || input.color,
					...(input.agentId ? { agentId: input.agentId } : {}),
					...(persona ? { personaKey: persona.key } : {}),
				});
				return { board: nextBoard, thread };
			});
		},
		renameBoardThread: async (
			workspaceScope,
			input: RuntimeBoardThreadRenameRequest,
		): Promise<RuntimeBoardThreadMutationResponse> => {
			return await mutateBoardThread(workspaceScope, (board) => {
				const nextBoard = renameBoardThread(board, input.threadId, input.name);
				const thread = nextBoard.threads.find((candidate) => candidate.id === input.threadId.trim()) ?? null;
				return { board: nextBoard, thread };
			});
		},
		deleteBoardThread: async (
			workspaceScope,
			input: RuntimeBoardThreadDeleteRequest,
		): Promise<RuntimeBoardThreadMutationResponse> => {
			const threadId = input.threadId.trim();
			const reassignTo = input.reassignCardsToThreadId?.trim();
			// Home-agent session ids bound to this lane, captured during the atomic
			// mutation so their live processes can be torn down once it commits.
			const removedSessionIds: string[] = [];
			const response = await mutateBoardThread(workspaceScope, (board, sessions) => {
				// Move the lane's cards out first (when requested) so a non-empty lane
				// can be removed without losing cards; removeBoardThread still rejects
				// the protected review/merge lane and any lane left non-empty.
				const reassigned = reassignTo ? reassignBoardThreadCards(board, threadId, reassignTo) : board;
				const nextBoard = removeBoardThread(reassigned, threadId);
				const nextSessions: RuntimeWorkspaceStateResponse["sessions"] = {};
				for (const [sessionId, summary] of Object.entries(sessions)) {
					if (
						isHomeAgentSessionIdForWorkspace(sessionId, workspaceScope.workspaceId) &&
						parseHomeAgentSessionId(sessionId)?.threadId === threadId
					) {
						removedSessionIds.push(sessionId);
						continue;
					}
					nextSessions[sessionId] = summary;
				}
				return { board: nextBoard, thread: null, sessions: nextSessions };
			});
			// The board + persisted sessions are committed; stop any live processes.
			await teardownLaneAgentSessions(workspaceScope, threadId, removedSessionIds);
			return response;
		},
		reorderBoardThreads: async (
			workspaceScope,
			input: RuntimeBoardThreadReorderRequest,
		): Promise<RuntimeBoardThreadMutationResponse> => {
			return await mutateBoardThread(workspaceScope, (board) => {
				const nextBoard = reorderBoardThreads(board, input.orderedThreadIds);
				return { board: nextBoard, thread: null };
			});
		},
		setCardThread: async (
			workspaceScope,
			input: RuntimeCardThreadSetRequest,
		): Promise<RuntimeBoardThreadMutationResponse> => {
			return await mutateBoardThread(workspaceScope, (board) => {
				const nextBoard = setCardThreadId(board, input.taskId, input.threadId);
				return { board: nextBoard, thread: null };
			});
		},
		loadGitSummary: async (workspaceScope, input) => {
			try {
				const taskScope = normalizeOptionalTaskWorkspaceScopeInput(input);
				let summaryCwd = workspaceScope.workspacePath;
				if (taskScope) {
					summaryCwd = await resolveTaskCwd({
						cwd: workspaceScope.workspacePath,
						taskId: taskScope.taskId,
						baseRef: taskScope.baseRef,
						ensure: false,
					});
				}
				const summary = await getGitSyncSummary(summaryCwd);
				return {
					ok: true,
					summary,
				} satisfies RuntimeGitSummaryResponse;
			} catch (error) {
				return createEmptyGitSummaryErrorResponse(error);
			}
		},
		runGitSyncAction: async (workspaceScope, input) => {
			try {
				return await runGitSyncAction({
					cwd: workspaceScope.workspacePath,
					action: input.action,
				});
			} catch (error) {
				return createEmptyGitSyncErrorResponse(input.action, error);
			}
		},
		checkoutGitBranch: async (workspaceScope, input) => {
			try {
				const body = parseGitCheckoutRequest(input);
				const response = await runGitCheckoutAction({
					cwd: workspaceScope.workspacePath,
					branch: body.branch,
				});
				if (response.ok) {
					invalidateGitRepositoryInfoCache(workspaceScope.workspacePath);
					void deps.broadcastRuntimeWorkspaceStateUpdated(
						workspaceScope.workspaceId,
						workspaceScope.workspacePath,
					);
				}
				return response;
			} catch (error) {
				return createEmptyGitCheckoutErrorResponse(error);
			}
		},
		discardGitChanges: async (workspaceScope, input) => {
			try {
				const taskScope = normalizeOptionalTaskWorkspaceScopeInput(input);
				let discardCwd = workspaceScope.workspacePath;
				if (taskScope) {
					discardCwd = await resolveTaskCwd({
						cwd: workspaceScope.workspacePath,
						taskId: taskScope.taskId,
						baseRef: taskScope.baseRef,
						ensure: false,
					});
				}
				const response = await discardGitChanges({
					cwd: discardCwd,
				});
				if (response.ok) {
					void deps.broadcastRuntimeWorkspaceStateUpdated(
						workspaceScope.workspaceId,
						workspaceScope.workspacePath,
					);
				}
				return response;
			} catch (error) {
				return createEmptyGitDiscardErrorResponse(error);
			}
		},
		loadChanges: async (workspaceScope, input) => {
			const normalizedInput = normalizeRequiredTaskWorkspaceScopeInput(input);
			const textOptions: WorkspaceChangesTextOptions = {
				knownStateKey: input.knownStateKey,
				lazyText: input.lazyText,
				textPath: input.textPath,
			};
			let taskCwd: string;
			try {
				taskCwd = await resolveTaskCwd({
					cwd: workspaceScope.workspacePath,
					taskId: normalizedInput.taskId,
					baseRef: normalizedInput.baseRef,
					ensure: false,
				});
			} catch (error) {
				if (!isMissingTaskWorktreeError(error)) {
					throw error;
				}
				return await createEmptyWorkspaceChangesResponse(workspaceScope.workspacePath, textOptions);
			}
			if (normalizedInput.mode === "last_turn") {
				const terminalManager = await deps.ensureTerminalManagerForWorkspace(
					workspaceScope.workspaceId,
					workspaceScope.workspacePath,
				);
				const clineTaskSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
				const summary = selectLastTurnSummary(
					terminalManager.getSummary(normalizedInput.taskId),
					clineTaskSessionService.getSummary(normalizedInput.taskId),
				);
				const fromCheckpoint = summary?.previousTurnCheckpoint;
				const toCheckpoint = summary?.latestTurnCheckpoint;
				if (!toCheckpoint) {
					return await createEmptyWorkspaceChangesResponse(taskCwd, textOptions);
				}
				if (summary?.state === "running" || !fromCheckpoint) {
					return await getWorkspaceChangesFromRef({
						cwd: taskCwd,
						fromRef: toCheckpoint.commit,
						options: textOptions,
					});
				}
				return await getWorkspaceChangesBetweenRefs({
					cwd: taskCwd,
					fromRef: fromCheckpoint.commit,
					toRef: toCheckpoint.commit,
					options: textOptions,
				});
			}
			return await getWorkspaceChanges(taskCwd, textOptions);
		},
		ensureWorktree: async (workspaceScope, input) => {
			const body = parseWorktreeEnsureRequest(input);
			return await ensureTaskWorktreeIfDoesntExist({
				cwd: workspaceScope.workspacePath,
				taskId: body.taskId,
				baseRef: body.baseRef,
			});
		},
		deleteWorktree: async (workspaceScope, input) => {
			const body = parseWorktreeDeleteRequest(input);
			return await deleteTaskWorktree({
				repoPath: workspaceScope.workspacePath,
				taskId: body.taskId,
			});
		},
		loadTaskContext: async (workspaceScope, input) => {
			const normalizedInput = normalizeRequiredTaskWorkspaceScopeInput(input);
			return await getTaskWorkspaceInfo({
				cwd: workspaceScope.workspacePath,
				taskId: normalizedInput.taskId,
				baseRef: normalizedInput.baseRef,
			});
		},
		searchFiles: async (workspaceScope, input) => {
			const query = input.query.trim();
			const limit = input.limit;
			const files = await searchWorkspaceFiles(workspaceScope.workspacePath, query, limit);
			return {
				query,
				files,
			} satisfies RuntimeWorkspaceFileSearchResponse;
		},
		loadState: async (workspaceScope) => {
			return await deps.buildWorkspaceStateSnapshot(workspaceScope.workspaceId, workspaceScope.workspacePath);
		},
		notifyStateUpdated: async (workspaceScope) => {
			void deps.broadcastRuntimeWorkspaceStateUpdated(workspaceScope.workspaceId, workspaceScope.workspacePath);
			void deps.broadcastRuntimeProjectsUpdated(workspaceScope.workspaceId);
			return {
				ok: true,
			};
		},
		saveState: async (workspaceScope, input) => {
			try {
				const terminalManager = await deps.ensureTerminalManagerForWorkspace(
					workspaceScope.workspaceId,
					workspaceScope.workspacePath,
				);
				for (const summary of terminalManager.listSummaries()) {
					input.sessions[summary.taskId] = summary;
				}
				const saved = await saveWorkspaceState(workspaceScope.workspacePath, input);
				// The saved response already carries the board and the live-session
				// overlay we just wrote, so hand it to the broadcast directly instead
				// of forcing it to re-read and re-parse the same state from disk.
				// Attach personas at this board→client boundary (disk stays
				// persona-free).
				const response = { ...saved, board: attachThreadPersonas(saved.board) };
				broadcastWorkspaceStateUpdated(workspaceScope, response);
				return response;
			} catch (error) {
				if (error instanceof WorkspaceStateConflictError) {
					throw new TRPCError({
						code: "CONFLICT",
						message: error.message,
						cause: {
							currentRevision: error.currentRevision,
						},
					});
				}
				throw error;
			}
		},
		loadWorkspaceChanges: async (workspaceScope) => {
			return await getWorkspaceChanges(workspaceScope.workspacePath);
		},
		loadGitLog: async (workspaceScope, input) => {
			const taskScope = normalizeOptionalTaskWorkspaceScopeInput(input.taskScope ?? null);
			let logCwd = workspaceScope.workspacePath;
			if (taskScope) {
				logCwd = await resolveTaskCwd({
					cwd: workspaceScope.workspacePath,
					taskId: taskScope.taskId,
					baseRef: taskScope.baseRef,
					ensure: false,
				});
			}
			return await getGitLog({
				cwd: logCwd,
				ref: input.ref ?? null,
				refs: input.refs ?? null,
				maxCount: input.maxCount,
				skip: input.skip,
			});
		},
		loadGitRefs: async (workspaceScope, input) => {
			const taskScope = normalizeOptionalTaskWorkspaceScopeInput(input ?? null);
			let refsCwd = workspaceScope.workspacePath;
			if (taskScope) {
				refsCwd = await resolveTaskCwd({
					cwd: workspaceScope.workspacePath,
					taskId: taskScope.taskId,
					baseRef: taskScope.baseRef,
					ensure: false,
				});
			}
			return await getGitRefs(refsCwd);
		},
		loadCommitDiff: async (workspaceScope, input) => {
			const taskScope = normalizeOptionalTaskWorkspaceScopeInput(input.taskScope ?? null);
			let diffCwd = workspaceScope.workspacePath;
			if (taskScope) {
				diffCwd = await resolveTaskCwd({
					cwd: workspaceScope.workspacePath,
					taskId: taskScope.taskId,
					baseRef: taskScope.baseRef,
					ensure: false,
				});
			}
			return await getCommitDiff({
				cwd: diffCwd,
				commitHash: input.commitHash,
			});
		},
	};
}
