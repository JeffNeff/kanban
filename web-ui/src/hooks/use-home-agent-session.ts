// Manages the synthetic home agent session lifecycle for the sidebar.
// It keeps one in-memory session identity stable per (workspace, sprint-lane
// thread) while the app stays open and rotates it only when the selected agent
// configuration meaningfully changes. Each thread tab owns its own descriptor;
// switching tabs must never tear down another tab's session.

import {
	createHomeAgentSessionId,
	isHomeAgentSessionIdForWorkspace,
	parseHomeAgentSessionId,
} from "@runtime-home-agent-session";
import type { Dispatch, SetStateAction } from "react";
import { useEffect, useMemo, useRef } from "react";

import { notifyError } from "@/components/app-toaster";
import { getRuntimeClineProviderSettings, isNativeClineAgentSelected } from "@/runtime/native-agent";
import { estimateTaskSessionGeometry } from "@/runtime/task-session-geometry";
import { getRuntimeTrpcClient } from "@/runtime/trpc-client";
import type { RuntimeConfigResponse, RuntimeGitRepositoryInfo, RuntimeTaskSessionSummary } from "@/runtime/types";
import type { BoardThread } from "@/types/board";

type HomeAgentPanelMode = "chat" | "terminal";

interface HomeAgentDescriptor {
	panelMode: HomeAgentPanelMode;
	descriptorKey: string;
	taskId: string;
	threadId: string;
}

interface UseHomeAgentSessionInput {
	currentProjectId: string | null;
	runtimeProjectConfig: RuntimeConfigResponse | null;
	workspaceGit: RuntimeGitRepositoryInfo | null;
	clineSessionContextVersion: number;
	// All sprint-lane threads on the board and the tab the sidebar is showing.
	// Only the active tab eager-starts; inactive tabs cold-start lazily on focus.
	threads: BoardThread[];
	activeThreadId: string;
	sessionSummaries: Record<string, RuntimeTaskSessionSummary>;
	setSessionSummaries: Dispatch<SetStateAction<Record<string, RuntimeTaskSessionSummary>>>;
	upsertSessionSummary: (summary: RuntimeTaskSessionSummary) => void;
}

interface UseHomeAgentSessionResult {
	panelMode: HomeAgentPanelMode | null;
	taskId: string | null;
}

interface HomeAgentSessionIdentity {
	workspaceId: string;
	taskId: string;
}

interface HomeAgentWorkspaceDescriptor {
	descriptorKey: string;
	panelMode: HomeAgentPanelMode;
	taskId: string;
	threadId: string;
}

function buildClineDescriptor(config: RuntimeConfigResponse): string {
	const clineProviderSettings = getRuntimeClineProviderSettings(config);
	return JSON.stringify({
		agentId: config.selectedAgentId,
		providerId: clineProviderSettings.providerId ?? clineProviderSettings.oauthProvider ?? "",
		modelId: clineProviderSettings.modelId ?? "",
		baseUrl: clineProviderSettings.baseUrl ?? "",
		reasoningEffort: clineProviderSettings.reasoningEffort ?? null,
	});
}

function buildTerminalDescriptor(config: RuntimeConfigResponse): string {
	return JSON.stringify({
		agentId: config.selectedAgentId,
		command: config.effectiveCommand ?? "",
	});
}

function resolveHomeAgentBaseRef(workspaceGit: RuntimeGitRepositoryInfo | null): string {
	return workspaceGit?.currentBranch ?? workspaceGit?.defaultBranch ?? "HEAD";
}

// Drop only the stale home sessions for ONE thread (superseded by a fresh
// descriptor key within that same thread). Every other thread's sessions are
// left untouched so the persistent tabs never kill each other.
function pruneSupersededThreadHomeAgentSessions(
	setSessionSummaries: Dispatch<SetStateAction<Record<string, RuntimeTaskSessionSummary>>>,
	workspaceId: string,
	threadId: string,
	keepTaskId: string | null,
): void {
	setSessionSummaries((currentSessions) => {
		let didChange = false;
		const nextSessions: Record<string, RuntimeTaskSessionSummary> = {};

		for (const [taskId, summary] of Object.entries(currentSessions)) {
			if (isHomeAgentSessionIdForWorkspace(taskId, workspaceId) && taskId !== keepTaskId) {
				const parsed = parseHomeAgentSessionId(taskId);
				if (parsed?.threadId === threadId) {
					didChange = true;
					continue;
				}
			}
			nextSessions[taskId] = summary;
		}

		return didChange ? nextSessions : currentSessions;
	});
}

