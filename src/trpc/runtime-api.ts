// Coordinates the runtime-side TRPC handlers used by the browser.
// This is the main backend entrypoint for sessions, settings, git, and
// workspace actions, but detailed Cline, terminal, and config behavior
// should stay in focused services instead of accumulating here.

import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { TRPCError } from "@trpc/server";
import packageJson from "../../package.json" with { type: "json" };
import { createClineMcpRuntimeService } from "../cline-sdk/cline-mcp-runtime-service";
import { createClineMcpSettingsService } from "../cline-sdk/cline-mcp-settings-service";
import { createClineProviderService } from "../cline-sdk/cline-provider-service";
import { isClineClearSlashCommand } from "../cline-sdk/cline-slash-commands";
import type { ClineTaskSessionService } from "../cline-sdk/cline-task-session-service";
import type { RuntimeConfigState } from "../config/runtime-config";
import { updateGlobalRuntimeConfig, updateRuntimeConfig } from "../config/runtime-config";
import type {
	RuntimeBoardData,
	RuntimeCommandRunResponse,
	RuntimeRunUpdateResponse,
	RuntimeUpdateStatusResponse,
} from "../core/api-contract";
import {
	parseClineAccountSwitchRequest,
	parseClineAddProviderRequest,
	parseClineDeviceAuthCompleteRequest,
	parseClineMcpOAuthRequest,
	parseClineMcpSettingsSaveRequest,
	parseClineOauthLoginRequest,
	parseClineProviderModelsRequest,
	parseClineProviderSettingsSaveRequest,
	parseClineUpdateProviderRequest,
	parseCommandRunRequest,
	parseJarvisHomeAgentAskRequest,
	parseRuntimeConfigSaveRequest,
	parseShellSessionStartRequest,
	parseSubmitFeedbackRequest,
	parseTaskActivityRequest,
	parseTaskChatAbortRequest,
	parseTaskChatCancelRequest,
	parseTaskChatMessagesRequest,
	parseTaskChatReloadRequest,
	parseTaskChatSendRequest,
	parseTaskSessionDisposeRequest,
	parseTaskSessionInputRequest,
	parseTaskSessionStartRequest,
	parseTaskSessionStopRequest,
	parseThreadAgentMessageRequest,
} from "../core/api-validation";
import { type HomeAgentScope, resolveHomeAgentScope, synthesizeHomeAgentScope } from "../core/home-agent-scope";
import { createHomeAgentSessionId, isHomeAgentSessionId } from "../core/home-agent-session";
import { DEFAULT_SPRINT_THREAD_ID } from "../core/task-board-mutations";
import { resolveTaskTitle } from "../core/task-title.js";
import { submitFeedback } from "../feedback/feedback-service";
import { createJarvisCredentialService } from "../jarvis/jarvis-credential-service";
import {
	createJarvisHomeAgentQueryService,
	type JarvisHomeAgentQueryService,
} from "../jarvis/jarvis-home-agent-query-service";
import { createJarvisRealtimeService } from "../jarvis/jarvis-realtime-service";
import { openInBrowser } from "../server/browser";
import { loadWorkspaceBoardByIdCached } from "../state/workspace-state";
import { buildRuntimeConfigResponse, resolveAgentCommand } from "../terminal/agent-registry";
import type { TerminalSessionManager } from "../terminal/session-manager";
import { resolveTaskCwd } from "../workspace/task-worktree";
import { captureTaskTurnCheckpoint } from "../workspace/turn-checkpoints";
import type { RuntimeTrpcContext, RuntimeTrpcWorkspaceScope } from "./app-router";

export interface CreateRuntimeApiDependencies {
	getActiveWorkspaceId: () => string | null;
	getActiveRuntimeConfig?: () => RuntimeConfigState;
	loadScopedRuntimeConfig: (scope: RuntimeTrpcWorkspaceScope) => Promise<RuntimeConfigState>;
	// Reads the (thread-normalized) board for a workspace; used to resolve the
	// home sidebar agent's lane scope. Defaults to the cached on-disk loader.
	loadWorkspaceBoard?: (workspaceId: string) => Promise<RuntimeBoardData>;
	// The headless Jarvis home-agent query service. Defaults to the real one;
	// injectable so tests can assert the resolved thread/scope without launching
	// Claude Code.
	jarvisHomeAgentQueryService?: JarvisHomeAgentQueryService;
	setActiveRuntimeConfig: (config: RuntimeConfigState) => void;
	getScopedTerminalManager: (scope: RuntimeTrpcWorkspaceScope) => Promise<TerminalSessionManager>;
	getScopedClineTaskSessionService: (scope: RuntimeTrpcWorkspaceScope) => Promise<ClineTaskSessionService>;
	resolveInteractiveShellCommand: () => { binary: string; args: string[] };
	runCommand: (command: string, cwd: string) => Promise<RuntimeCommandRunResponse>;
	broadcastClineMcpAuthStatusesUpdated?: (
		statuses: Awaited<ReturnType<ReturnType<typeof createClineMcpRuntimeService>["getAuthStatuses"]>>,
	) => void;
	broadcastTaskChatCleared?: (workspaceId: string, taskId: string) => void;
	bumpClineSessionContextVersion?: () => void;
	prepareForStateReset?: () => Promise<void>;
	getUpdateStatus: () => RuntimeUpdateStatusResponse;
	runUpdateNow: () => Promise<RuntimeRunUpdateResponse>;
}

