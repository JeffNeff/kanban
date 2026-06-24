import { useEffect, useReducer } from "react";

import type {
	RuntimeClineMcpServerAuthStatus,
	RuntimeProjectSummary,
	RuntimeStateStreamClineSessionContextUpdatedMessage,
	RuntimeStateStreamMcpAuthUpdatedMessage,
	RuntimeStateStreamMessage,
	RuntimeStateStreamProjectsMessage,
	RuntimeStateStreamSnapshotMessage,
	RuntimeStateStreamTaskReadyForReviewMessage,
	RuntimeTaskSessionSummary,
	RuntimeWorkspaceMetadata,
	RuntimeWorkspaceStateResponse,
} from "@/runtime/types";
import { applyReviewEscalation, clearReviewEscalation } from "@/stores/review-escalation-store";
import { applyTaskChatMessage, clearTaskChatMessages, resetTaskChatStore } from "@/stores/task-chat-store";

const STREAM_RECONNECT_BASE_DELAY_MS = 500;
const STREAM_RECONNECT_MAX_DELAY_MS = 5_000;
// If no frame arrives for this long while the tab is visible, assume the socket
// is half-open (laptop sleep, SSH tunnel idle drop) and force a reconnect. The
// server-side websocket heartbeat reaps the server's half; this catches the
// client's half, which a dead TCP path never surfaces as onclose/onerror.
const STREAM_STALE_RECONNECT_MS = 30_000;
const STREAM_STALE_CHECK_INTERVAL_MS = 5_000;

function mergeTaskSessionSummaries(
	currentSessions: Record<string, RuntimeTaskSessionSummary>,
	summaries: RuntimeTaskSessionSummary[],
): Record<string, RuntimeTaskSessionSummary> {
	if (summaries.length === 0) {
		return currentSessions;
	}
	const nextSessions = { ...currentSessions };
	for (const summary of summaries) {
		const existing = nextSessions[summary.taskId];
		if (!existing || existing.updatedAt <= summary.updatedAt) {
			nextSessions[summary.taskId] = summary;
		}
	}
	return nextSessions;
}

function getRuntimeStreamUrl(workspaceId: string | null): string {
	const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
	const url = new URL(`${protocol}//${window.location.host}/api/runtime/ws`);
	if (workspaceId) {
		url.searchParams.set("workspaceId", workspaceId);
	}
	return url.toString();
}

export interface UseRuntimeStateStreamResult {
	currentProjectId: string | null;
	projects: RuntimeProjectSummary[];
	workspaceState: RuntimeWorkspaceStateResponse | null;
	workspaceMetadata: RuntimeWorkspaceMetadata | null;
	latestTaskReadyForReview: RuntimeStateStreamTaskReadyForReviewMessage | null;
	latestMcpAuthStatuses: RuntimeClineMcpServerAuthStatus[] | null;
	clineSessionContextVersion: number;
	streamError: string | null;
	isRuntimeDisconnected: boolean;
	reconnectAttempts: number;
	hasReceivedSnapshot: boolean;
}

interface RuntimeStateStreamStore {
	currentProjectId: string | null;
	projects: RuntimeProjectSummary[];
	workspaceState: RuntimeWorkspaceStateResponse | null;
	workspaceMetadata: RuntimeWorkspaceMetadata | null;
	latestTaskReadyForReview: RuntimeStateStreamTaskReadyForReviewMessage | null;
	latestMcpAuthStatuses: RuntimeClineMcpServerAuthStatus[] | null;
	clineSessionContextVersion: number;
	streamError: string | null;
	isRuntimeDisconnected: boolean;
	reconnectAttempts: number;
	hasReceivedSnapshot: boolean;
}

type RuntimeStateStreamAction =
	| { type: "requested_workspace_changed" }
	| { type: "stream_connected" }
	| { type: "reconnect_scheduled"; attempt: number }
	| { type: "snapshot"; payload: RuntimeStateStreamSnapshotMessage }
	| {
			type: "projects_updated";
			payload: RuntimeStateStreamProjectsMessage;
			nextProjectId: string | null;
	  }
	| { type: "workspace_metadata_updated"; workspaceMetadata: RuntimeWorkspaceMetadata }
	| { type: "task_ready_for_review"; payload: RuntimeStateStreamTaskReadyForReviewMessage }
	| { type: "mcp_auth_updated"; payload: RuntimeStateStreamMcpAuthUpdatedMessage }
	| { type: "cline_session_context_updated"; payload: RuntimeStateStreamClineSessionContextUpdatedMessage }
	| { type: "workspace_state_updated"; workspaceState: RuntimeWorkspaceStateResponse }
	| { type: "task_sessions_updated"; summaries: RuntimeTaskSessionSummary[] }
	| { type: "stream_error"; message: string }
	| { type: "stream_disconnected"; message: string };