// Drop home sessions whose thread no longer exists on the board (lane deleted).
function pruneRemovedThreadHomeAgentSessions(
	setSessionSummaries: Dispatch<SetStateAction<Record<string, RuntimeTaskSessionSummary>>>,
	workspaceId: string,
	liveThreadIds: Set<string>,
): void {
	setSessionSummaries((currentSessions) => {
		let didChange = false;
		const nextSessions: Record<string, RuntimeTaskSessionSummary> = {};

		for (const [taskId, summary] of Object.entries(currentSessions)) {
			if (isHomeAgentSessionIdForWorkspace(taskId, workspaceId)) {
				const parsed = parseHomeAgentSessionId(taskId);
				if (parsed && !liveThreadIds.has(parsed.threadId)) {
					didChange = true;
					continue;
				}
			}
			nextSessions[taskId] = summary;
		}

		return didChange ? nextSessions : currentSessions;
	});
}

function buildHomeAgentSessionKey(session: HomeAgentSessionIdentity): string {
	return `${session.workspaceId}:${session.taskId}`;
}

function buildWorkspaceThreadKey(workspaceId: string, threadId: string): string {
	return `${workspaceId}:${threadId}`;
}

async function stopHomeAgentSession(session: HomeAgentSessionIdentity | null): Promise<void> {
	if (!session) {
		return;
	}
	try {
		await getRuntimeTrpcClient(session.workspaceId).runtime.stopTaskSession.mutate({
			taskId: session.taskId,
		});
	} catch {
		// Ignore stop errors during cleanup.
	}
}

