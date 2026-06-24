// Streams live runtime state to browser clients over websocket.
// It listens to terminal and native Cline updates, normalizes them into the
// shared API contract, and fans out workspace-scoped snapshots and deltas.
import type { IncomingMessage } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import type { ClineTaskMessage, ClineTaskSessionService } from "../cline-sdk/cline-task-session-service";
import type {
	RuntimeClineMcpServerAuthStatus,
	RuntimeStateStreamClineSessionContextUpdatedMessage,
	RuntimeStateStreamErrorMessage,
	RuntimeStateStreamMcpAuthUpdatedMessage,
	RuntimeStateStreamMessage,
	RuntimeStateStreamProjectsMessage,
	RuntimeStateStreamReviewEscalationMessage,
	RuntimeStateStreamReviewMergedMessage,
	RuntimeStateStreamSnapshotMessage,
	RuntimeStateStreamTaskChatClearedMessage,
	RuntimeStateStreamTaskChatMessage,
	RuntimeStateStreamTaskReadyForReviewMessage,
	RuntimeStateStreamTaskSessionsMessage,
	RuntimeStateStreamWorkspaceMetadataMessage,
	RuntimeStateStreamWorkspaceStateMessage,
	RuntimeTaskSessionState,
	RuntimeTaskSessionSummary,
	RuntimeWorkspaceStateResponse,
} from "../core/api-contract";
import { parseHomeAgentSessionId } from "../core/home-agent-session";
import { parseReviewSignalFromText } from "../core/review-escalation-signal";
import { REVIEW_MERGE_THREAD_ID } from "../core/task-board-mutations";
import type { TerminalSessionManager } from "../terminal/session-manager";
import { createWorkspaceMetadataMonitor } from "./workspace-metadata-monitor";
import type { ResolvedWorkspaceStreamTarget, WorkspaceRegistry } from "./workspace-registry";
import { createCoalescingWebSocketSender } from "./ws-coalescing-sender";
import { startWebSocketHeartbeat } from "./ws-heartbeat";

const TASK_SESSION_STREAM_BATCH_MS = 150;
// The projects payload is rebuilt from every project's board on disk, so its
// fan-out is the heaviest broadcast. Streaming-driven triggers are coalesced on
// a trailing edge before the rebuild runs.
const PROJECTS_BROADCAST_DEBOUNCE_MS = 3_000;
// Workspace state broadcasts (hooks, checkpoints, saves) are coalesced per
// workspace so a burst of events collapses into a single rebuild + fan-out.
const WORKSPACE_STATE_BROADCAST_DEBOUNCE_MS = 250;

function buildWorkspaceStateSupersedeKey(workspaceId: string): string {
	return `workspace_state:${workspaceId}`;
}

function buildTaskChatSupersedeKeyPrefix(workspaceId: string, taskId: string): string {
	return `task_chat:${workspaceId}:${taskId}:`;
}

function buildTaskChatSupersedeKey(workspaceId: string, taskId: string, messageId: string): string {
	return `${buildTaskChatSupersedeKeyPrefix(workspaceId, taskId)}${messageId}`;
}

export interface DisposeRuntimeStateWorkspaceOptions {
	disconnectClients?: boolean;
	closeClientErrorMessage?: string;
}

export interface CreateRuntimeStateHubDependencies {
	workspaceRegistry: Pick<
		WorkspaceRegistry,
		"resolveWorkspaceForStream" | "buildProjectsPayload" | "buildWorkspaceStateSnapshot"
	>;
	// Trailing-edge debounce windows for the two coalesced broadcasts. Defaulted
	// to the module constants; overridable so tests need not wait seconds.
	projectsBroadcastDebounceMs?: number;
	workspaceStateBroadcastDebounceMs?: number;
}

export interface RuntimeStateHub {
	trackTerminalManager: (workspaceId: string, manager: TerminalSessionManager) => void;
	trackClineTaskSessionService: (workspaceId: string, workspacePath: string, service: ClineTaskSessionService) => void;
	broadcastTaskChatMessage: (workspaceId: string, taskId: string, message: ClineTaskMessage) => void;
	broadcastTaskChatCleared: (workspaceId: string, taskId: string) => void;
	handleUpgrade: (
		request: IncomingMessage,
		socket: Parameters<WebSocketServer["handleUpgrade"]>[1],
		head: Buffer,
		context: {
			requestedWorkspaceId: string | null;
		},
	) => void;
	disposeWorkspace: (workspaceId: string, options?: DisposeRuntimeStateWorkspaceOptions) => void;
	broadcastRuntimeWorkspaceStateUpdated: (
		workspaceId: string,
		workspacePath: string,
		options?: { workspaceState?: RuntimeWorkspaceStateResponse },
	) => Promise<void>;
	broadcastRuntimeProjectsUpdated: (preferredCurrentProjectId: string | null) => Promise<void>;
	broadcastClineMcpAuthStatusesUpdated: (statuses: RuntimeClineMcpServerAuthStatus[]) => void;
	bumpClineSessionContextVersion: () => void;
	broadcastTaskReadyForReview: (workspaceId: string, taskId: string) => void;
	broadcastReviewEscalation: (
		workspaceId: string,
		escalation: RuntimeStateStreamReviewEscalationMessage["escalation"],
	) => void;
	broadcastReviewMerged: (
		workspaceId: string,
		input: { taskId: string; threadId: string; mergedCommit: string },
	) => void;
	close: () => Promise<void>;
}