function createInitialRuntimeStateStreamStore(requestedWorkspaceId: string | null): RuntimeStateStreamStore {
	return {
		currentProjectId: requestedWorkspaceId,
		projects: [],
		workspaceState: null,
		workspaceMetadata: null,
		latestTaskReadyForReview: null,
		latestMcpAuthStatuses: null,
		clineSessionContextVersion: 0,
		streamError: null,
		isRuntimeDisconnected: false,
		reconnectAttempts: 0,
		hasReceivedSnapshot: false,
	};
}

function resolveProjectIdAfterProjectsUpdate(
	currentProjectId: string | null,
	payload: RuntimeStateStreamProjectsMessage,
): string | null {
	if (currentProjectId && payload.projects.some((project) => project.id === currentProjectId)) {
		return currentProjectId;
	}
	return payload.currentProjectId;
}

function runtimeStateStreamReducer(
	state: RuntimeStateStreamStore,
	action: RuntimeStateStreamAction,
): RuntimeStateStreamStore {
	if (action.type === "requested_workspace_changed") {
		return {
			...state,
			workspaceState: null,
			workspaceMetadata: null,
			streamError: null,
			isRuntimeDisconnected: false,
			reconnectAttempts: 0,
			hasReceivedSnapshot: false,
			latestMcpAuthStatuses: state.latestMcpAuthStatuses,
			clineSessionContextVersion: state.clineSessionContextVersion,
		};
	}
	if (action.type === "stream_connected") {
		return {
			...state,
			streamError: null,
			isRuntimeDisconnected: false,
			reconnectAttempts: 0,
		};
	}
	if (action.type === "reconnect_scheduled") {
		return {
			...state,
			reconnectAttempts: action.attempt,
		};
	}
	if (action.type === "snapshot") {
		const nextWorkspaceState = action.payload.workspaceState
			? {
					...action.payload.workspaceState,
					sessions: mergeTaskSessionSummaries(
						state.workspaceState?.sessions ?? {},
						Object.values(action.payload.workspaceState.sessions ?? {}),
					),
				}
			: null;
		return {
			currentProjectId: action.payload.currentProjectId,
			projects: action.payload.projects,
			workspaceState: nextWorkspaceState,
			workspaceMetadata: action.payload.workspaceMetadata,
			latestTaskReadyForReview: state.latestTaskReadyForReview,
			latestMcpAuthStatuses: state.latestMcpAuthStatuses,
			clineSessionContextVersion: action.payload.clineSessionContextVersion,
			streamError: null,
			isRuntimeDisconnected: false,
			reconnectAttempts: 0,
			hasReceivedSnapshot: true,
		};
	}
	if (action.type === "projects_updated") {
		const didProjectChange = action.nextProjectId !== state.currentProjectId;
		return {
			...state,
			currentProjectId: action.nextProjectId,
			projects: action.payload.projects,
			workspaceState: didProjectChange ? null : state.workspaceState,
			workspaceMetadata: didProjectChange ? null : state.workspaceMetadata,
			latestTaskReadyForReview: didProjectChange ? null : state.latestTaskReadyForReview,
			hasReceivedSnapshot: true,
		};
	}
	if (action.type === "workspace_metadata_updated") {
		return {
			...state,
			workspaceMetadata: action.workspaceMetadata,
		};
	}
	if (action.type === "task_ready_for_review") {
		return {
			...state,
			latestTaskReadyForReview: action.payload,
		};
	}
	if (action.type === "mcp_auth_updated") {
		return {
			...state,
			latestMcpAuthStatuses: action.payload.statuses,
		};
	}
	if (action.type === "cline_session_context_updated") {
		return {
			...state,
			clineSessionContextVersion: action.payload.version,
		};
	}
	if (action.type === "workspace_state_updated") {
		const mergedWorkspaceState = {
			...action.workspaceState,
			sessions: mergeTaskSessionSummaries(
				state.workspaceState?.sessions ?? {},
				Object.values(action.workspaceState.sessions ?? {}),
			),
		};
		return {
			...state,
			workspaceState: mergedWorkspaceState,
		};
	}
	if (action.type === "task_sessions_updated") {
		if (!state.workspaceState) {
			return state;
		}
		return {
			...state,
			workspaceState: {
				...state.workspaceState,
				sessions: mergeTaskSessionSummaries(state.workspaceState.sessions, action.summaries),
			},
		};
	}
	if (action.type === "stream_error") {
		return {
			...state,
			streamError: action.message,
			isRuntimeDisconnected: false,
		};
	}
	if (action.type === "stream_disconnected") {
		return {
			...state,
			streamError: action.message,
			isRuntimeDisconnected: true,
		};
	}
	return state;
}