export function useHomeAgentSession({
	currentProjectId,
	runtimeProjectConfig,
	workspaceGit,
	clineSessionContextVersion,
	threads,
	activeThreadId,
	sessionSummaries,
	setSessionSummaries,
	upsertSessionSummary,
}: UseHomeAgentSessionInput): UseHomeAgentSessionResult {
	const latestBaseRefRef = useRef("HEAD");
	// Descriptors are keyed by workspace -> thread so each tab keeps its own
	// stable session identity across tab switches.
	const homeDescriptorByWorkspaceRef = useRef(new Map<string, Map<string, HomeAgentWorkspaceDescriptor>>());
	const desiredTaskIdByWorkspaceThreadRef = useRef(new Map<string, string>());
	const startedSessionKeysRef = useRef(new Set<string>());
	const pendingStartRequestIdsRef = useRef(new Map<string, number>());
	const previousClineSessionContextVersionByWorkspaceThreadRef = useRef(new Map<string, number>());
	const nextStartRequestIdRef = useRef(0);
	const disposedRef = useRef(false);
	const clineProviderSettings = getRuntimeClineProviderSettings(runtimeProjectConfig);

	useEffect(() => {
		latestBaseRefRef.current = resolveHomeAgentBaseRef(workspaceGit);
	}, [workspaceGit?.currentBranch, workspaceGit?.defaultBranch]);

	const descriptor = useMemo<HomeAgentDescriptor | null>(() => {
		if (!currentProjectId || !runtimeProjectConfig) {
			return null;
		}

		let panelMode: HomeAgentPanelMode;
		let descriptorKey: string;
		if (isNativeClineAgentSelected(runtimeProjectConfig.selectedAgentId)) {
			panelMode = "chat";
			descriptorKey = buildClineDescriptor(runtimeProjectConfig);
		} else {
			if (!runtimeProjectConfig.effectiveCommand) {
				return null;
			}
			panelMode = "terminal";
			descriptorKey = buildTerminalDescriptor(runtimeProjectConfig);
		}

		let workspaceDescriptors = homeDescriptorByWorkspaceRef.current.get(currentProjectId);
		const existingDescriptor = workspaceDescriptors?.get(activeThreadId);
		if (
			existingDescriptor &&
			existingDescriptor.descriptorKey === descriptorKey &&
			existingDescriptor.panelMode === panelMode
		) {
			return {
				panelMode,
				descriptorKey,
				taskId: existingDescriptor.taskId,
				threadId: activeThreadId,
			};
		}

		const taskId = createHomeAgentSessionId(currentProjectId, activeThreadId, runtimeProjectConfig.selectedAgentId);
		if (!workspaceDescriptors) {
			workspaceDescriptors = new Map<string, HomeAgentWorkspaceDescriptor>();
			homeDescriptorByWorkspaceRef.current.set(currentProjectId, workspaceDescriptors);
		}
		workspaceDescriptors.set(activeThreadId, {
			descriptorKey,
			panelMode,
			taskId,
			threadId: activeThreadId,
		});
		return {
			panelMode,
			descriptorKey,
			taskId,
			threadId: activeThreadId,
		};
	}, [
		currentProjectId,
		activeThreadId,
		clineProviderSettings.baseUrl,
		clineProviderSettings.modelId,
		clineProviderSettings.reasoningEffort,
		clineProviderSettings.oauthProvider,
		clineProviderSettings.providerId,
		runtimeProjectConfig?.effectiveCommand,
		runtimeProjectConfig?.selectedAgentId,
	]);

	const descriptorTaskId = descriptor?.taskId ?? null;
	const hasLoadedRuntimeProjectConfig = runtimeProjectConfig !== null;

	useEffect(() => {
		if (!currentProjectId || !hasLoadedRuntimeProjectConfig) {
			return;
		}

		const workspaceThreadKey = buildWorkspaceThreadKey(currentProjectId, activeThreadId);
		const previousTaskId = desiredTaskIdByWorkspaceThreadRef.current.get(workspaceThreadKey) ?? null;

		if (!descriptorTaskId) {
			if (!previousTaskId) {
				return;
			}

			homeDescriptorByWorkspaceRef.current.get(currentProjectId)?.delete(activeThreadId);
			desiredTaskIdByWorkspaceThreadRef.current.delete(workspaceThreadKey);
			startedSessionKeysRef.current.delete(
				buildHomeAgentSessionKey({
					workspaceId: currentProjectId,
					taskId: previousTaskId,
				}),
			);
			pruneSupersededThreadHomeAgentSessions(setSessionSummaries, currentProjectId, activeThreadId, null);
			void stopHomeAgentSession({
				workspaceId: currentProjectId,
				taskId: previousTaskId,
			});
			return;
		}

		if (previousTaskId === descriptorTaskId) {
			return;
		}

		desiredTaskIdByWorkspaceThreadRef.current.set(workspaceThreadKey, descriptorTaskId);
		// Only this thread's stale ids are dropped; sibling tabs stay alive.
		pruneSupersededThreadHomeAgentSessions(setSessionSummaries, currentProjectId, activeThreadId, descriptorTaskId);

		if (!previousTaskId) {
			return;
		}

		// Same thread, the agent config rotated — retire the superseded session.
		startedSessionKeysRef.current.delete(
			buildHomeAgentSessionKey({
				workspaceId: currentProjectId,
				taskId: previousTaskId,
			}),
		);
		void stopHomeAgentSession({
			workspaceId: currentProjectId,
			taskId: previousTaskId,
		});
	}, [currentProjectId, activeThreadId, descriptorTaskId, hasLoadedRuntimeProjectConfig, setSessionSummaries]);

	// When a sprint lane is deleted from the board, tear down its descriptors and
	// drop its now-orphaned home sessions. Skipped until threads have loaded so an
	// empty initial board never wipes live sessions.
	useEffect(() => {
		if (!currentProjectId || threads.length === 0) {
			return;
		}
		const liveThreadIds = new Set(threads.map((thread) => thread.id));
		liveThreadIds.add(activeThreadId);

		const workspaceDescriptors = homeDescriptorByWorkspaceRef.current.get(currentProjectId);
		if (workspaceDescriptors) {
			for (const [threadId, removedDescriptor] of [...workspaceDescriptors]) {
				if (liveThreadIds.has(threadId)) {
					continue;
				}
				workspaceDescriptors.delete(threadId);
				desiredTaskIdByWorkspaceThreadRef.current.delete(buildWorkspaceThreadKey(currentProjectId, threadId));
				previousClineSessionContextVersionByWorkspaceThreadRef.current.delete(
					buildWorkspaceThreadKey(currentProjectId, threadId),
				);
				startedSessionKeysRef.current.delete(
					buildHomeAgentSessionKey({ workspaceId: currentProjectId, taskId: removedDescriptor.taskId }),
				);
				void stopHomeAgentSession({ workspaceId: currentProjectId, taskId: removedDescriptor.taskId });
			}
		}

		pruneRemovedThreadHomeAgentSessions(setSessionSummaries, currentProjectId, liveThreadIds);
	}, [currentProjectId, activeThreadId, threads, setSessionSummaries]);

	// When MCP settings or auth change, the runtime bumps the Cline session context version.
	// Reload the active thread's home chat in place so it keeps the same sidebar task id and
	// messages, but restarts the underlying Cline session with a fresh MCP tool bundle.
	useEffect(() => {
		if (!currentProjectId || !descriptor || descriptor.panelMode !== "chat") {
			return;
		}

		const workspaceThreadKey = buildWorkspaceThreadKey(currentProjectId, descriptor.threadId);
		const previousVersion = previousClineSessionContextVersionByWorkspaceThreadRef.current.get(workspaceThreadKey);
		previousClineSessionContextVersionByWorkspaceThreadRef.current.set(
			workspaceThreadKey,
			clineSessionContextVersion,
		);

		if (previousVersion === undefined || previousVersion === clineSessionContextVersion) {
			return;
		}

		if (!sessionSummaries[descriptor.taskId]) {
			return;
		}

		let cancelled = false;
		void getRuntimeTrpcClient(currentProjectId)
			.runtime.reloadTaskChatSession.mutate({
				taskId: descriptor.taskId,
			})
			.then((response) => {
				if (cancelled || disposedRef.current) {
					return;
				}
				if (!response.ok || !response.summary) {
					throw new Error(response.error ?? "Could not reload home agent session.");
				}
				upsertSessionSummary(response.summary);
			})
			.catch((error) => {
				if (cancelled || disposedRef.current) {
					return;
				}
				const message = error instanceof Error ? error.message : String(error);
				notifyError(message);
			});

		return () => {
			cancelled = true;
		};
	}, [clineSessionContextVersion, currentProjectId, descriptor, sessionSummaries, upsertSessionSummary]);

	useEffect(() => {
		if (!currentProjectId || !descriptor || descriptor.panelMode !== "terminal") {
			return;
		}

		const session = {
			workspaceId: currentProjectId,
			taskId: descriptor.taskId,
		} satisfies HomeAgentSessionIdentity;
		const sessionKey = buildHomeAgentSessionKey(session);
		const workspaceThreadKey = buildWorkspaceThreadKey(session.workspaceId, descriptor.threadId);

		if (desiredTaskIdByWorkspaceThreadRef.current.get(workspaceThreadKey) !== session.taskId) {
			return;
		}

		if (startedSessionKeysRef.current.has(sessionKey)) {
			return;
		}

		if (pendingStartRequestIdsRef.current.has(sessionKey)) {
			return;
		}

		const requestId = nextStartRequestIdRef.current + 1;
		nextStartRequestIdRef.current = requestId;
		pendingStartRequestIdsRef.current.set(sessionKey, requestId);

		void (async () => {
			try {
				const geometry = estimateTaskSessionGeometry(window.innerWidth, window.innerHeight);
				const trpcClient = getRuntimeTrpcClient(session.workspaceId);
				const response = await trpcClient.runtime.startTaskSession.mutate({
					taskId: session.taskId,
					prompt: "",
					baseRef: latestBaseRefRef.current,
					cols: geometry.cols,
					rows: geometry.rows,
				});

				if (!response.ok || !response.summary) {
					throw new Error(response.error ?? "Could not start home agent session.");
				}

				if (pendingStartRequestIdsRef.current.get(sessionKey) !== requestId) {
					return;
				}
				pendingStartRequestIdsRef.current.delete(sessionKey);

				if (desiredTaskIdByWorkspaceThreadRef.current.get(workspaceThreadKey) !== session.taskId) {
					await stopHomeAgentSession(session);
					return;
				}

				if (disposedRef.current) {
					return;
				}

				startedSessionKeysRef.current.add(sessionKey);
				upsertSessionSummary(response.summary);
			} catch (error) {
				if (pendingStartRequestIdsRef.current.get(sessionKey) !== requestId) {
					return;
				}
				pendingStartRequestIdsRef.current.delete(sessionKey);
				if (
					disposedRef.current ||
					desiredTaskIdByWorkspaceThreadRef.current.get(workspaceThreadKey) !== session.taskId
				) {
					return;
				}
				const message = error instanceof Error ? error.message : String(error);
				notifyError(message);
			}
		})();
	}, [currentProjectId, descriptor, sessionSummaries, upsertSessionSummary]);

	useEffect(() => {
		return () => {
			disposedRef.current = true;
			desiredTaskIdByWorkspaceThreadRef.current.clear();
			homeDescriptorByWorkspaceRef.current.clear();
			startedSessionKeysRef.current.clear();
			pendingStartRequestIdsRef.current.clear();
			previousClineSessionContextVersionByWorkspaceThreadRef.current.clear();
		};
	}, []);

	return {
		panelMode: descriptor?.panelMode ?? null,
		taskId: descriptor?.taskId ?? null,
	};
}