export function createRuntimeStateHub(deps: CreateRuntimeStateHubDependencies): RuntimeStateHub {
	const projectsBroadcastDebounceMs = deps.projectsBroadcastDebounceMs ?? PROJECTS_BROADCAST_DEBOUNCE_MS;
	const workspaceStateBroadcastDebounceMs =
		deps.workspaceStateBroadcastDebounceMs ?? WORKSPACE_STATE_BROADCAST_DEBOUNCE_MS;
	const terminalSummaryUnsubscribeByWorkspaceId = new Map<string, () => void>();
	const clineSummaryUnsubscribeByWorkspaceId = new Map<string, () => void>();
	const clineMessageUnsubscribeByWorkspaceId = new Map<string, () => void>();
	const clinePreviousSummaryByWorkspaceId = new Map<string, Map<string, RuntimeTaskSessionSummary>>();
	const pendingTaskSessionSummariesByWorkspaceId = new Map<string, Map<string, RuntimeTaskSessionSummary>>();
	const taskSessionBroadcastTimersByWorkspaceId = new Map<string, NodeJS.Timeout>();
	// Streaming deltas re-broadcast the full accumulated chat message, so pending
	// frames are coalesced per (taskId, messageId) and flushed on the shared batch
	// interval. Messages are full-replacement upserts client-side, which makes
	// latest-wins per message id lossless while distinct messages all still flush.
	const pendingTaskChatMessagesByWorkspaceId = new Map<string, Map<string, RuntimeStateStreamTaskChatMessage>>();
	const taskChatBroadcastTimersByWorkspaceId = new Map<string, NodeJS.Timeout>();
	// Projects payload coalescing. The serialized form of the last broadcast is
	// kept so a debounced rebuild that produces identical data skips the fan-out
	// entirely. lastBroadcastTaskStateByWorkspaceId records the task state already
	// reflected in a projects broadcast: streaming summary flushes (same state,
	// new activity/tokens) must not re-trigger the rebuild, since project task
	// counts only move when a task's state changes.
	let projectsBroadcastTimer: NodeJS.Timeout | null = null;
	let pendingProjectsPreferredId: string | null = null;
	let lastBroadcastProjectsSerialized: string | null = null;
	const lastBroadcastTaskStateByWorkspaceId = new Map<string, Map<string, RuntimeTaskSessionState>>();
	const pendingProjectsBroadcastWorkspaceIds = new Set<string>();
	// Workspace state broadcast coalescing. A pending entry carries the latest
	// known post-mutation state when a caller has it in hand (saveState), or null
	// to force a fresh disk read at flush time.
	const workspaceStateBroadcastTimersByWorkspaceId = new Map<string, NodeJS.Timeout>();
	const pendingWorkspaceStateByWorkspaceId = new Map<
		string,
		{ workspacePath: string; workspaceState: RuntimeWorkspaceStateResponse | null }
	>();
	const runtimeStateClientsByWorkspaceId = new Map<string, Set<WebSocket>>();
	const runtimeStateClients = new Set<WebSocket>();
	const runtimeStateWorkspaceIdByClient = new Map<WebSocket, string>();
	let clineSessionContextVersion = 0;
	const runtimeStateWebSocketServer = new WebSocketServer({ noServer: true });
	const stopHeartbeat = startWebSocketHeartbeat([runtimeStateWebSocketServer]);
	const messageSender = createCoalescingWebSocketSender();
	const workspaceMetadataMonitor = createWorkspaceMetadataMonitor({
		onMetadataUpdated: (workspaceId, workspaceMetadata) => {
			const clients = runtimeStateClientsByWorkspaceId.get(workspaceId);
			if (!clients || clients.size === 0) {
				return;
			}
			const payload: RuntimeStateStreamWorkspaceMetadataMessage = {
				type: "workspace_metadata_updated",
				workspaceId,
				workspaceMetadata,
			};
			const serializedPayload = JSON.stringify(payload);
			for (const client of clients) {
				sendRuntimeStateMessage(client, payload, { serializedPayload });
			}
		},
	});

	// Broadcast loops serialize each payload once and pass it through so the
	// JSON.stringify cost is paid per broadcast, not per connected client. A
	// supersedeKey marks frames that are safe to coalesce latest-wins while a
	// client's socket is backed up (see ws-coalescing-sender).
	const sendRuntimeStateMessage = (
		client: WebSocket,
		payload: RuntimeStateStreamMessage,
		options?: { serializedPayload?: string; supersedeKey?: string },
	) => {
		messageSender.send(client, options?.serializedPayload ?? JSON.stringify(payload), options?.supersedeKey);
	};

	const broadcastRuntimeProjectsUpdated = async (preferredCurrentProjectId: string | null): Promise<void> => {
		if (runtimeStateClients.size === 0) {
			return;
		}
		try {
			const projectsPayload = await deps.workspaceRegistry.buildProjectsPayload(preferredCurrentProjectId);
			const payload: RuntimeStateStreamProjectsMessage = {
				type: "projects_updated",
				currentProjectId: projectsPayload.currentProjectId,
				projects: projectsPayload.projects,
			};
			const serializedPayload = JSON.stringify(payload);
			// Rebuilding the payload re-reads every board, but the result is often
			// identical (streaming activity, idempotent saves). Skip the fan-out
			// when nothing changed since the last send; new clients still receive
			// the current data in their initial snapshot.
			if (serializedPayload === lastBroadcastProjectsSerialized) {
				return;
			}
			lastBroadcastProjectsSerialized = serializedPayload;
			for (const client of runtimeStateClients) {
				sendRuntimeStateMessage(client, payload, { serializedPayload });
			}
		} catch {
			// Ignore transient project summary failures; next update will resync.
		}
	};

	// Coalesce streaming-driven projects rebuilds onto a trailing edge: a burst of
	// task-state transitions across projects collapses into one rebuild + fan-out.
	// Direct callers (saves, project add/remove, prune) still broadcast immediately.
	const scheduleProjectsBroadcast = (preferredCurrentProjectId: string | null) => {
		pendingProjectsPreferredId = preferredCurrentProjectId;
		if (projectsBroadcastTimer) {
			return;
		}
		const timer = setTimeout(() => {
			projectsBroadcastTimer = null;
			const preferred = pendingProjectsPreferredId;
			pendingProjectsPreferredId = null;
			void broadcastRuntimeProjectsUpdated(preferred);
		}, projectsBroadcastDebounceMs);
		timer.unref();
		projectsBroadcastTimer = timer;
	};

	const broadcastClineMcpAuthStatusesUpdated = (statuses: RuntimeClineMcpServerAuthStatus[]) => {
		if (runtimeStateClients.size === 0) {
			return;
		}
		const payload: RuntimeStateStreamMcpAuthUpdatedMessage = {
			type: "mcp_auth_updated",
			statuses,
		};
		const serializedPayload = JSON.stringify(payload);
		for (const client of runtimeStateClients) {
			sendRuntimeStateMessage(client, payload, { serializedPayload });
		}
	};

	const bumpClineSessionContextVersion = () => {
		clineSessionContextVersion += 1;
		if (runtimeStateClients.size === 0) {
			return;
		}
		const payload: RuntimeStateStreamClineSessionContextUpdatedMessage = {
			type: "cline_session_context_updated",
			version: clineSessionContextVersion,
		};
		const serializedPayload = JSON.stringify(payload);
		for (const client of runtimeStateClients) {
			sendRuntimeStateMessage(client, payload, { serializedPayload });
		}
	};

	const flushTaskSessionSummaries = (workspaceId: string) => {
		const pending = pendingTaskSessionSummariesByWorkspaceId.get(workspaceId);
		if (!pending || pending.size === 0) {
			return;
		}
		pendingTaskSessionSummariesByWorkspaceId.delete(workspaceId);
		const summaries = Array.from(pending.values());
		const runtimeClients = runtimeStateClientsByWorkspaceId.get(workspaceId);
		if (runtimeClients && runtimeClients.size > 0) {
			const payload: RuntimeStateStreamTaskSessionsMessage = {
				type: "task_sessions_updated",
				workspaceId,
				summaries,
			};
			const serializedPayload = JSON.stringify(payload);
			for (const client of runtimeClients) {
				sendRuntimeStateMessage(client, payload, { serializedPayload });
			}
		}
		// Only rebuild the global projects payload when a flushed summary actually
		// changed state. Streaming activity keeps state === "running" and updates
		// the per-workspace session frame above without moving project task counts.
		if (pendingProjectsBroadcastWorkspaceIds.delete(workspaceId)) {
			scheduleProjectsBroadcast(workspaceId);
		}
	};

	const queueTaskSessionSummaryBroadcast = (workspaceId: string, summary: RuntimeTaskSessionSummary) => {
		const lastStates =
			lastBroadcastTaskStateByWorkspaceId.get(workspaceId) ?? new Map<string, RuntimeTaskSessionState>();
		if (lastStates.get(summary.taskId) !== summary.state) {
			pendingProjectsBroadcastWorkspaceIds.add(workspaceId);
			lastStates.set(summary.taskId, summary.state);
			lastBroadcastTaskStateByWorkspaceId.set(workspaceId, lastStates);
		}
		const pending =
			pendingTaskSessionSummariesByWorkspaceId.get(workspaceId) ?? new Map<string, RuntimeTaskSessionSummary>();
		pending.set(summary.taskId, summary);
		pendingTaskSessionSummariesByWorkspaceId.set(workspaceId, pending);
		if (taskSessionBroadcastTimersByWorkspaceId.has(workspaceId)) {
			return;
		}
		const timer = setTimeout(() => {
			taskSessionBroadcastTimersByWorkspaceId.delete(workspaceId);
			flushTaskSessionSummaries(workspaceId);
		}, TASK_SESSION_STREAM_BATCH_MS);
		timer.unref();
		taskSessionBroadcastTimersByWorkspaceId.set(workspaceId, timer);
	};

	const flushTaskChatMessages = (workspaceId: string) => {
		const pending = pendingTaskChatMessagesByWorkspaceId.get(workspaceId);
		if (!pending || pending.size === 0) {
			return;
		}
		pendingTaskChatMessagesByWorkspaceId.delete(workspaceId);
		const runtimeClients = runtimeStateClientsByWorkspaceId.get(workspaceId);
		if (!runtimeClients || runtimeClients.size === 0) {
			return;
		}
		for (const payload of pending.values()) {
			const serializedPayload = JSON.stringify(payload);
			const supersedeKey = buildTaskChatSupersedeKey(workspaceId, payload.taskId, payload.message.id);
			for (const client of runtimeClients) {
				sendRuntimeStateMessage(client, payload, { serializedPayload, supersedeKey });
			}
		}
	};

	const broadcastTaskChatMessage = (workspaceId: string, taskId: string, message: ClineTaskMessage) => {
		const runtimeClients = runtimeStateClientsByWorkspaceId.get(workspaceId);
		if (!runtimeClients || runtimeClients.size === 0) {
			return;
		}
		const pending =
			pendingTaskChatMessagesByWorkspaceId.get(workspaceId) ?? new Map<string, RuntimeStateStreamTaskChatMessage>();
		pending.set(`${taskId}:${message.id}`, {
			type: "task_chat_message",
			workspaceId,
			taskId,
			message,
		});
		pendingTaskChatMessagesByWorkspaceId.set(workspaceId, pending);
		if (taskChatBroadcastTimersByWorkspaceId.has(workspaceId)) {
			return;
		}
		const timer = setTimeout(() => {
			taskChatBroadcastTimersByWorkspaceId.delete(workspaceId);
			flushTaskChatMessages(workspaceId);
		}, TASK_SESSION_STREAM_BATCH_MS);
		timer.unref();
		taskChatBroadcastTimersByWorkspaceId.set(workspaceId, timer);
	};

	const broadcastTaskChatCleared = (workspaceId: string, taskId: string) => {
		// Drop queued and parked chat frames for this task so a delayed flush
		// cannot resurrect messages the client just cleared.
		const pending = pendingTaskChatMessagesByWorkspaceId.get(workspaceId);
		if (pending) {
			for (const pendingKey of pending.keys()) {
				if (pendingKey.startsWith(`${taskId}:`)) {
					pending.delete(pendingKey);
				}
			}
		}
		const runtimeClients = runtimeStateClientsByWorkspaceId.get(workspaceId);
		if (!runtimeClients || runtimeClients.size === 0) {
			return;
		}
		const payload: RuntimeStateStreamTaskChatClearedMessage = {
			type: "task_chat_cleared",
			workspaceId,
			taskId,
		};
		const serializedPayload = JSON.stringify(payload);
		const deferredChatPrefix = buildTaskChatSupersedeKeyPrefix(workspaceId, taskId);
		for (const client of runtimeClients) {
			messageSender.dropDeferredFrames(client, deferredChatPrefix);
			sendRuntimeStateMessage(client, payload, { serializedPayload });
		}
	};

	const disposeTaskSessionSummaryBroadcast = (workspaceId: string) => {
		const timer = taskSessionBroadcastTimersByWorkspaceId.get(workspaceId);
		if (timer) {
			clearTimeout(timer);
		}
		taskSessionBroadcastTimersByWorkspaceId.delete(workspaceId);
		pendingTaskSessionSummariesByWorkspaceId.delete(workspaceId);
		const chatTimer = taskChatBroadcastTimersByWorkspaceId.get(workspaceId);
		if (chatTimer) {
			clearTimeout(chatTimer);
		}
		taskChatBroadcastTimersByWorkspaceId.delete(workspaceId);
		pendingTaskChatMessagesByWorkspaceId.delete(workspaceId);
		const workspaceStateTimer = workspaceStateBroadcastTimersByWorkspaceId.get(workspaceId);
		if (workspaceStateTimer) {
			clearTimeout(workspaceStateTimer);
		}
		workspaceStateBroadcastTimersByWorkspaceId.delete(workspaceId);
		pendingWorkspaceStateByWorkspaceId.delete(workspaceId);
		lastBroadcastTaskStateByWorkspaceId.delete(workspaceId);
		pendingProjectsBroadcastWorkspaceIds.delete(workspaceId);
	};

	const cleanupRuntimeStateClient = (client: WebSocket) => {
		messageSender.clearClient(client);
		const workspaceId = runtimeStateWorkspaceIdByClient.get(client);
		if (workspaceId) {
			workspaceMetadataMonitor.disconnectWorkspace(workspaceId);
			const clients = runtimeStateClientsByWorkspaceId.get(workspaceId);
			if (clients) {
				clients.delete(client);
				if (clients.size === 0) {
					runtimeStateClientsByWorkspaceId.delete(workspaceId);
				}
			}
		}
		runtimeStateWorkspaceIdByClient.delete(client);
		runtimeStateClients.delete(client);
	};

	const disposeWorkspace = (workspaceId: string, options?: DisposeRuntimeStateWorkspaceOptions) => {
		const unsubscribeSummary = terminalSummaryUnsubscribeByWorkspaceId.get(workspaceId);
		if (unsubscribeSummary) {
			try {
				unsubscribeSummary();
			} catch {
				// Ignore listener cleanup errors during project removal.
			}
		}
		terminalSummaryUnsubscribeByWorkspaceId.delete(workspaceId);
		const unsubscribeClineSummary = clineSummaryUnsubscribeByWorkspaceId.get(workspaceId);
		if (unsubscribeClineSummary) {
			try {
				unsubscribeClineSummary();
			} catch {
				// Ignore listener cleanup errors during project removal.
			}
		}
		clineSummaryUnsubscribeByWorkspaceId.delete(workspaceId);
		clinePreviousSummaryByWorkspaceId.delete(workspaceId);
		const unsubscribeClineMessage = clineMessageUnsubscribeByWorkspaceId.get(workspaceId);
		if (unsubscribeClineMessage) {
			try {
				unsubscribeClineMessage();
			} catch {
				// Ignore listener cleanup errors during project removal.
			}
		}
		clineMessageUnsubscribeByWorkspaceId.delete(workspaceId);
		disposeTaskSessionSummaryBroadcast(workspaceId);
		workspaceMetadataMonitor.disposeWorkspace(workspaceId);

		if (!options?.disconnectClients) {
			return;
		}

		const runtimeClients = runtimeStateClientsByWorkspaceId.get(workspaceId);
		if (!runtimeClients || runtimeClients.size === 0) {
			runtimeStateClientsByWorkspaceId.delete(workspaceId);
			return;
		}

		for (const runtimeClient of runtimeClients) {
			if (options.closeClientErrorMessage) {
				sendRuntimeStateMessage(runtimeClient, {
					type: "error",
					message: options.closeClientErrorMessage,
				} satisfies RuntimeStateStreamErrorMessage);
			}
			try {
				runtimeClient.close();
			} catch {
				// Ignore close failures while disposing removed workspace clients.
			}
			cleanupRuntimeStateClient(runtimeClient);
		}
		runtimeStateClientsByWorkspaceId.delete(workspaceId);
	};

	const flushWorkspaceStateBroadcast = async (workspaceId: string): Promise<void> => {
		const pending = pendingWorkspaceStateByWorkspaceId.get(workspaceId);
		if (!pending) {
			return;
		}
		pendingWorkspaceStateByWorkspaceId.delete(workspaceId);
		const clients = runtimeStateClientsByWorkspaceId.get(workspaceId);
		if (!clients || clients.size === 0) {
			return;
		}
		try {
			// Use the post-mutation state the caller passed in when available; only
			// fall back to a disk rebuild when a trigger could not supply it (hooks,
			// checkpoints, git actions, CLI-driven saves in another process).
			const workspaceState =
				pending.workspaceState ??
				(await deps.workspaceRegistry.buildWorkspaceStateSnapshot(workspaceId, pending.workspacePath));
			const payload: RuntimeStateStreamWorkspaceStateMessage = {
				type: "workspace_state_updated",
				workspaceId,
				workspaceState,
			};
			const serializedPayload = JSON.stringify(payload);
			const supersedeKey = buildWorkspaceStateSupersedeKey(workspaceId);
			for (const client of clients) {
				sendRuntimeStateMessage(client, payload, { serializedPayload, supersedeKey });
			}
			await workspaceMetadataMonitor.updateWorkspaceState({
				workspaceId,
				workspacePath: pending.workspacePath,
				board: workspaceState.board,
			});
		} catch {
			// Ignore transient state read failures; next update will resync.
		}
	};

	const broadcastRuntimeWorkspaceStateUpdated = (
		workspaceId: string,
		workspacePath: string,
		options?: { workspaceState?: RuntimeWorkspaceStateResponse },
	): Promise<void> => {
		// Last write wins: a caller carrying an explicit post-mutation snapshot
		// records it; a caller without one resets to a disk rebuild, since it
		// signals a change (live session overlay, checkout) that no earlier
		// snapshot captures. saveState re-overlays live sessions at save time, so
		// a later snapshot always supersedes an earlier rebuild request.
		pendingWorkspaceStateByWorkspaceId.set(workspaceId, {
			workspacePath,
			workspaceState: options?.workspaceState ?? null,
		});
		if (workspaceStateBroadcastTimersByWorkspaceId.has(workspaceId)) {
			return Promise.resolve();
		}
		const timer = setTimeout(() => {
			workspaceStateBroadcastTimersByWorkspaceId.delete(workspaceId);
			void flushWorkspaceStateBroadcast(workspaceId);
		}, workspaceStateBroadcastDebounceMs);
		timer.unref();
		workspaceStateBroadcastTimersByWorkspaceId.set(workspaceId, timer);
		return Promise.resolve();
	};

	const broadcastTaskReadyForReview = (workspaceId: string, taskId: string) => {
		const runtimeClients = runtimeStateClientsByWorkspaceId.get(workspaceId);
		if (!runtimeClients || runtimeClients.size === 0) {
			return;
		}
		const payload: RuntimeStateStreamTaskReadyForReviewMessage = {
			type: "task_ready_for_review",
			workspaceId,
			taskId,
			triggeredAt: Date.now(),
		};
		const serializedPayload = JSON.stringify(payload);
		for (const client of runtimeClients) {
			sendRuntimeStateMessage(client, payload, { serializedPayload });
		}
	};

	const broadcastReviewEscalation = (
		workspaceId: string,
		escalation: RuntimeStateStreamReviewEscalationMessage["escalation"],
	) => {
		const runtimeClients = runtimeStateClientsByWorkspaceId.get(workspaceId);
		if (!runtimeClients || runtimeClients.size === 0) {
			return;
		}
		const payload: RuntimeStateStreamReviewEscalationMessage = {
			type: "review_escalation",
			workspaceId,
			escalation,
		};
		const serializedPayload = JSON.stringify(payload);
		for (const client of runtimeClients) {
			sendRuntimeStateMessage(client, payload, { serializedPayload });
		}
	};

	const broadcastReviewMerged = (
		workspaceId: string,
		input: { taskId: string; threadId: string; mergedCommit: string },
	) => {
		const runtimeClients = runtimeStateClientsByWorkspaceId.get(workspaceId);
		if (!runtimeClients || runtimeClients.size === 0) {
			return;
		}
		const payload: RuntimeStateStreamReviewMergedMessage = {
			type: "review_merged",
			workspaceId,
			taskId: input.taskId,
			threadId: input.threadId,
			mergedCommit: input.mergedCommit,
			mergedAt: Date.now(),
		};
		const serializedPayload = JSON.stringify(payload);
		for (const client of runtimeClients) {
			sendRuntimeStateMessage(client, payload, { serializedPayload });
		}
	};

	// Parse the review/merge agent's settled assistant messages for the fenced
	// sentinel block and fan out the merge/escalation event. Deduped by message id
	// so a streamed message that completes mid-flight broadcasts at most once.
	const broadcastedReviewSignalMessageIds = new Set<string>();
	const observeReviewMergeMessage = (workspaceId: string, taskId: string, message: ClineTaskMessage) => {
		if (message.role !== "assistant") {
			return;
		}
		const parsedSession = parseHomeAgentSessionId(taskId);
		if (parsedSession?.threadId !== REVIEW_MERGE_THREAD_ID) {
			return;
		}
		const signal = parseReviewSignalFromText(message.content);
		if (!signal) {
			return;
		}
		const dedupeKey = `${workspaceId}:${message.id}`;
		if (broadcastedReviewSignalMessageIds.has(dedupeKey)) {
			return;
		}
		broadcastedReviewSignalMessageIds.add(dedupeKey);
		if (signal.kind === "merged") {
			broadcastReviewMerged(workspaceId, {
				taskId: signal.signal.taskId,
				threadId: REVIEW_MERGE_THREAD_ID,
				mergedCommit: signal.signal.mergedCommit,
			});
			return;
		}
		broadcastReviewEscalation(workspaceId, {
			...signal.record,
			threadId: REVIEW_MERGE_THREAD_ID,
			workspaceId,
			raisedAt: Date.now(),
		});
	};

	runtimeStateWebSocketServer.on("connection", async (client: WebSocket, context: unknown) => {
		client.on("close", () => {
			cleanupRuntimeStateClient(client);
		});
		try {
			const requestedWorkspaceId =
				typeof context === "object" &&
				context !== null &&
				"requestedWorkspaceId" in context &&
				typeof (context as { requestedWorkspaceId?: unknown }).requestedWorkspaceId === "string"
					? (context as { requestedWorkspaceId: string }).requestedWorkspaceId || null
					: null;
			const workspace: ResolvedWorkspaceStreamTarget = await deps.workspaceRegistry.resolveWorkspaceForStream(
				requestedWorkspaceId,
				{
					onRemovedWorkspace: ({ workspaceId, message }) => {
						disposeWorkspace(workspaceId, {
							disconnectClients: true,
							closeClientErrorMessage: message,
						});
					},
				},
			);
			if (client.readyState !== WebSocket.OPEN) {
				cleanupRuntimeStateClient(client);
				return;
			}

			/*
				Connection setup for workspace-scoped runtime streams is intentionally split into two phases.

				We need the initial snapshot to already contain the first workspace metadata payload, but we do not want
				the client to receive a separate "workspace_metadata_updated" event before that snapshot arrives.

				That race can happen if we register the websocket in runtimeStateClientsByWorkspaceId first and then call
				workspaceMetadataMonitor.connectWorkspace(...). connectWorkspace() performs an immediate refresh, and that
				refresh may broadcast "workspace_metadata_updated" to every currently registered workspace client. In that
				old ordering, a newly connected client could observe:

				1. workspace_metadata_updated
				2. snapshot

				which makes the initial load look wrong and forces the UI to process the same logical data twice in the
				opposite order from what readers expect.

				To avoid that, we:

				1. add the socket only to the global runtimeStateClients set so project-wide broadcasts still work
				2. build workspace state and connect the metadata monitor to get the initial metadata snapshot
				3. send the combined "snapshot" message
				4. only then register the socket in runtimeStateClientsByWorkspaceId so future incremental
				   workspace_metadata_updated events can flow normally

				The extra readyState checks and monitor cleanup below are paired with this delayed registration. If the
				socket closes while we are still assembling or sending the initial snapshot, we must disconnect the
				temporary metadata monitor subscription before returning, otherwise we would leave behind subscriber count
				state for a client that never finished the handshake.
			*/
			runtimeStateClients.add(client);
			let monitorWorkspaceId: string | null = null;
			let didConnectWorkspaceMonitor = false;

			try {
				let projectsPayload: {
					currentProjectId: string | null;
					projects: RuntimeStateStreamProjectsMessage["projects"];
				};
				let workspaceState: RuntimeStateStreamSnapshotMessage["workspaceState"];
				let workspaceMetadata: RuntimeStateStreamSnapshotMessage["workspaceMetadata"];
				if (workspace.workspaceId && workspace.workspacePath) {
					monitorWorkspaceId = workspace.workspaceId;
					[projectsPayload, workspaceState] = await Promise.all([
						deps.workspaceRegistry.buildProjectsPayload(workspace.workspaceId),
						deps.workspaceRegistry.buildWorkspaceStateSnapshot(workspace.workspaceId, workspace.workspacePath),
					]);
					workspaceMetadata = await workspaceMetadataMonitor.connectWorkspace({
						workspaceId: workspace.workspaceId,
						workspacePath: workspace.workspacePath,
						board: workspaceState.board,
					});
					didConnectWorkspaceMonitor = true;
				} else {
					projectsPayload = await deps.workspaceRegistry.buildProjectsPayload(null);
					workspaceState = null;
					workspaceMetadata = null;
				}
				if (client.readyState !== WebSocket.OPEN) {
					if (monitorWorkspaceId) {
						workspaceMetadataMonitor.disconnectWorkspace(monitorWorkspaceId);
					}
					cleanupRuntimeStateClient(client);
					return;
				}
				sendRuntimeStateMessage(client, {
					type: "snapshot",
					currentProjectId: projectsPayload.currentProjectId,
					projects: projectsPayload.projects,
					workspaceState,
					workspaceMetadata,
					clineSessionContextVersion,
				} satisfies RuntimeStateStreamSnapshotMessage);
				if (client.readyState !== WebSocket.OPEN) {
					if (monitorWorkspaceId) {
						workspaceMetadataMonitor.disconnectWorkspace(monitorWorkspaceId);
					}
					cleanupRuntimeStateClient(client);
					return;
				}
				if (monitorWorkspaceId) {
					const workspaceClients =
						runtimeStateClientsByWorkspaceId.get(monitorWorkspaceId) ?? new Set<WebSocket>();
					workspaceClients.add(client);
					runtimeStateClientsByWorkspaceId.set(monitorWorkspaceId, workspaceClients);
					runtimeStateWorkspaceIdByClient.set(client, monitorWorkspaceId);
					const clineSummaries = Array.from(
						clinePreviousSummaryByWorkspaceId.get(monitorWorkspaceId)?.values() ?? [],
					);
					if (clineSummaries.length > 0) {
						sendRuntimeStateMessage(client, {
							type: "task_sessions_updated",
							workspaceId: monitorWorkspaceId,
							summaries: clineSummaries,
						} satisfies RuntimeStateStreamTaskSessionsMessage);
					}
				}
				if (workspace.removedRequestedWorkspacePath) {
					sendRuntimeStateMessage(client, {
						type: "error",
						message: `Project no longer exists on disk and was removed: ${workspace.removedRequestedWorkspacePath}`,
					} satisfies RuntimeStateStreamErrorMessage);
				}
				if (workspace.didPruneProjects) {
					void broadcastRuntimeProjectsUpdated(workspace.workspaceId);
				}
			} catch (error) {
				if (didConnectWorkspaceMonitor && monitorWorkspaceId) {
					workspaceMetadataMonitor.disconnectWorkspace(monitorWorkspaceId);
				}
				const message = error instanceof Error ? error.message : String(error);
				sendRuntimeStateMessage(client, {
					type: "error",
					message,
				} satisfies RuntimeStateStreamErrorMessage);
			}
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			sendRuntimeStateMessage(client, {
				type: "error",
				message,
			} satisfies RuntimeStateStreamErrorMessage);
			client.close();
		}
	});

	return {
		trackTerminalManager: (workspaceId: string, manager: TerminalSessionManager) => {
			if (terminalSummaryUnsubscribeByWorkspaceId.has(workspaceId)) {
				return;
			}
			const unsubscribe = manager.onSummary((summary) => {
				queueTaskSessionSummaryBroadcast(workspaceId, summary);
			});
			terminalSummaryUnsubscribeByWorkspaceId.set(workspaceId, unsubscribe);
		},
		trackClineTaskSessionService: (workspaceId: string, workspacePath: string, service: ClineTaskSessionService) => {
			if (clineSummaryUnsubscribeByWorkspaceId.has(workspaceId)) {
				return;
			}
			const previousSummariesByTaskId = new Map<string, RuntimeTaskSessionSummary>();
			clinePreviousSummaryByWorkspaceId.set(workspaceId, previousSummariesByTaskId);
			for (const summary of service.listSummaries()) {
				previousSummariesByTaskId.set(summary.taskId, summary);
				queueTaskSessionSummaryBroadcast(workspaceId, summary);
			}
			const unsubscribe = service.onSummary((summary) => {
				const previousSummary = previousSummariesByTaskId.get(summary.taskId);
				previousSummariesByTaskId.set(summary.taskId, summary);
				queueTaskSessionSummaryBroadcast(workspaceId, summary);
				const didCheckpointChange =
					previousSummary?.latestTurnCheckpoint?.commit !== summary.latestTurnCheckpoint?.commit ||
					previousSummary?.previousTurnCheckpoint?.commit !== summary.previousTurnCheckpoint?.commit;
				if (didCheckpointChange) {
					void broadcastRuntimeWorkspaceStateUpdated(workspaceId, workspacePath);
				}
				if (
					previousSummary &&
					previousSummary.state !== "awaiting_review" &&
					summary.state === "awaiting_review" &&
					(summary.reviewReason === "hook" ||
						summary.reviewReason === "attention" ||
						summary.reviewReason === "error")
				) {
					broadcastTaskReadyForReview(workspaceId, summary.taskId);
				}
			});
			clineSummaryUnsubscribeByWorkspaceId.set(workspaceId, unsubscribe);
			const unsubscribeMessage = service.onMessage((taskId, message) => {
				broadcastTaskChatMessage(workspaceId, taskId, message);
				observeReviewMergeMessage(workspaceId, taskId, message);
			});
			clineMessageUnsubscribeByWorkspaceId.set(workspaceId, unsubscribeMessage);
		},
		broadcastTaskChatMessage,
		broadcastTaskChatCleared,
		handleUpgrade: (request, socket, head, context) => {
			runtimeStateWebSocketServer.handleUpgrade(request, socket, head, (ws) => {
				runtimeStateWebSocketServer.emit("connection", ws, context);
			});
		},
		disposeWorkspace,
		broadcastRuntimeWorkspaceStateUpdated,
		broadcastRuntimeProjectsUpdated,
		broadcastClineMcpAuthStatusesUpdated,
		bumpClineSessionContextVersion,
		broadcastTaskReadyForReview,
		broadcastReviewEscalation,
		broadcastReviewMerged,
		close: async () => {
			stopHeartbeat();
			for (const timer of taskSessionBroadcastTimersByWorkspaceId.values()) {
				clearTimeout(timer);
			}
			taskSessionBroadcastTimersByWorkspaceId.clear();
			pendingTaskSessionSummariesByWorkspaceId.clear();
			for (const timer of taskChatBroadcastTimersByWorkspaceId.values()) {
				clearTimeout(timer);
			}
			taskChatBroadcastTimersByWorkspaceId.clear();
			pendingTaskChatMessagesByWorkspaceId.clear();
			if (projectsBroadcastTimer) {
				clearTimeout(projectsBroadcastTimer);
				projectsBroadcastTimer = null;
			}
			pendingProjectsPreferredId = null;
			lastBroadcastProjectsSerialized = null;
			lastBroadcastTaskStateByWorkspaceId.clear();
			pendingProjectsBroadcastWorkspaceIds.clear();
			for (const timer of workspaceStateBroadcastTimersByWorkspaceId.values()) {
				clearTimeout(timer);
			}
			workspaceStateBroadcastTimersByWorkspaceId.clear();
			pendingWorkspaceStateByWorkspaceId.clear();
			messageSender.close();
			for (const unsubscribe of terminalSummaryUnsubscribeByWorkspaceId.values()) {
				try {
					unsubscribe();
				} catch {
					// Ignore listener cleanup errors during shutdown.
				}
			}
			terminalSummaryUnsubscribeByWorkspaceId.clear();
			for (const unsubscribe of clineSummaryUnsubscribeByWorkspaceId.values()) {
				try {
					unsubscribe();
				} catch {
					// Ignore listener cleanup errors during shutdown.
				}
			}
			clineSummaryUnsubscribeByWorkspaceId.clear();
			clinePreviousSummaryByWorkspaceId.clear();
			for (const unsubscribe of clineMessageUnsubscribeByWorkspaceId.values()) {
				try {
					unsubscribe();
				} catch {
					// Ignore listener cleanup errors during shutdown.
				}
			}
			clineMessageUnsubscribeByWorkspaceId.clear();
			workspaceMetadataMonitor.close();
			for (const client of runtimeStateClients) {
				try {
					client.terminate();
				} catch {
					// Ignore websocket termination errors during shutdown.
				}
			}
			runtimeStateClients.clear();
			runtimeStateClientsByWorkspaceId.clear();
			runtimeStateWorkspaceIdByClient.clear();
			await new Promise<void>((resolveCloseWebSockets) => {
				runtimeStateWebSocketServer.close(() => {
					resolveCloseWebSockets();
				});
			});
		},
	};
}