const KANBAN_VERSION = typeof packageJson.version === "string" ? packageJson.version : "0.1.0";

async function resolveExistingTaskCwdOrEnsure(options: {
	cwd: string;
	taskId: string;
	baseRef: string;
}): Promise<string> {
	try {
		return await resolveTaskCwd({
			cwd: options.cwd,
			taskId: options.taskId,
			baseRef: options.baseRef,
			ensure: false,
		});
	} catch {
		return await resolveTaskCwd({
			cwd: options.cwd,
			taskId: options.taskId,
			baseRef: options.baseRef,
			ensure: true,
		});
	}
}

export function createRuntimeApi(deps: CreateRuntimeApiDependencies): RuntimeTrpcContext["runtimeApi"] {
	const clineProviderService = createClineProviderService();
	const jarvisCredentialService = createJarvisCredentialService();
	const jarvisRealtimeService = createJarvisRealtimeService({
		credentialService: jarvisCredentialService,
	});
	const jarvisHomeAgentQueryService = deps.jarvisHomeAgentQueryService ?? createJarvisHomeAgentQueryService();
	const clineMcpSettingsService = createClineMcpSettingsService();
	const clineMcpRuntimeService = createClineMcpRuntimeService({
		onAuthStatusesChanged: (statuses) => {
			deps.broadcastClineMcpAuthStatusesUpdated?.(statuses);
		},
	});
	const debugResetTargetPaths = [
		join(homedir(), ".cline", "data"),
		join(homedir(), ".cline", "kanban"),
		join(homedir(), ".cline", "worktrees"),
	] as const;

	// Resolve the lane scope for a home sidebar agent session so its launch
	// carries the scope prompt + KANBAN_THREAD_* env. Non-home sessions and
	// board-read failures resolve to null (no scoping applied).
	const loadWorkspaceBoard = deps.loadWorkspaceBoard ?? loadWorkspaceBoardByIdCached;
	const resolveHomeAgentScopeForSession = async (
		scope: RuntimeTrpcWorkspaceScope,
		taskId: string,
	): Promise<HomeAgentScope | null> => {
		if (!isHomeAgentSessionId(taskId)) {
			return null;
		}
		try {
			const board = await loadWorkspaceBoard(scope.workspaceId);
			return resolveHomeAgentScope(taskId, board);
		} catch {
			return null;
		}
	};

	const buildConfigResponse = async (runtimeConfig: RuntimeConfigState) => {
		const jarvisCredentialConfigured = await jarvisCredentialService.isConfigured(
			runtimeConfig.jarvisRealtimeProvider,
		);
		return buildRuntimeConfigResponse(
			runtimeConfig,
			clineProviderService.getProviderSettingsSummary(),
			jarvisCredentialConfigured,
		);
	};

	// Bound to a named const (not an anonymous `return {…}`) so methods that
	// orchestrate sibling endpoints — e.g. deliverThreadAgentMessage reusing
	// sendTaskSessionInput + startTaskSession — can call them without duplicating
	// their Cline-vs-terminal routing.
	const runtimeApi: RuntimeTrpcContext["runtimeApi"] = {
		loadConfig: async (workspaceScope) => {
			const activeRuntimeConfig = deps.getActiveRuntimeConfig?.();
			if (!workspaceScope && !activeRuntimeConfig) {
				throw new Error("No active runtime config provider is available.");
			}
			let scopedRuntimeConfig: RuntimeConfigState;
			if (workspaceScope) {
				scopedRuntimeConfig = await deps.loadScopedRuntimeConfig(workspaceScope);
			} else if (activeRuntimeConfig) {
				scopedRuntimeConfig = activeRuntimeConfig;
			} else {
				throw new Error("No active runtime config provider is available.");
			}
			return await buildConfigResponse(scopedRuntimeConfig);
		},
		saveConfig: async (workspaceScope, input) => {
			const parsed = parseRuntimeConfigSaveRequest(input);
			// The realtime credentials are write-only: store them via the credential
			// service and STRIP them before they can reach writeRuntimeGlobalConfigFile /
			// config.json. `null` clears them.
			//   - jarvisApiKey: secondary openai-realtime provider's API key.
			//   - jarvisVertexServiceAccountKey: primary gemini-live provider's SA JSON.
			const { jarvisApiKey, jarvisVertexServiceAccountKey, ...configUpdates } = parsed;
			if (jarvisApiKey !== undefined) {
				await jarvisCredentialService.setOpenAiApiKey(jarvisApiKey);
			}
			if (jarvisVertexServiceAccountKey !== undefined) {
				try {
					await jarvisCredentialService.setVertexServiceAccountKey(jarvisVertexServiceAccountKey);
				} catch (error) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: error instanceof Error ? error.message : "Invalid Vertex service-account key.",
					});
				}
			}
			let nextRuntimeConfig: RuntimeConfigState;
			if (workspaceScope) {
				nextRuntimeConfig = await updateRuntimeConfig(workspaceScope.workspacePath, configUpdates);
			} else {
				const activeRuntimeConfig = deps.getActiveRuntimeConfig?.();
				if (!activeRuntimeConfig) {
					throw new TRPCError({
						code: "BAD_REQUEST",
						message: "No active runtime config is available.",
					});
				}
				nextRuntimeConfig = await updateGlobalRuntimeConfig(activeRuntimeConfig, configUpdates);
			}
			if (workspaceScope && workspaceScope.workspaceId === deps.getActiveWorkspaceId()) {
				deps.setActiveRuntimeConfig(nextRuntimeConfig);
			}
			if (!workspaceScope) {
				deps.setActiveRuntimeConfig(nextRuntimeConfig);
			}
			return await buildConfigResponse(nextRuntimeConfig);
		},
		mintJarvisRealtimeToken: async (workspaceScope) => {
			const scopedRuntimeConfig = await deps.loadScopedRuntimeConfig(workspaceScope);
			// describeRealtimeSession returns the browser-safe descriptor: for the
			// primary gemini-live provider it does NOT mint a Vertex token (the Live
			// proxy is the single minter, so the browser mint here would otherwise
			// be a wasted OAuth round-trip and double the per-workspace rate-limit
			// pressure). The secondary openai-realtime provider still mints and
			// returns its short-lived ephemeral `client_secret` for the
			// browser-direct WebRTC handshake.
			const result = await jarvisRealtimeService.describeRealtimeSession({
				workspaceId: workspaceScope.workspaceId,
				config: {
					jarvisEnabled: scopedRuntimeConfig.jarvisEnabled,
					provider: scopedRuntimeConfig.jarvisRealtimeProvider,
					model: scopedRuntimeConfig.jarvisRealtimeModel,
					voice: scopedRuntimeConfig.jarvisVoice,
				},
			});
			if (!result.ok) {
				return {
					ok: false,
					provider: result.provider,
					model: result.model,
					voice: result.voice,
					error: result.error,
				};
			}
			return {
				ok: true,
				provider: result.provider,
				model: result.model,
				voice: result.voice,
				expiresAt: result.expiresAt,
				clientSecret: result.clientSecret,
			};
		},
		askJarvisHomeAgent: async (workspaceScope, input) => {
			const body = parseJarvisHomeAgentAskRequest(input);
			const scopedRuntimeConfig = await deps.loadScopedRuntimeConfig(workspaceScope);
			// Resolve the targeted lane (default sprint lane when none was specified)
			// and its scope so the headless query runs against the right home-agent
			// session and inherits the same lane-scoped prompt + KANBAN_THREAD_* env the
			// interactive sidebar agent gets. Fall back to a board-free scope when the
			// board can't be read so the agent is still walled to the requested lane.
			const threadId = body.threadId ?? DEFAULT_SPRINT_THREAD_ID;
			const homeAgentSessionId = createHomeAgentSessionId(workspaceScope.workspaceId, threadId, "claude");
			const homeAgentScope =
				(await resolveHomeAgentScopeForSession(workspaceScope, homeAgentSessionId)) ??
				synthesizeHomeAgentScope(threadId);
			return await jarvisHomeAgentQueryService.ask({
				workspaceId: workspaceScope.workspaceId,
				workspacePath: workspaceScope.workspacePath,
				message: body.message,
				threadId,
				homeAgentScope,
				runtimeConfig: scopedRuntimeConfig,
				// Agent-to-agent consults (`kanban agent message --await-reply`) run the
				// read-only one-shot even when Jarvis voice mode is off; Jarvis voice
				// callers omit the flag and keep the voice-mode gate.
				bypassVoiceModeGate: body.bypassVoiceModeGate ?? false,
			});
		},
		deliverThreadAgentMessage: async (workspaceScope, input) => {
			// Agent-to-agent DELEGATE: deliver a message INTO another lane's live
			// home-agent session so the real lane agent (its worktree + context) acts on
			// it. This is communication, not card mutation, so it is intentionally NOT
			// gated by the sprint-lane card scope wall — any home agent may message any
			// lane (sprint↔sprint, sprint↔review/merge, review/merge↔sprint).
			const body = parseThreadAgentMessageRequest(input);
			const scopedRuntimeConfig = await deps.loadScopedRuntimeConfig(workspaceScope);
			// The target lane's home-agent session id always carries the workspace's
			// selected agent id (matching how the sidebar mints it), so reuse it here to
			// reach the SAME session the lane runs under.
			const sessionId = createHomeAgentSessionId(
				workspaceScope.workspaceId,
				body.threadId,
				scopedRuntimeConfig.selectedAgentId,
			);
			// First try to deliver into an already-running session. sendTaskSessionInput
			// routes to the native Cline session when present and otherwise to the
			// terminal-backed (headless) session, so this covers every home-agent runtime.
			const delivered = await runtimeApi.sendTaskSessionInput(workspaceScope, {
				taskId: sessionId,
				text: body.message,
				appendNewline: true,
			});
			if (delivered.ok) {
				return { ok: true, threadId: body.threadId, sessionId, booted: false };
			}
			// Not running → lazily boot the lane's home agent with the message as its
			// initial prompt. Booting with the message (rather than booting empty then
			// sending input) is correct for both the Cline path (the message becomes the
			// task prompt) and the terminal path (the message is typed in at launch).
			const started = await runtimeApi.startTaskSession(workspaceScope, {
				taskId: sessionId,
				prompt: body.message,
				baseRef: "HEAD",
			});
			if (!started.ok) {
				return {
					ok: false,
					threadId: body.threadId,
					sessionId,
					booted: false,
					error: started.error ?? "Could not boot the target lane's home agent.",
				};
			}
			return { ok: true, threadId: body.threadId, sessionId, booted: true };
		},
		submitFeedback: async (workspaceScope, input) => {
			const body = parseSubmitFeedbackRequest(input);
			// Best-effort: when an agent passes a taskId but no column, resolve the
			// card's current board column for richer issue context.
			let boardColumn = body.boardColumn ?? null;
			if (!boardColumn && body.taskId) {
				try {
					const board = await loadWorkspaceBoard(workspaceScope.workspaceId);
					const column = board.columns.find((col) => col.cards.some((card) => card.id === body.taskId));
					boardColumn = column ? column.title : null;
				} catch {
					boardColumn = null;
				}
			}
			const result = await submitFeedback({
				workspacePath: workspaceScope.workspacePath,
				source: body.source,
				type: body.type,
				title: body.title,
				body: body.body,
				context: {
					appVersion: KANBAN_VERSION,
					platform: process.platform,
					workspacePath: workspaceScope.workspacePath,
					projectId: body.projectId ?? null,
					boardColumn,
					taskId: body.taskId ?? null,
				},
			});
			return {
				ok: result.ok,
				...(result.issueUrl ? { issueUrl: result.issueUrl } : {}),
				...(result.repo ? { repo: result.repo } : {}),
				...(result.via ? { via: result.via } : {}),
				...(result.error ? { error: result.error } : {}),
			};
		},
		saveClineProviderSettings: async (_workspaceScope, input) => {
			const body = parseClineProviderSettingsSaveRequest(input);
			const response = clineProviderService.saveProviderSettings(body);
			deps.bumpClineSessionContextVersion?.();
			return response;
		},
		addClineProvider: async (_workspaceScope, input) => {
			const body = parseClineAddProviderRequest(input);
			const response = await clineProviderService.addCustomProvider(body);
			deps.bumpClineSessionContextVersion?.();
			return response;
		},
		updateClineProvider: async (_workspaceScope, input) => {
			const body = parseClineUpdateProviderRequest(input);
			const response = await clineProviderService.updateCustomProvider(body);
			deps.bumpClineSessionContextVersion?.();
			return response;
		},
		startTaskSession: async (workspaceScope, input) => {
			try {
				const body = parseTaskSessionStartRequest(input);
				if (body.resumeFromTrash) {
					deps.broadcastTaskChatCleared?.(workspaceScope.workspaceId, body.taskId);
				}
				const requestedClineTaskMode = body.mode ?? "act";
				const scopedRuntimeConfig = await deps.loadScopedRuntimeConfig(workspaceScope);
				const taskCwd = isHomeAgentSessionId(body.taskId)
					? workspaceScope.workspacePath
					: await resolveExistingTaskCwdOrEnsure({
							cwd: workspaceScope.workspacePath,
							taskId: body.taskId,
							baseRef: body.baseRef,
						});
				const homeAgentScope = await resolveHomeAgentScopeForSession(workspaceScope, body.taskId);
				const shouldCaptureTurnCheckpoint = !body.resumeFromTrash && !isHomeAgentSessionId(body.taskId);

				// Per-task config source-of-truth precedence:
				//
				// agentId resolution (which agent runtime to use):
				//   1. previousTerminalAgentId — persisted in the terminal session summary from
				//      the last run; ensures trash-restore resumes with the same agent runtime.
				//   2. body.agentId — the card's current per-task agent override.
				//   3. scopedRuntimeConfig.selectedAgentId — the workspace-level default.
				//
				// clineSettings (which LLM model and reasoning profile the Cline agent uses):
				//   Always taken from the card's current override object. There is no
				//   session-level persistence for these;
				//   if the user changes the model on the card, the next session launch
				//   (including trash-restore) uses the updated values.
				const terminalManager = await deps.getScopedTerminalManager(workspaceScope);
				const previousTerminalAgentId = body.resumeFromTrash
					? (terminalManager.getSummary(body.taskId)?.agentId ?? null)
					: null;
				const effectiveAgentId = previousTerminalAgentId ?? body.agentId ?? scopedRuntimeConfig.selectedAgentId;
				let useClinePath = effectiveAgentId === "cline";
				const shouldProbePersistedClineSession =
					body.resumeFromTrash && !useClinePath && previousTerminalAgentId === null;
				if (shouldProbePersistedClineSession) {
					// If the terminal summary already has a concrete non-Cline agentId,
					// skip Cline persisted-session probing. That probe can cold-start the
					// Cline session host and adds multi-second latency to Codex restores.
					const clineSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
					const persistedSession = await clineSessionService
						.rebindPersistedTaskSession(body.taskId)
						.catch(() => null);
					if (persistedSession) {
						useClinePath = true;
					}
				}

				if (useClinePath) {
					const hasTaskLevelClineSettingsOverride = body.clineSettings !== undefined;
					const clineLaunchConfig = await clineProviderService.resolveLaunchConfig({
						providerIdOverride: body.clineSettings?.providerId ?? undefined,
						modelIdOverride: body.clineSettings?.modelId ?? undefined,
						...(hasTaskLevelClineSettingsOverride
							? {
									reasoningEffortOverride: body.clineSettings?.reasoningEffort ?? null,
								}
							: {}),
					});
					const clineTaskSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
					const resolvedClineTitle = resolveTaskTitle(body.taskTitle?.trim(), body.prompt);
					const summary = await clineTaskSessionService.startTaskSession({
						taskId: body.taskId,
						cwd: taskCwd,
						prompt: body.prompt,
						taskTitle: resolvedClineTitle.length > 0 ? resolvedClineTitle : undefined,
						images: body.images,
						resumeFromTrash: body.resumeFromTrash,
						providerId: clineLaunchConfig.providerId,
						modelId: clineLaunchConfig.modelId,
						mode: requestedClineTaskMode,
						startInPlanMode: body.startInPlanMode,
						apiKey: clineLaunchConfig.apiKey,
						baseUrl: clineLaunchConfig.baseUrl,
						reasoningEffort: clineLaunchConfig.reasoningEffort,
						homeAgentScope,
					});

					let nextSummary = summary;
					if (shouldCaptureTurnCheckpoint) {
						try {
							const nextTurn = (summary.latestTurnCheckpoint?.turn ?? 0) + 1;
							const checkpoint = await captureTaskTurnCheckpoint({
								cwd: taskCwd,
								taskId: body.taskId,
								turn: nextTurn,
							});
							nextSummary = clineTaskSessionService.applyTurnCheckpoint(body.taskId, checkpoint) ?? summary;
						} catch {
							// Best effort checkpointing only.
						}
					}

					return {
						ok: true,
						summary: nextSummary,
					};
				}

				const resolvedConfig =
					effectiveAgentId !== scopedRuntimeConfig.selectedAgentId
						? { ...scopedRuntimeConfig, selectedAgentId: effectiveAgentId }
						: scopedRuntimeConfig;
				const resolved = resolveAgentCommand(resolvedConfig);
				if (!resolved) {
					return {
						ok: false,
						summary: null,
						error: "No runnable agent command is configured. Open Settings, install a supported CLI, and select it.",
					};
				}
				const summary = await terminalManager.startTaskSession({
					taskId: body.taskId,
					agentId: resolved.agentId,
					binary: resolved.binary,
					args: resolved.args,
					autonomousModeEnabled: scopedRuntimeConfig.agentAutonomousModeEnabled,
					cwd: taskCwd,
					prompt: body.prompt,
					images: body.images,
					startInPlanMode: body.startInPlanMode,
					resumeFromTrash: body.resumeFromTrash,
					cols: body.cols,
					rows: body.rows,
					workspaceId: workspaceScope.workspaceId,
					homeAgentScope,
				});

				let nextSummary = summary;
				if (shouldCaptureTurnCheckpoint) {
					try {
						const nextTurn = (summary.latestTurnCheckpoint?.turn ?? 0) + 1;
						const checkpoint = await captureTaskTurnCheckpoint({
							cwd: taskCwd,
							taskId: body.taskId,
							turn: nextTurn,
						});
						nextSummary = terminalManager.applyTurnCheckpoint(body.taskId, checkpoint) ?? summary;
					} catch {
						// Best effort checkpointing only.
					}
				}
				return {
					ok: true,
					summary: nextSummary,
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					ok: false,
					summary: null,
					error: message,
				};
			}
		},
		stopTaskSession: async (workspaceScope, input) => {
			try {
				const body = parseTaskSessionStopRequest(input);
				const clineTaskSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
				const clineSummary = await clineTaskSessionService.stopTaskSession(body.taskId);
				if (clineSummary) {
					return {
						ok: true,
						summary: clineSummary,
					};
				}
				const terminalManager = await deps.getScopedTerminalManager(workspaceScope);
				const summary = terminalManager.stopTaskSession(body.taskId);
				return {
					ok: Boolean(summary),
					summary,
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					ok: false,
					summary: null,
					error: message,
				};
			}
		},
		disposeTaskChatSession: async (workspaceScope, input) => {
			try {
				const body = parseTaskSessionDisposeRequest(input);
				const clineTaskSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
				await clineTaskSessionService.disposeTaskSession(body.taskId);
				return {
					ok: true,
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					ok: false,
					error: message,
				};
			}
		},
		sendTaskSessionInput: async (workspaceScope, input) => {
			try {
				const body = parseTaskSessionInputRequest(input);
				const payloadText = body.appendNewline ? `${body.text}\n` : body.text;
				const clineTaskSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
				const clineSummary = await clineTaskSessionService.sendTaskSessionInput(body.taskId, payloadText);
				if (clineSummary) {
					return {
						ok: true,
						summary: clineSummary,
					};
				}
				const terminalManager = await deps.getScopedTerminalManager(workspaceScope);
				const summary = terminalManager.writeInput(body.taskId, Buffer.from(payloadText, "utf8"));
				if (!summary) {
					return {
						ok: false,
						summary: null,
						error: "Task session is not running.",
					};
				}
				return {
					ok: true,
					summary,
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					ok: false,
					summary: null,
					error: message,
				};
			}
		},
		getTaskChatMessages: async (workspaceScope, input) => {
			try {
				const body = parseTaskChatMessagesRequest(input);
				const clineTaskSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
				const summary = clineTaskSessionService.getSummary(body.taskId);
				const allMessages = await clineTaskSessionService.loadTaskSessionMessages(body.taskId);
				if (!summary && allMessages.length === 0) {
					return {
						ok: false,
						messages: [],
						error: "Task chat session is not available.",
					};
				}
				// Window the transcript so a long session never ships its full
				// history in one response. `before` selects everything older than a
				// cursor message; `limit` keeps only the newest N of the selection.
				// With neither set this returns the whole array (legacy behavior).
				const cursorIndex = body.before ? allMessages.findIndex((message) => message.id === body.before) : -1;
				const upperBound = cursorIndex >= 0 ? cursorIndex : allMessages.length;
				const lowerBound = body.limit !== undefined ? Math.max(0, upperBound - body.limit) : 0;
				const messages =
					lowerBound > 0 || upperBound < allMessages.length
						? allMessages.slice(lowerBound, upperBound)
						: allMessages;
				return {
					ok: true,
					messages,
					hasMore: lowerBound > 0,
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					ok: false,
					messages: [],
					error: message,
				};
			}
		},
		getTaskActivity: async (workspaceScope, input) => {
			try {
				const body = parseTaskActivityRequest(input);
				const clineTaskSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
				const clineSummary = clineTaskSessionService.getSummary(body.taskId);
				const clineMessages = await clineTaskSessionService.loadTaskSessionMessages(body.taskId);
				// Native-Cline path: a chat transcript exists. Return the newest window
				// (mirroring getTaskChatMessages) — UNCHANGED behavior for Cline agents.
				if (clineSummary || clineMessages.length > 0) {
					const messages =
						body.limit !== undefined
							? clineMessages.slice(Math.max(0, clineMessages.length - body.limit))
							: clineMessages;
					return {
						ok: true,
						source: "cline",
						messages,
						terminalOutput: null,
						hookActivity: clineSummary?.latestHookActivity ?? null,
					};
				}
				// Terminal (Claude Code / Codex / …) path: there is no Cline chat store,
				// so surface the recent PTY output and the latest hook activity instead
				// of the legacy "not available" error, giving Jarvis content to summarize.
				const terminalManager = await deps.getScopedTerminalManager(workspaceScope);
				const recentOutput = await terminalManager.getRecentOutput(body.taskId);
				const hookActivity = terminalManager.getSummary(body.taskId)?.latestHookActivity ?? null;
				const terminalOutput = recentOutput && recentOutput.trim().length > 0 ? recentOutput : null;
				if (!terminalOutput && !hookActivity) {
					return {
						ok: false,
						source: "none",
						messages: [],
						terminalOutput: null,
						hookActivity: null,
						error: "Task activity is not available.",
					};
				}
				return {
					ok: true,
					source: terminalOutput ? "terminal" : "hook",
					messages: [],
					terminalOutput,
					hookActivity,
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					ok: false,
					source: "none",
					messages: [],
					terminalOutput: null,
					hookActivity: null,
					error: message,
				};
			}
		},
		getClineSlashCommands: async (workspaceScope) => {
			if (!workspaceScope) {
				return {
					commands: [],
				};
			}
			const clineTaskSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
			return {
				commands: await clineTaskSessionService.listSlashCommands(workspaceScope.workspacePath),
			};
		},
		reloadTaskChatSession: async (workspaceScope, input) => {
			try {
				const body = parseTaskChatReloadRequest(input);
				const clineTaskSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
				let summary = await clineTaskSessionService.reloadTaskSession(body.taskId);
				if (!summary && isHomeAgentSessionId(body.taskId)) {
					const clineLaunchConfig = await clineProviderService.resolveLaunchConfig();
					summary = await clineTaskSessionService.startTaskSession({
						taskId: body.taskId,
						cwd: workspaceScope.workspacePath,
						prompt: "",
						resumeFromPersistence: true,
						providerId: clineLaunchConfig.providerId,
						modelId: clineLaunchConfig.modelId,
						apiKey: clineLaunchConfig.apiKey,
						baseUrl: clineLaunchConfig.baseUrl,
						reasoningEffort: clineLaunchConfig.reasoningEffort,
						homeAgentScope: await resolveHomeAgentScopeForSession(workspaceScope, body.taskId),
					});
				}
				if (!summary) {
					return {
						ok: false,
						summary: null,
						error: "Task chat session is not available.",
					};
				}
				return {
					ok: true,
					summary,
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					ok: false,
					summary: null,
					error: message,
				};
			}
		},
		abortTaskChatTurn: async (workspaceScope, input) => {
			try {
				const body = parseTaskChatAbortRequest(input);
				const clineTaskSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
				const summary = await clineTaskSessionService.abortTaskSession(body.taskId);
				if (!summary) {
					return {
						ok: false,
						summary: null,
						error: "Task chat session is not running.",
					};
				}
				return {
					ok: true,
					summary,
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					ok: false,
					summary: null,
					error: message,
				};
			}
		},
		cancelTaskChatTurn: async (workspaceScope, input) => {
			try {
				const body = parseTaskChatCancelRequest(input);
				const clineTaskSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
				const summary = await clineTaskSessionService.cancelTaskTurn(body.taskId);
				if (!summary) {
					return {
						ok: false,
						summary: null,
						error: "Task chat session turn is not running.",
					};
				}
				return {
					ok: true,
					summary,
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					ok: false,
					summary: null,
					error: message,
				};
			}
		},
		getClineProviderCatalog: async (_workspaceScope) => {
			return await clineProviderService.getProviderCatalog();
		},
		getClineAccountProfile: async (_workspaceScope) => {
			return await clineProviderService.getClineAccountProfile();
		},
		getClineKanbanAccess: async (_workspaceScope) => {
			return await clineProviderService.getClineKanbanAccess();
		},
		getFeaturebaseToken: async (_workspaceScope) => {
			return await clineProviderService.getFeaturebaseToken();
		},
		getClineAccountBalance: async (_workspaceScope) => {
			return await clineProviderService.getClineAccountBalance();
		},
		getClineAccountOrganizations: async (_workspaceScope) => {
			return await clineProviderService.getClineAccountOrganizations();
		},
		switchClineAccount: async (_workspaceScope, input) => {
			const body = parseClineAccountSwitchRequest(input);
			return await clineProviderService.switchClineAccount(body.organizationId);
		},
		getClineProviderModels: async (_workspaceScope, input) => {
			const body = parseClineProviderModelsRequest(input);
			return await clineProviderService.getProviderModels(body.providerId);
		},
		getClineMcpAuthStatuses: async (_workspaceScope) => {
			const statuses = await clineMcpRuntimeService.getAuthStatuses();
			return {
				statuses,
			};
		},
		runClineMcpServerOAuth: async (_workspaceScope, input) => {
			const body = parseClineMcpOAuthRequest(input);
			const response = await clineMcpRuntimeService.authorizeServer({
				serverName: body.serverName,
				onAuthorizationUrl: (url: string) => {
					openInBrowser(url);
				},
			});
			deps.bumpClineSessionContextVersion?.();
			return response;
		},
		getClineMcpSettings: async (_workspaceScope) => {
			return clineMcpSettingsService.loadSettings();
		},
		saveClineMcpSettings: async (_workspaceScope, input) => {
			const body = parseClineMcpSettingsSaveRequest(input);
			const response = await clineMcpSettingsService.saveSettings(body);
			deps.bumpClineSessionContextVersion?.();
			return response;
		},
		runClineProviderOAuthLogin: async (_workspaceScope, input) => {
			const body = parseClineOauthLoginRequest(input);
			const response = await clineProviderService.runOauthLogin({
				providerId: body.provider,
				baseUrl: body.baseUrl,
			});
			if (response.ok) {
				deps.bumpClineSessionContextVersion?.();
			}
			return response;
		},
		startClineDeviceAuth: async () => {
			return await clineProviderService.startDeviceAuth();
		},
		completeClineDeviceAuth: async (_workspaceScope, input) => {
			const body = parseClineDeviceAuthCompleteRequest(input);
			const response = await clineProviderService.completeDeviceAuth({
				deviceCode: body.deviceCode,
				expiresInSeconds: body.expiresInSeconds,
				pollIntervalSeconds: body.pollIntervalSeconds,
				baseUrl: body.baseUrl,
			});
			if (response.ok) {
				deps.bumpClineSessionContextVersion?.();
			}
			return response;
		},
		sendTaskChatMessage: async (workspaceScope, input) => {
			try {
				const body = parseTaskChatSendRequest(input);
				const clineTaskSessionService = await deps.getScopedClineTaskSessionService(workspaceScope);
				if (isClineClearSlashCommand(body.text)) {
					const summary = await clineTaskSessionService.clearTaskSession(body.taskId);
					deps.broadcastTaskChatCleared?.(workspaceScope.workspaceId, body.taskId);
					return {
						ok: true,
						summary,
						message: null,
					};
				}
				const requestedMode = body.mode;
				let summary = await clineTaskSessionService.sendTaskSessionInput(
					body.taskId,
					body.text,
					requestedMode,
					body.images,
				);
				if (!summary) {
					if (!isHomeAgentSessionId(body.taskId)) {
						const reboundSummary = await clineTaskSessionService.rebindPersistedTaskSession(body.taskId);
						if (reboundSummary) {
							summary = await clineTaskSessionService.sendTaskSessionInput(
								body.taskId,
								body.text,
								requestedMode,
								body.images,
							);
						}
						if (!summary) {
							return {
								ok: false,
								summary: null,
								error: "Task chat session is not running.",
							};
						}
					} else {
						const clineLaunchConfig = await clineProviderService.resolveLaunchConfig();
						summary = await clineTaskSessionService.startTaskSession({
							taskId: body.taskId,
							cwd: workspaceScope.workspacePath,
							prompt: body.text,
							images: body.images,
							resumeFromPersistence: true,
							providerId: clineLaunchConfig.providerId,
							modelId: clineLaunchConfig.modelId,
							mode: requestedMode,
							apiKey: clineLaunchConfig.apiKey,
							baseUrl: clineLaunchConfig.baseUrl,
							reasoningEffort: clineLaunchConfig.reasoningEffort,
							homeAgentScope: await resolveHomeAgentScopeForSession(workspaceScope, body.taskId),
						});
					}
				}
				const latestMessage = clineTaskSessionService.listMessages(body.taskId).at(-1) ?? null;
				return {
					ok: true,
					summary,
					message: latestMessage,
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					ok: false,
					summary: null,
					error: message,
				};
			}
		},
		startShellSession: async (workspaceScope, input) => {
			try {
				const body = parseShellSessionStartRequest(input);
				const terminalManager = await deps.getScopedTerminalManager(workspaceScope);
				const shell = deps.resolveInteractiveShellCommand();
				const shellCwd = body.workspaceTaskId
					? await resolveTaskCwd({
							cwd: workspaceScope.workspacePath,
							taskId: body.workspaceTaskId,
							baseRef: body.baseRef,
							ensure: true,
						})
					: workspaceScope.workspacePath;
				const summary = await terminalManager.startShellSession({
					taskId: body.taskId,
					cwd: shellCwd,
					cols: body.cols,
					rows: body.rows,
					binary: shell.binary,
					args: shell.args,
				});
				return {
					ok: true,
					summary,
					shellBinary: shell.binary,
				};
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				return {
					ok: false,
					summary: null,
					shellBinary: null,
					error: message,
				};
			}
		},
		runCommand: async (workspaceScope, input) => {
			try {
				const body = parseCommandRunRequest(input);
				return await deps.runCommand(body.command, workspaceScope.workspacePath);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				throw new TRPCError({
					code: "INTERNAL_SERVER_ERROR",
					message,
				});
			}
		},
		resetAllState: async (_workspaceScope) => {
			await deps.prepareForStateReset?.();
			await Promise.all(
				debugResetTargetPaths.map(async (path) => {
					await rm(path, { recursive: true, force: true });
				}),
			);
			return {
				ok: true,
				clearedPaths: [...debugResetTargetPaths],
			};
		},
		openFile: async (input) => {
			const filePath = input.filePath.trim();
			if (!filePath) {
				throw new TRPCError({
					code: "BAD_REQUEST",
					message: "File path cannot be empty.",
				});
			}
			openInBrowser(filePath);
			return { ok: true };
		},
		getUpdateStatus: async () => {
			return deps.getUpdateStatus();
		},
		runUpdateNow: async () => {
			return await deps.runUpdateNow();
		},
	};

	return runtimeApi;
}