export function useRuntimeStateStream(requestedWorkspaceId: string | null): UseRuntimeStateStreamResult {
	const [state, dispatch] = useReducer(
		runtimeStateStreamReducer,
		requestedWorkspaceId,
		createInitialRuntimeStateStreamStore,
	);
	useEffect(() => {
		let cancelled = false;
		let socket: WebSocket | null = null;
		let reconnectTimer: number | null = null;
		let reconnectAttempt = 0;
		let lastFrameAt = Date.now();
		let activeWorkspaceId = requestedWorkspaceId;
		let requestedWorkspaceForConnection = requestedWorkspaceId;

		dispatch({ type: "requested_workspace_changed" });
		resetTaskChatStore();

		const cleanupSocket = () => {
			if (socket) {
				socket.onopen = null;
				socket.onmessage = null;
				socket.onerror = null;
				socket.onclose = null;
				socket.close();
				socket = null;
			}
		};

		const scheduleReconnect = () => {
			if (cancelled) {
				return;
			}
			if (reconnectTimer !== null) {
				return;
			}
			const delay = Math.min(STREAM_RECONNECT_MAX_DELAY_MS, STREAM_RECONNECT_BASE_DELAY_MS * 2 ** reconnectAttempt);
			reconnectAttempt += 1;
			dispatch({ type: "reconnect_scheduled", attempt: reconnectAttempt });
			reconnectTimer = window.setTimeout(() => {
				connect();
			}, delay);
		};

		// Force an immediate reconnect, bypassing the backoff timer. Used when an
		// external liveness signal (tab regaining focus, network restored, or a
		// stale socket) tells us the current connection is dead even though it has
		// not surfaced an onclose/onerror.
		const forceReconnect = () => {
			if (cancelled) {
				return;
			}
			dispatch({ type: "stream_disconnected", message: "Runtime stream reconnecting." });
			connect();
		};

		const connect = () => {
			if (cancelled) {
				return;
			}
			if (reconnectTimer !== null) {
				window.clearTimeout(reconnectTimer);
				reconnectTimer = null;
			}
			cleanupSocket();
			lastFrameAt = Date.now();
			try {
				socket = new WebSocket(getRuntimeStreamUrl(requestedWorkspaceForConnection));
			} catch (error) {
				dispatch({
					type: "stream_disconnected",
					message: error instanceof Error ? error.message : String(error),
				});
				scheduleReconnect();
				return;
			}
			socket.onopen = () => {
				reconnectAttempt = 0;
				lastFrameAt = Date.now();
				dispatch({ type: "stream_connected" });
			};
			socket.onmessage = (event) => {
				lastFrameAt = Date.now();
				try {
					const payload = JSON.parse(String(event.data)) as RuntimeStateStreamMessage;
					if (payload.type === "snapshot") {
						activeWorkspaceId = payload.currentProjectId;
						resetTaskChatStore();
						dispatch({ type: "snapshot", payload });
						return;
					}
					if (payload.type === "projects_updated") {
						const previousWorkspaceId = activeWorkspaceId;
						const nextProjectId = resolveProjectIdAfterProjectsUpdate(activeWorkspaceId, payload);
						activeWorkspaceId = nextProjectId;
						dispatch({
							type: "projects_updated",
							payload,
							nextProjectId,
						});
						if (nextProjectId && nextProjectId !== previousWorkspaceId) {
							requestedWorkspaceForConnection = nextProjectId;
							dispatch({ type: "requested_workspace_changed" });
							resetTaskChatStore();
							connect();
						}
						return;
					}
					if (payload.type === "workspace_state_updated") {
						if (payload.workspaceId !== activeWorkspaceId) {
							return;
						}
						dispatch({
							type: "workspace_state_updated",
							workspaceState: payload.workspaceState,
						});
						return;
					}
					if (payload.type === "workspace_metadata_updated") {
						if (payload.workspaceId !== activeWorkspaceId) {
							return;
						}
						dispatch({
							type: "workspace_metadata_updated",
							workspaceMetadata: payload.workspaceMetadata,
						});
						return;
					}
					if (payload.type === "task_chat_message") {
						if (payload.workspaceId !== activeWorkspaceId) {
							return;
						}
						applyTaskChatMessage(payload.taskId, payload.message);
						return;
					}
					if (payload.type === "task_chat_cleared") {
						if (payload.workspaceId !== activeWorkspaceId) {
							return;
						}
						clearTaskChatMessages(payload.taskId);
						return;
					}
					if (payload.type === "task_sessions_updated") {
						if (payload.workspaceId !== activeWorkspaceId) {
							return;
						}
						dispatch({
							type: "task_sessions_updated",
							summaries: payload.summaries,
						});
						return;
					}
					if (payload.type === "task_ready_for_review") {
						if (payload.workspaceId !== activeWorkspaceId) {
							return;
						}
						dispatch({
							type: "task_ready_for_review",
							payload,
						});
						return;
					}
					if (payload.type === "review_escalation") {
						if (payload.workspaceId !== activeWorkspaceId) {
							return;
						}
						applyReviewEscalation(payload.escalation);
						return;
					}
					if (payload.type === "review_merged") {
						if (payload.workspaceId !== activeWorkspaceId) {
							return;
						}
						clearReviewEscalation(payload.taskId);
						return;
					}
					if (payload.type === "mcp_auth_updated") {
						dispatch({
							type: "mcp_auth_updated",
							payload,
						});
						return;
					}
					if (payload.type === "cline_session_context_updated") {
						dispatch({
							type: "cline_session_context_updated",
							payload,
						});
						return;
					}
					if (payload.type === "error") {
						dispatch({
							type: "stream_error",
							message: payload.message,
						});
					}
				} catch {
					// Ignore malformed stream messages.
				}
			};
			socket.onclose = () => {
				if (cancelled) {
					return;
				}
				dispatch({
					type: "stream_disconnected",
					message: "Runtime stream disconnected.",
				});
				scheduleReconnect();
			};
			socket.onerror = () => {
				if (cancelled) {
					return;
				}
				dispatch({
					type: "stream_disconnected",
					message: "Runtime stream connection failed.",
				});
				// onerror does not always precede an onclose (notably for sockets that
				// never finished opening), so schedule a reconnect here too. The timer
				// guard makes this a no-op when onclose also fires.
				scheduleReconnect();
			};
		};

		// Half-open sockets (laptop sleep, idle SSH tunnel drop) never fire onclose
		// or onerror, so the connection looks alive while no frames arrive. Probe the
		// gap between frames while the tab is visible and force a reconnect once the
		// socket has been silent past the staleness window.
		const staleCheckTimer = window.setInterval(() => {
			if (cancelled || document.visibilityState !== "visible") {
				return;
			}
			if (!socket || socket.readyState !== WebSocket.OPEN) {
				return;
			}
			if (Date.now() - lastFrameAt > STREAM_STALE_RECONNECT_MS) {
				forceReconnect();
			}
		}, STREAM_STALE_CHECK_INTERVAL_MS);

		const handleVisibilityChange = () => {
			if (cancelled || document.visibilityState !== "visible") {
				return;
			}
			// Returning to a backgrounded tab is the first moment we can notice a
			// socket that died while suspended; reconnect if it is no longer open or
			// has gone silent during the idle period.
			if (!socket || socket.readyState !== WebSocket.OPEN || Date.now() - lastFrameAt > STREAM_STALE_RECONNECT_MS) {
				forceReconnect();
			}
		};

		const handleOnline = () => {
			if (cancelled) {
				return;
			}
			if (!socket || socket.readyState !== WebSocket.OPEN) {
				forceReconnect();
			}
		};

		document.addEventListener("visibilitychange", handleVisibilityChange);
		window.addEventListener("online", handleOnline);

		connect();

		return () => {
			cancelled = true;
			window.clearInterval(staleCheckTimer);
			document.removeEventListener("visibilitychange", handleVisibilityChange);
			window.removeEventListener("online", handleOnline);
			if (reconnectTimer != null) {
				window.clearTimeout(reconnectTimer);
			}
			cleanupSocket();
		};
	}, [requestedWorkspaceId]);

	return {
		currentProjectId: state.currentProjectId,
		projects: state.projects,
		workspaceState: state.workspaceState,
		workspaceMetadata: state.workspaceMetadata,
		latestTaskReadyForReview: state.latestTaskReadyForReview,
		latestMcpAuthStatuses: state.latestMcpAuthStatuses,
		clineSessionContextVersion: state.clineSessionContextVersion,
		streamError: state.streamError,
		isRuntimeDisconnected: state.isRuntimeDisconnected,
		reconnectAttempts: state.reconnectAttempts,
		hasReceivedSnapshot: state.hasReceivedSnapshot,
	};
}
