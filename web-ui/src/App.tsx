// Main React composition root for the browser app.
// Keep this file focused on wiring top-level hooks and surfaces together, and
// push runtime-specific orchestration down into hooks and service modules.

import { DEFAULT_SPRINT_THREAD_ID } from "@runtime-task-state";
import { FolderOpen } from "lucide-react";
import type { ReactElement } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AddProjectDialog } from "@/components/add-project-dialog";
import { notifyError, showAppToast } from "@/components/app-toaster";
import { CardDetailView } from "@/components/card-detail-view";
import { ClearTrashDialog } from "@/components/clear-trash-dialog";
import { CodeServerView } from "@/components/code-server-view";
import {
	type DancersConfig,
	DEFAULT_DANCERS_CONFIG,
	normalizeDancersConfig,
} from "@/components/dancers/dancers-config";
import { DancersOverlay } from "@/components/dancers/dancers-overlay";
import { DebugDialog } from "@/components/debug-dialog";
import { DeleteLaneDialog } from "@/components/delete-lane-dialog";
import { AgentTerminalPanel } from "@/components/detail-panels/agent-terminal-panel";
import { FeedbackDialog } from "@/components/feedback-dialog";
import { GitHistoryView } from "@/components/git-history-view";
import { KanbanBoard } from "@/components/kanban-board";
import { LanePersonaPickerDialog } from "@/components/lane-persona-picker-dialog";
import {
	DEFAULT_NYAN_CAT_FREQUENCY,
	isNyanCatFrequency,
	type NyanCatFrequency,
} from "@/components/nyan-cat/nyan-cat-frequency";
import { NyanCatOverlay } from "@/components/nyan-cat/nyan-cat-overlay";
import { ProjectNavigationPanel } from "@/components/project-navigation-panel";
import { RuntimeReconnectingBanner } from "@/components/runtime-reconnecting-banner";
import { RuntimeSettingsDialog, type RuntimeSettingsSection } from "@/components/runtime-settings-dialog";
import { StartupOnboardingDialog } from "@/components/startup-onboarding-dialog";
import { TaskCreateDialog } from "@/components/task-create-dialog";
import { TaskInlineCreateCard } from "@/components/task-inline-create-card";
import { TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogBody,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { UpdateNotificationController } from "@/components/update-notification-controller";
import { NowPlayingOverlay } from "@/components/visualizer/now-playing-overlay";
import { NowPlayingStrip } from "@/components/visualizer/now-playing-strip";
import { createInitialBoardData } from "@/data/board-data";
import { createIdleTaskSession } from "@/hooks/app-utils";
import { KanbanAccessBlockedFallback } from "@/hooks/kanban-access-blocked-fallback";
import { RuntimeDisconnectedFallback } from "@/hooks/runtime-disconnected-fallback";
import { VisualizerActivityProvider } from "@/hooks/use-activity-energy";
import { useAppHotkeys } from "@/hooks/use-app-hotkeys";
import { useBoardInteractions } from "@/hooks/use-board-interactions";
import { useDebugTools } from "@/hooks/use-debug-tools";
import { useDetailTaskNavigation } from "@/hooks/use-detail-task-navigation";
import { useDocumentVisibility } from "@/hooks/use-document-visibility";
import { useGitActions } from "@/hooks/use-git-actions";
import { useHomeSidebarAgentPanel } from "@/hooks/use-home-sidebar-agent-panel";
import { useJarvisPanel } from "@/hooks/use-jarvis-panel";
import { useJarvisSendAgentMessage } from "@/hooks/use-jarvis-send-agent-message";
import { useKanbanAccessGate } from "@/hooks/use-kanban-access-gate";
import { useLaneStatuses } from "@/hooks/use-lane-statuses";
import { useOpenWorkspace } from "@/hooks/use-open-workspace";
import { parseRemovedProjectPathFromStreamError, useProjectNavigation } from "@/hooks/use-project-navigation";
import { useProjectUiState } from "@/hooks/use-project-ui-state";
import { useReviewReadyNotifications } from "@/hooks/use-review-ready-notifications";
import { useShortcutActions } from "@/hooks/use-shortcut-actions";
import { useStartupOnboarding } from "@/hooks/use-startup-onboarding";
import { useTaskBranchOptions } from "@/hooks/use-task-branch-options";
import { useTaskEditor } from "@/hooks/use-task-editor";
import { useTaskSessions } from "@/hooks/use-task-sessions";
import { useTaskStartActions } from "@/hooks/use-task-start-actions";
import { useTerminalPanels } from "@/hooks/use-terminal-panels";
import { useWorkspaceSync } from "@/hooks/use-workspace-sync";
import { LayoutCustomizationsProvider } from "@/resize/layout-customizations";
import { ResizableBottomPane } from "@/resize/resizable-bottom-pane";
import { useProjectNavigationLayout } from "@/resize/use-project-navigation-layout";
import { getTaskAgentNavbarHint, isTaskAgentSetupSatisfied } from "@/runtime/native-agent";
import type { RuntimeClineReasoningEffort, RuntimeTaskSessionSummary } from "@/runtime/types";
import { useRuntimeProjectConfig } from "@/runtime/use-runtime-project-config";
import { useTerminalConnectionReady } from "@/runtime/use-terminal-connection-ready";
import { useWorkspacePersistence } from "@/runtime/use-workspace-persistence";
import {
	createBoardThread,
	deleteBoardThread,
	renameBoardThread,
	saveWorkspaceState,
} from "@/runtime/workspace-state-query";
import { applyTaskDetailClineSettingsChange, findCardSelection } from "@/state/board-state";
import { LocalStorageKey } from "@/storage/local-storage-store";
import { subscribeEditorTab } from "@/stores/editor-tab-store";
import { reconcileReviewEscalations, useReviewEscalationByTaskId } from "@/stores/review-escalation-store";
import {
	getTaskWorkspaceInfo,
	getTaskWorkspaceSnapshot,
	replaceWorkspaceMetadata,
	resetWorkspaceMetadataStore,
} from "@/stores/workspace-metadata-store";
import { useTerminalThemeColors } from "@/terminal/theme-colors";
import type { BoardData } from "@/types";
import { useBooleanLocalStorageValue, useJsonLocalStorageValue, useRawLocalStorageValue } from "@/utils/react-use";

// How many failed reconnect attempts to ride out behind the non-blocking
// "Reconnecting" banner before falling back to the full-screen dead end. The
// stream hook caps its backoff at 5s, so this is ~22s of silent retries — long
// enough to survive sleep/tunnel blips, short enough to surface a real outage.
const STREAM_HARD_FALLBACK_ATTEMPTS = 8;

// Palette for newly-created sprint lanes, cycled by current sprint count. Mirrors
// the status-* design tokens (blue / green / purple / orange / red).
const SPRINT_LANE_COLORS = ["#4C9AFF", "#3FB950", "#A371F7", "#D29922", "#F85149"];

export default function App(): ReactElement {
	const terminalThemeColors = useTerminalThemeColors();
	const [board, setBoard] = useState<BoardData>(() => createInitialBoardData());
	const [sessions, setSessions] = useState<Record<string, RuntimeTaskSessionSummary>>({});
	const [canPersistWorkspaceState, setCanPersistWorkspaceState] = useState(false);
	const [isSettingsOpen, setIsSettingsOpen] = useState(false);
	const [isFeedbackOpen, setIsFeedbackOpen] = useState(false);
	const [isNowPlayingOpen, setIsNowPlayingOpen] = useState(false);
	const [settingsInitialSection, setSettingsInitialSection] = useState<RuntimeSettingsSection | null>(null);
	const [homeSidebarSection, setHomeSidebarSection] = useState<"projects" | "agent">("projects");
	const [reviewMergeEnabled, setReviewMergeEnabled] = useBooleanLocalStorageValue(
		LocalStorageKey.ReviewMergeEnabled,
		false,
	);
	const [nyanCatFrequency, setNyanCatFrequency] = useRawLocalStorageValue<NyanCatFrequency>(
		LocalStorageKey.NyanCatFrequency,
		DEFAULT_NYAN_CAT_FREQUENCY,
		(value) => (isNyanCatFrequency(value) ? value : null),
	);
	const [dancersConfig, setDancersConfig] = useJsonLocalStorageValue<DancersConfig>(
		LocalStorageKey.DancersConfig,
		DEFAULT_DANCERS_CONFIG,
		normalizeDancersConfig,
	);
	const reviewEscalationByTaskId = useReviewEscalationByTaskId();
	const escalatedTaskIds = useMemo(() => new Set(Object.keys(reviewEscalationByTaskId)), [reviewEscalationByTaskId]);
	// Per-lane status rollup (busy / unhealthy / escalated / ready-for-review),
	// derived once here and shared by the sidebar tabs and the board headers.
	const laneStatuses = useLaneStatuses(board, sessions, reviewEscalationByTaskId);
	const [activeThreadId, setActiveThreadId] = useRawLocalStorageValue(
		LocalStorageKey.ActiveSidebarThreadId,
		DEFAULT_SPRINT_THREAD_ID,
		(value) => value.trim() || null,
	);
	const [isCreatingThread, setIsCreatingThread] = useState(false);
	const [isLanePickerOpen, setIsLanePickerOpen] = useState(false);
	// Thread id whose tab should auto-open in rename mode (name-on-create flow).
	const [threadPendingRename, setThreadPendingRename] = useState<string | null>(null);
	// Thread id awaiting delete confirmation (drives the DeleteLaneDialog) and the
	// id of the lane whose delete mutation is currently in flight.
	const [pendingDeleteThreadId, setPendingDeleteThreadId] = useState<string | null>(null);
	const [deletingThreadId, setDeletingThreadId] = useState<string | null>(null);
	const [isClearTrashDialogOpen, setIsClearTrashDialogOpen] = useState(false);
	const [isGitHistoryOpen, setIsGitHistoryOpen] = useState(false);
	const [isEditorOpen, setIsEditorOpen] = useState(false);
	const [isJarvisEnabled, setIsJarvisEnabled] = useBooleanLocalStorageValue(LocalStorageKey.JarvisEnabled, false);
	const [pendingTaskStartAfterEditId, setPendingTaskStartAfterEditId] = useState<string | null>(null);
	const taskEditorResetRef = useRef<() => void>(() => {});
	const lastStreamErrorRef = useRef<string | null>(null);
	const handleProjectSwitchStart = useCallback(() => {
		setCanPersistWorkspaceState(false);
		setIsGitHistoryOpen(false);
		setIsEditorOpen(false);
		setPendingTaskStartAfterEditId(null);
		taskEditorResetRef.current();
	}, []);
	const {
		currentProjectId,
		projects,
		workspaceState: streamedWorkspaceState,
		workspaceMetadata,
		latestTaskReadyForReview,
		latestMcpAuthStatuses,
		clineSessionContextVersion,
		streamError,
		isRuntimeDisconnected,
		reconnectAttempts,
		hasReceivedSnapshot,
		navigationCurrentProjectId,
		removingProjectId,
		hasNoProjects,
		isProjectSwitching,
		handleSelectProject,
		handleAddProject,
		handleAddProjectSuccess,
		handleRemoveProject,
		isAddProjectDialogOpen,
		setIsAddProjectDialogOpen,
		pendingNativeGitInitPath,
		resetProjectNavigationState,
	} = useProjectNavigation({
		onProjectSwitchStart: handleProjectSwitchStart,
	});
	const activeNotificationWorkspaceId = navigationCurrentProjectId;
	const isDocumentVisible = useDocumentVisibility();
	const isInitialRuntimeLoad =
		!hasReceivedSnapshot && currentProjectId === null && projects.length === 0 && !streamError;
	const isAwaitingWorkspaceSnapshot = currentProjectId !== null && streamedWorkspaceState === null;
	const {
		config: runtimeProjectConfig,
		isLoading: isRuntimeProjectConfigLoading,
		refresh: refreshRuntimeProjectConfig,
	} = useRuntimeProjectConfig(currentProjectId);
	const { isBlocked: isKanbanAccessBlocked, refresh: refreshKanbanAccess } = useKanbanAccessGate({
		workspaceId: currentProjectId,
	});
	const isTaskAgentReady = isTaskAgentSetupSatisfied(runtimeProjectConfig);
	const settingsWorkspaceId = navigationCurrentProjectId ?? currentProjectId;
	const { config: settingsRuntimeProjectConfig, refresh: refreshSettingsRuntimeProjectConfig } =
		useRuntimeProjectConfig(settingsWorkspaceId);
	const {
		isStartupOnboardingDialogOpen,
		handleOpenStartupOnboardingDialog,
		handleCloseStartupOnboardingDialog,
		handleSelectOnboardingAgent,
		handleOnboardingClineSetupSaved,
	} = useStartupOnboarding({
		currentProjectId,
		runtimeProjectConfig,
		isRuntimeProjectConfigLoading,
		isTaskAgentReady,
		refreshRuntimeProjectConfig,
		refreshSettingsRuntimeProjectConfig,
	});
	const {
		debugModeEnabled,
		isDebugDialogOpen,
		isResetAllStatePending,
		handleOpenDebugDialog,
		handleShowStartupOnboardingDialog,
		handleDebugDialogOpenChange,
		handleResetAllState,
	} = useDebugTools({
		runtimeProjectConfig,
		settingsRuntimeProjectConfig,
		onOpenStartupOnboardingDialog: handleOpenStartupOnboardingDialog,
	});
	const {
		markConnectionReady: markTerminalConnectionReady,
		prepareWaitForConnection: prepareWaitForTerminalConnectionReady,
	} = useTerminalConnectionReady();
	const readyForReviewNotificationsEnabled = runtimeProjectConfig?.readyForReviewNotificationsEnabled ?? true;
	const shortcuts = runtimeProjectConfig?.shortcuts ?? [];
	const selectedShortcutLabel = useMemo(() => {
		if (shortcuts.length === 0) {
			return null;
		}
		const configured = runtimeProjectConfig?.selectedShortcutLabel ?? null;
		if (configured && shortcuts.some((shortcut) => shortcut.label === configured)) {
			return configured;
		}
		return shortcuts[0]?.label ?? null;
	}, [runtimeProjectConfig?.selectedShortcutLabel, shortcuts]);
	const {
		upsertSession,
		ensureTaskWorkspace,
		startTaskSession,
		startHomeAgentTerminalSession,
		stopTaskSession,
		disposeTaskChatSession,
		sendTaskSessionInput,
		sendTaskChatMessage,
		cancelTaskChatTurn,
		fetchTaskChatMessages,
		cleanupTaskWorkspace,
		fetchTaskWorkspaceInfo,
	} = useTaskSessions({
		currentProjectId,
		setSessions,
	});

	const {
		workspacePath,
		workspaceGit,
		workspaceRevision,
		setWorkspaceRevision,
		workspaceHydrationNonce,
		isWorkspaceStateRefreshing,
		isWorkspaceMetadataPending,
		refreshWorkspaceState,
		resetWorkspaceSyncState,
	} = useWorkspaceSync({
		currentProjectId,
		streamedWorkspaceState,
		hasNoProjects,
		hasReceivedSnapshot,
		isDocumentVisible,
		setBoard,
		setSessions,
		setCanPersistWorkspaceState,
	});
	const { selectedTaskId, selectedCard, setSelectedTaskId, handleBack } = useDetailTaskNavigation({
		board,
		currentProjectId,
		isAwaitingWorkspaceSnapshot,
		isInitialRuntimeLoad,
		isProjectSwitching,
		isWorkspaceMetadataPending,
		onDetailClosed: () => {
			setIsGitHistoryOpen(false);
		},
	});

	useEffect(() => {
		replaceWorkspaceMetadata(workspaceMetadata);
	}, [workspaceMetadata]);

	useEffect(() => {
		if (!isProjectSwitching) {
			return;
		}
		resetWorkspaceMetadataStore();
	}, [isProjectSwitching]);

	const {
		displayedProjects,
		navigationProjectPath,
		shouldShowProjectLoadingState,
		isProjectListLoading,
		shouldUseNavigationPath,
	} = useProjectUiState({
		board,
		canPersistWorkspaceState,
		currentProjectId,
		projects,
		navigationCurrentProjectId,
		selectedTaskId,
		streamError,
		isProjectSwitching,
		isInitialRuntimeLoad,
		isAwaitingWorkspaceSnapshot,
		isWorkspaceMetadataPending,
		hasReceivedSnapshot,
	});

	useReviewReadyNotifications({
		activeWorkspaceId: activeNotificationWorkspaceId,
		board,
		isDocumentVisible,
		latestTaskReadyForReview,
		taskSessions: sessions,
		readyForReviewNotificationsEnabled,
		workspacePath,
	});

	const { createTaskBranchOptions, defaultTaskBranchRef } = useTaskBranchOptions({ workspaceGit });
	const queueTaskStartAfterEdit = useCallback((taskId: string) => {
		setPendingTaskStartAfterEditId(taskId);
	}, []);

	const {
		isInlineTaskCreateOpen,
		newTaskPrompt,
		setNewTaskPrompt,
		newTaskImages,
		setNewTaskImages,
		newTaskStartInPlanMode,
		setNewTaskStartInPlanMode,
		newTaskAutoReviewEnabled,
		setNewTaskAutoReviewEnabled,
		newTaskAutoReviewMode,
		setNewTaskAutoReviewMode,
		isNewTaskStartInPlanModeDisabled,
		newTaskBranchRef,
		setNewTaskBranchRef,
		newTaskAgentId,
		setNewTaskAgentId,
		newTaskClineSettings,
		setNewTaskClineSettings,
		editingTaskId,
		editTaskPrompt,
		setEditTaskPrompt,
		editTaskImages,
		setEditTaskImages,
		editTaskStartInPlanMode,
		setEditTaskStartInPlanMode,
		editTaskAutoReviewEnabled,
		setEditTaskAutoReviewEnabled,
		editTaskAutoReviewMode,
		setEditTaskAutoReviewMode,
		isEditTaskStartInPlanModeDisabled,
		editTaskBranchRef,
		setEditTaskBranchRef,
		editTaskAgentId,
		setEditTaskAgentId,
		editTaskClineSettings,
		setEditTaskClineSettings,
		handleOpenCreateTask,
		handleCancelCreateTask,
		handleOpenEditTask,
		handleCancelEditTask,
		handleSaveEditedTask,
		handleSaveAndStartEditedTask,
		handleSaveTaskTitle,
		handleCreateTask,
		handleCreateTasks,
		resetTaskEditorState,
	} = useTaskEditor({
		board,
		setBoard,
		currentProjectId,
		createTaskBranchOptions,
		defaultTaskBranchRef,
		selectedAgentId: runtimeProjectConfig?.selectedAgentId ?? null,
		setSelectedTaskId,
		queueTaskStartAfterEdit,
	});

	useEffect(() => {
		taskEditorResetRef.current = resetTaskEditorState;
	}, [resetTaskEditorState]);

	useEffect(() => {
		if (!isProjectSwitching) {
			return;
		}
		resetWorkspaceSyncState();
	}, [isProjectSwitching, resetWorkspaceSyncState]);

	useEffect(() => {
		if (!isProjectSwitching) {
			return;
		}
		resetTaskEditorState();
	}, [isProjectSwitching, resetTaskEditorState]);

	const {
		runningGitAction,
		taskGitActionLoadingByTaskId,
		commitTaskLoadingById,
		openPrTaskLoadingById,
		agentCommitTaskLoadingById,
		agentOpenPrTaskLoadingById,
		isDiscardingHomeWorkingChanges,
		gitActionError,
		gitActionErrorTitle,
		clearGitActionError,
		gitHistory,
		runGitAction,
		switchHomeBranch,
		discardHomeWorkingChanges,
		handleCommitTask,
		handleOpenPrTask,
		handleAgentCommitTask,
		handleAgentOpenPrTask,
		runAutoReviewGitAction,
		runReviewMergeAction,
		reviewMergeTaskLoadingById,
		resetGitActionState,
	} = useGitActions({
		currentProjectId,
		board,
		selectedCard,
		runtimeProjectConfig,
		sendTaskSessionInput,
		sendTaskChatMessage,
		startHomeAgentTerminalSession,
		fetchTaskWorkspaceInfo,
		isGitHistoryOpen,
		refreshWorkspaceState,
	});
	// Stable wrapper so the memoized board cards keep a stable `onReviewMergeNow`
	// identity; drops the action's boolean result the cards don't consume.
	const handleReviewMergeNow = useCallback(
		(taskId: string) => {
			void runReviewMergeAction(taskId);
		},
		[runReviewMergeAction],
	);
	const agentCommand = runtimeProjectConfig?.effectiveCommand ?? null;
	const {
		homeTerminalTaskId,
		isHomeTerminalOpen,
		isHomeTerminalStarting,
		homeTerminalPaneHeight,
		isDetailTerminalOpen,
		detailTerminalTaskId,
		isDetailTerminalStarting,
		detailTerminalPaneHeight,
		isHomeTerminalExpanded,
		isDetailTerminalExpanded,
		setHomeTerminalPaneHeight,
		setDetailTerminalPaneHeight,
		handleToggleExpandHomeTerminal,
		handleToggleExpandDetailTerminal,
		handleToggleHomeTerminal,
		handleToggleDetailTerminal,
		handleSendAgentCommandToHomeTerminal,
		handleSendAgentCommandToDetailTerminal,
		prepareTerminalForShortcut,
		resetBottomTerminalLayoutCustomizations,
		collapseHomeTerminal,
		collapseDetailTerminal,
		closeHomeTerminal,
		closeDetailTerminal,
		resetTerminalPanelsState,
	} = useTerminalPanels({
		currentProjectId,
		selectedCard,
		workspaceGit,
		agentCommand,
		upsertSession,
		sendTaskSessionInput,
	});
	const homeTerminalSummary = sessions[homeTerminalTaskId] ?? null;
	// Fall back to the default lane when the persisted tab is not on this board
	// (e.g. after switching to a workspace without that sprint lane).
	const effectiveActiveThreadId = useMemo(
		() => (board.threads.some((thread) => thread.id === activeThreadId) ? activeThreadId : DEFAULT_SPRINT_THREAD_ID),
		[board.threads, activeThreadId],
	);
	// Drop review escalations once their task is no longer awaiting review.
	useEffect(() => {
		const reviewTaskIds = board.columns.find((column) => column.id === "review")?.cards.map((card) => card.id) ?? [];
		reconcileReviewEscalations(reviewTaskIds);
	}, [board.columns]);
	// The "+" opens a persona picker; the actual create happens once a persona (or
	// "Custom") is chosen.
	const handleCreateThread = useCallback(() => {
		if (!currentProjectId) {
			return;
		}
		setIsLanePickerOpen(true);
	}, [currentProjectId]);
	const handlePickLanePersona = useCallback(
		async (personaKey: string | null) => {
			if (!currentProjectId) {
				return;
			}
			setIsLanePickerOpen(false);
			setIsCreatingThread(true);
			try {
				// A persona key lets the server derive name/color/icon (empty strings fall
				// back to the persona). A custom lane keeps the "Sprint N" + color-cycle.
				const sprintCount = board.threads.filter((thread) => thread.role === "sprint").length;
				const color = SPRINT_LANE_COLORS[sprintCount % SPRINT_LANE_COLORS.length] ?? "#4C9AFF";
				const request = personaKey
					? { name: "", color: "", personaKey }
					: { name: `Sprint ${sprintCount + 1}`, color };
				const response = await createBoardThread(currentProjectId, request);
				if (response.thread) {
					setActiveThreadId(response.thread.id);
					setHomeSidebarSection("agent");
					// Custom lanes open in rename mode (the "Sprint N" default stays if the
					// user just confirms); persona lanes already have a meaningful name.
					if (!personaKey) {
						setThreadPendingRename(response.thread.id);
					}
				}
			} catch (error) {
				notifyError(error instanceof Error ? error.message : String(error));
			} finally {
				setIsCreatingThread(false);
			}
		},
		[board.threads, currentProjectId, setActiveThreadId],
	);
	const handleRenameThread = useCallback(
		(threadId: string, name: string) => {
			if (!currentProjectId) {
				return;
			}
			void (async () => {
				try {
					await renameBoardThread(currentProjectId, { threadId, name });
				} catch (error) {
					notifyError(error instanceof Error ? error.message : String(error));
				}
			})();
		},
		[currentProjectId],
	);
	const handleThreadRenameEditConsumed = useCallback(() => {
		setThreadPendingRename(null);
	}, []);
	// The ⋯ → "Delete lane" action just opens the confirm dialog; the mutation runs
	// on confirm.
	const handleRequestDeleteThread = useCallback((threadId: string) => {
		setPendingDeleteThreadId(threadId);
	}, []);
	const handleCancelDeleteThread = useCallback(() => {
		setPendingDeleteThreadId(null);
	}, []);
	const handleConfirmDeleteThread = useCallback(() => {
		if (!currentProjectId || !pendingDeleteThreadId) {
			return;
		}
		const threadId = pendingDeleteThreadId;
		setDeletingThreadId(threadId);
		void (async () => {
			try {
				// Reassign any cards to the default lane so a non-empty lane deletes
				// losslessly; the server also tears down the lane's home agent.
				await deleteBoardThread(currentProjectId, {
					threadId,
					reassignCardsToThreadId: DEFAULT_SPRINT_THREAD_ID,
				});
				// If the deleted lane was active, fall back to the default lane (the
				// effectiveActiveThreadId memo already guards a stale id, but keep the
				// stored value tidy).
				setActiveThreadId((current) => (current === threadId ? DEFAULT_SPRINT_THREAD_ID : current));
				setPendingDeleteThreadId(null);
			} catch (error) {
				notifyError(error instanceof Error ? error.message : String(error));
			} finally {
				setDeletingThreadId((current) => (current === threadId ? null : current));
			}
		})();
	}, [currentProjectId, pendingDeleteThreadId, setActiveThreadId]);
	const pendingDeleteThread = useMemo(
		() =>
			pendingDeleteThreadId ? (board.threads.find((thread) => thread.id === pendingDeleteThreadId) ?? null) : null,
		[board.threads, pendingDeleteThreadId],
	);
	const pendingDeleteCardCount = useMemo(() => {
		if (!pendingDeleteThreadId) {
			return 0;
		}
		return board.columns.reduce(
			(total, column) => total + column.cards.filter((card) => card.threadId === pendingDeleteThreadId).length,
			0,
		);
	}, [board.columns, pendingDeleteThreadId]);
	const homeSidebarAgentPanel = useHomeSidebarAgentPanel({
		currentProjectId,
		hasNoProjects,
		runtimeProjectConfig,
		clineSessionContextVersion,
		threads: board.threads,
		activeThreadId: effectiveActiveThreadId,
		taskSessions: sessions,
		workspaceGit,
	});
	const { runningShortcutLabel, handleSelectShortcutLabel, handleRunShortcut, handleCreateShortcut } =
		useShortcutActions({
			currentProjectId,
			selectedShortcutLabel: runtimeProjectConfig?.selectedShortcutLabel,
			shortcuts,
			refreshRuntimeProjectConfig,
			prepareTerminalForShortcut,
			prepareWaitForTerminalConnectionReady,
			sendTaskSessionInput,
		});

	const persistWorkspaceStateAsync = useCallback(
		async (input: { workspaceId: string; payload: Parameters<typeof saveWorkspaceState>[1] }) =>
			await saveWorkspaceState(input.workspaceId, input.payload),
		[],
	);
	const handleWorkspaceStateConflict = useCallback(() => {
		showAppToast(
			{
				intent: "warning",
				icon: "warning-sign",
				message: "Workspace changed elsewhere. Synced latest state. Retry your last edit if needed.",
				timeout: 5000,
			},
			"workspace-state-conflict",
		);
	}, []);

	useWorkspacePersistence({
		board,
		sessions,
		currentProjectId,
		workspaceRevision,
		hydrationNonce: workspaceHydrationNonce,
		canPersistWorkspaceState,
		isDocumentVisible,
		isWorkspaceStateRefreshing,
		persistWorkspaceState: persistWorkspaceStateAsync,
		refetchWorkspaceState: refreshWorkspaceState,
		onWorkspaceRevisionChange: setWorkspaceRevision,
		onWorkspaceStateConflict: handleWorkspaceStateConflict,
	});

	useEffect(() => {
		if (!streamError) {
			lastStreamErrorRef.current = null;
			return;
		}
		const removedPath = parseRemovedProjectPathFromStreamError(streamError);
		if (removedPath !== null) {
			showAppToast(
				{
					intent: "danger",
					icon: "warning-sign",
					message: removedPath
						? `Project no longer exists and was removed: ${removedPath}`
						: "Project no longer exists and was removed.",
					timeout: 6000,
				},
				`project-removed-${removedPath || "unknown"}`,
			);
			lastStreamErrorRef.current = null;
			return;
		}
		if (isRuntimeDisconnected) {
			lastStreamErrorRef.current = streamError;
			return;
		}
		if (lastStreamErrorRef.current !== streamError) {
			notifyError(streamError, { key: `error:${streamError}` });
		}
		lastStreamErrorRef.current = streamError;
	}, [isRuntimeDisconnected, streamError]);

	useEffect(() => {
		resetTaskEditorState();
		setIsClearTrashDialogOpen(false);
		resetGitActionState();
		resetProjectNavigationState();
		resetTerminalPanelsState();
	}, [
		currentProjectId,
		resetGitActionState,
		resetProjectNavigationState,
		resetTaskEditorState,
		resetTerminalPanelsState,
	]);

	useEffect(() => {
		if (selectedCard) {
			return;
		}
		if (hasNoProjects || !currentProjectId) {
			if (isHomeTerminalOpen) {
				closeHomeTerminal();
			}
			return;
		}
	}, [closeHomeTerminal, currentProjectId, hasNoProjects, isHomeTerminalOpen, selectedCard]);
	const showHomeBottomTerminal = !selectedCard && !hasNoProjects && isHomeTerminalOpen;
	const homeTerminalSubtitle = useMemo(
		() => workspacePath ?? navigationProjectPath ?? null,
		[navigationProjectPath, workspacePath],
	);

	const handleOpenSettings = useCallback((section?: RuntimeSettingsSection) => {
		setSettingsInitialSection(section ?? null);
		setIsSettingsOpen(true);
	}, []);
	const handleToggleJarvis = useCallback(() => {
		setIsJarvisEnabled((current) => !current);
	}, [setIsJarvisEnabled]);
	const handleDisableJarvis = useCallback(() => {
		setIsJarvisEnabled(false);
	}, [setIsJarvisEnabled]);
	const handleOpenJarvisSettings = useCallback(() => {
		handleOpenSettings("voice");
	}, [handleOpenSettings]);
	const handleToggleGitHistory = useCallback(() => {
		if (hasNoProjects) {
			return;
		}
		setIsEditorOpen(false);
		setIsGitHistoryOpen((current) => !current);
	}, [hasNoProjects]);
	const handleCloseGitHistory = useCallback(() => {
		setIsGitHistoryOpen(false);
	}, []);
	const handleToggleEditor = useCallback(() => {
		if (hasNoProjects) {
			return;
		}
		setIsGitHistoryOpen(false);
		setIsEditorOpen((current) => !current);
	}, [hasNoProjects]);
	// Deeply-nested surfaces (changed-files tree, diff panel, chat links) ask for
	// the Editor tab via the editor-tab store; surface it here.
	useEffect(() => {
		return subscribeEditorTab(() => {
			if (hasNoProjects) {
				return;
			}
			setIsGitHistoryOpen(false);
			setIsEditorOpen(true);
		});
	}, [hasNoProjects]);

	const {
		handleProgrammaticCardMoveReady,
		handleCreateDependency,
		handleDeleteDependency,
		handleDragEnd,
		handleStartTask,
		handleStartAllBacklogTasks,
		handleDetailTaskDragEnd,
		handleCardSelect,
		handleMoveToTrash,
		handleMoveReviewCardToTrash,
		handleDeleteTask,
		handleRestoreTaskFromTrash,
		handleResumeTask,
		handleCancelAutomaticTaskAction,
		handleOpenClearTrash,
		handleConfirmClearTrash,
		handleAddReviewComments,
		handleSendReviewComments,
		moveToTrashLoadingById,
		trashTaskCount,
	} = useBoardInteractions({
		board,
		setBoard,
		sessions,
		setSessions,
		selectedCard,
		selectedTaskId,
		currentProjectId,
		setSelectedTaskId,
		setIsClearTrashDialogOpen,
		setIsGitHistoryOpen,
		stopTaskSession,
		disposeTaskChatSession,
		cleanupTaskWorkspace,
		ensureTaskWorkspace,
		startTaskSession,
		fetchTaskWorkspaceInfo,
		sendTaskSessionInput,
		readyForReviewNotificationsEnabled,
		taskGitActionLoadingByTaskId,
		runAutoReviewGitAction,
		runReviewMergeAction,
		reviewMergeEnabled,
		escalatedTaskIds,
	});

	const {
		handleCreateAndStartTask,
		handleCreateAndStartTasks,
		handleCreateStartAndOpenTask,
		handleStartTaskFromBoard,
		handleStartAllBacklogTasksFromBoard,
	} = useTaskStartActions({
		board,
		handleCreateTask,
		handleCreateTasks,
		handleStartTask,
		handleStartAllBacklogTasks,
		setSelectedTaskId,
	});

	// Branch Jarvis's send_agent_message delivery on the selected task agent so it
	// reaches terminal-backed (Claude Code / CLI) agents, not just native Cline chat.
	const sendJarvisAgentMessage = useJarvisSendAgentMessage({
		selectedAgentId: runtimeProjectConfig?.selectedAgentId ?? null,
		sendTaskChatMessage,
		sendTaskSessionInput,
	});

	const jarvisPanel = useJarvisPanel({
		enabled: isJarvisEnabled,
		onDisable: handleDisableJarvis,
		onOpenSettings: handleOpenJarvisSettings,
		runtimeConfig: runtimeProjectConfig,
		workspaceId: currentProjectId,
		board,
		setBoard,
		sessions,
		latestTaskReadyForReview,
		defaultTaskBranchRef,
		onStartTask: handleStartTaskFromBoard,
		onMarkTaskDone: handleMoveReviewCardToTrash,
		onStopTask: stopTaskSession,
		onDeleteTask: handleDeleteTask,
		onLinkTasks: handleCreateDependency,
		onUnlinkTasks: handleDeleteDependency,
		onSendAgentMessage: sendJarvisAgentMessage,
		onReviewMergeTask: runReviewMergeAction,
	});

	useAppHotkeys({
		selectedCard,
		isDetailTerminalOpen,
		isHomeTerminalOpen: showHomeBottomTerminal,
		isHomeGitHistoryOpen: !selectedCard && isGitHistoryOpen,
		canUseCreateTaskShortcut: !hasNoProjects && currentProjectId !== null,
		handleToggleDetailTerminal,
		handleToggleHomeTerminal,
		handleToggleExpandDetailTerminal,
		handleToggleExpandHomeTerminal: handleToggleExpandHomeTerminal,
		handleOpenCreateTask,
		handleOpenSettings,
		handleToggleGitHistory,
		handleCloseGitHistory,
		onStartAllTasks: handleStartAllBacklogTasksFromBoard,
		onToggleJarvis: handleToggleJarvis,
	});

	useEffect(() => {
		if (!pendingTaskStartAfterEditId) {
			return;
		}
		const selection = findCardSelection(board, pendingTaskStartAfterEditId);
		if (!selection || selection.column.id !== "backlog") {
			return;
		}
		handleStartTaskFromBoard(pendingTaskStartAfterEditId);
		setPendingTaskStartAfterEditId(null);
	}, [board, handleStartTaskFromBoard, pendingTaskStartAfterEditId]);

	const detailSession = selectedCard
		? (sessions[selectedCard.card.id] ?? createIdleTaskSession(selectedCard.card.id))
		: null;
	const detailTerminalSummary = detailTerminalTaskId ? (sessions[detailTerminalTaskId] ?? null) : null;
	const detailTerminalSubtitle = useMemo(() => {
		if (!selectedCard) {
			return null;
		}
		return (
			getTaskWorkspaceInfo(selectedCard.card.id, selectedCard.card.baseRef)?.path ??
			getTaskWorkspaceSnapshot(selectedCard.card.id)?.path ??
			null
		);
	}, [selectedCard]);

	const runtimeHint = useMemo(() => {
		return getTaskAgentNavbarHint(runtimeProjectConfig, {
			shouldUseNavigationPath,
		});
	}, [runtimeProjectConfig, shouldUseNavigationPath]);

	const activeWorkspacePath = selectedCard
		? (getTaskWorkspaceInfo(selectedCard.card.id, selectedCard.card.baseRef)?.path ??
			getTaskWorkspaceSnapshot(selectedCard.card.id)?.path ??
			workspacePath ??
			undefined)
		: shouldUseNavigationPath
			? (navigationProjectPath ?? undefined)
			: (workspacePath ?? undefined);

	const activeWorkspaceHint = useMemo(() => {
		if (!selectedCard) {
			return undefined;
		}
		const activeSelectedTaskWorkspaceInfo = getTaskWorkspaceInfo(selectedCard.card.id, selectedCard.card.baseRef);
		if (!activeSelectedTaskWorkspaceInfo) {
			return undefined;
		}
		if (!activeSelectedTaskWorkspaceInfo.exists) {
			return selectedCard.column.id === "trash" ? "Task worktree deleted" : "Task worktree not created yet";
		}
		return undefined;
	}, [selectedCard]);

	const sidebarLayout = useProjectNavigationLayout();
	const handleToggleSidebar = useCallback(() => {
		sidebarLayout.setSidebarCollapsed(!sidebarLayout.isCollapsed);
	}, [sidebarLayout]);

	const navbarWorkspacePath = hasNoProjects ? undefined : activeWorkspacePath;
	const navbarWorkspaceHint = hasNoProjects ? undefined : activeWorkspaceHint;
	const navbarRuntimeHint = hasNoProjects ? undefined : runtimeHint;
	const shouldHideProjectDependentTopBarActions =
		!selectedCard && (isProjectSwitching || isAwaitingWorkspaceSnapshot || isWorkspaceMetadataPending);

	const {
		openTargetOptions,
		selectedOpenTargetId,
		onSelectOpenTarget,
		onOpenWorkspace,
		canOpenWorkspace,
		isOpeningWorkspace,
	} = useOpenWorkspace({
		currentProjectId,
		workspacePath: activeWorkspacePath,
	});
	const defaultTaskClineProviderId =
		runtimeProjectConfig?.clineProviderSettings?.providerId ??
		runtimeProjectConfig?.clineProviderSettings?.oauthProvider ??
		null;
	const handleClineTaskSettingsChangedForTask = useCallback(
		({
			providerId,
			modelId,
			reasoningEffort,
		}: {
			providerId: string;
			modelId: string;
			reasoningEffort: RuntimeClineReasoningEffort | "";
		}) => {
			if (!selectedCard) {
				return;
			}
			const taskId = selectedCard.card.id;
			setBoard((currentBoard) => {
				const result = applyTaskDetailClineSettingsChange(
					currentBoard,
					taskId,
					{
						providerId,
						modelId,
						reasoningEffort,
					},
					{
						providerId: defaultTaskClineProviderId,
						modelId: runtimeProjectConfig?.clineProviderSettings?.modelId ?? null,
					},
				);
				return result.updated ? result.board : currentBoard;
			});
		},
		[defaultTaskClineProviderId, runtimeProjectConfig, selectedCard, setBoard],
	);

	const handleCreateDialogOpenChange = useCallback(
		(open: boolean) => {
			if (!open) {
				handleCancelCreateTask();
			}
		},
		[handleCancelCreateTask],
	);

	const inlineTaskEditor = editingTaskId ? (
		<TaskInlineCreateCard
			prompt={editTaskPrompt}
			onPromptChange={setEditTaskPrompt}
			images={editTaskImages}
			onImagesChange={setEditTaskImages}
			onCreate={handleSaveEditedTask}
			onCreateAndStart={handleSaveAndStartEditedTask}
			onCancel={handleCancelEditTask}
			startInPlanMode={editTaskStartInPlanMode}
			onStartInPlanModeChange={setEditTaskStartInPlanMode}
			startInPlanModeDisabled={isEditTaskStartInPlanModeDisabled}
			autoReviewEnabled={editTaskAutoReviewEnabled}
			onAutoReviewEnabledChange={setEditTaskAutoReviewEnabled}
			autoReviewMode={editTaskAutoReviewMode}
			onAutoReviewModeChange={setEditTaskAutoReviewMode}
			workspaceId={currentProjectId}
			branchRef={editTaskBranchRef}
			branchOptions={createTaskBranchOptions}
			onBranchRefChange={setEditTaskBranchRef}
			agentId={editTaskAgentId}
			onAgentIdChange={setEditTaskAgentId}
			clineSettings={editTaskClineSettings}
			onClineSettingsChange={setEditTaskClineSettings}
			defaultAgentId={runtimeProjectConfig?.selectedAgentId ?? null}
			defaultProviderId={defaultTaskClineProviderId}
			defaultModelId={runtimeProjectConfig?.clineProviderSettings?.modelId ?? null}
			defaultReasoningEffort={runtimeProjectConfig?.clineProviderSettings?.reasoningEffort ?? null}
			mode="edit"
			idPrefix={`inline-edit-task-${editingTaskId}`}
		/>
	) : undefined;

	// Only fall back to the full-screen dead end after the stream hook has spent
	// its backoff budget failing to reconnect. Transient drops keep the board
	// mounted behind a non-blocking banner while auto-reconnect runs.
	if (isRuntimeDisconnected && reconnectAttempts >= STREAM_HARD_FALLBACK_ATTEMPTS) {
		return <RuntimeDisconnectedFallback />;
	}
	if (isKanbanAccessBlocked) {
		return <KanbanAccessBlockedFallback />;
	}

	return (
		<LayoutCustomizationsProvider onResetBottomTerminalLayoutCustomizations={resetBottomTerminalLayoutCustomizations}>
			<VisualizerActivityProvider sessions={sessions} laneStatuses={laneStatuses}>
				{isRuntimeDisconnected ? <RuntimeReconnectingBanner /> : null}
				<div className="flex h-[100svh] min-w-0 overflow-hidden">
					{!selectedCard ? (
						<ProjectNavigationPanel
							projects={displayedProjects}
							isLoadingProjects={isProjectListLoading}
							currentProjectId={navigationCurrentProjectId}
							removingProjectId={removingProjectId}
							activeSection={homeSidebarSection}
							onActiveSectionChange={setHomeSidebarSection}
							canShowAgentSection={!hasNoProjects && Boolean(currentProjectId)}
							agentSectionContent={homeSidebarAgentPanel}
							selectedAgentId={settingsRuntimeProjectConfig?.selectedAgentId ?? null}
							threads={board.threads}
							activeThreadId={effectiveActiveThreadId}
							onActiveThreadIdChange={setActiveThreadId}
							onCreateThread={() => {
								void handleCreateThread();
							}}
							onRenameThread={handleRenameThread}
							onDeleteThread={handleRequestDeleteThread}
							autoEditThreadId={threadPendingRename}
							onAutoEditConsumed={handleThreadRenameEditConsumed}
							isCreatingThread={isCreatingThread}
							laneStatusByThreadId={laneStatuses}
							onSendFeedback={() => setIsFeedbackOpen(true)}
							onSelectProject={(projectId) => {
								void handleSelectProject(projectId);
							}}
							onRemoveProject={handleRemoveProject}
							onAddProject={() => {
								void handleAddProject();
							}}
							sidebarWidth={sidebarLayout.sidebarWidth}
							setExpandedSidebarWidth={sidebarLayout.setExpandedSidebarWidth}
							isCollapsed={sidebarLayout.isCollapsed}
							setSidebarCollapsed={sidebarLayout.setSidebarCollapsed}
						/>
					) : null}
					<div className="flex flex-col flex-1 min-w-0 overflow-hidden">
						<TopBar
							onToggleSidebar={!selectedCard ? handleToggleSidebar : undefined}
							onBack={selectedCard ? handleBack : undefined}
							workspacePath={navbarWorkspacePath}
							isWorkspacePathLoading={shouldShowProjectLoadingState}
							workspaceHint={navbarWorkspaceHint}
							runtimeHint={navbarRuntimeHint}
							selectedTaskId={selectedCard?.card.id ?? null}
							selectedTaskBaseRef={selectedCard?.card.baseRef ?? null}
							showHomeGitSummary={!hasNoProjects && !selectedCard}
							runningGitAction={selectedCard || hasNoProjects ? null : runningGitAction}
							onGitFetch={
								selectedCard
									? undefined
									: () => {
											void runGitAction("fetch");
										}
							}
							onGitPull={
								selectedCard
									? undefined
									: () => {
											void runGitAction("pull");
										}
							}
							onGitPush={
								selectedCard
									? undefined
									: () => {
											void runGitAction("push");
										}
							}
							onToggleTerminal={
								hasNoProjects ? undefined : selectedCard ? handleToggleDetailTerminal : handleToggleHomeTerminal
							}
							isTerminalOpen={selectedCard ? isDetailTerminalOpen : showHomeBottomTerminal}
							isTerminalLoading={selectedCard ? isDetailTerminalStarting : isHomeTerminalStarting}
							onToggleJarvis={handleToggleJarvis}
							isJarvisEnabled={isJarvisEnabled}
							nowPlaying={<NowPlayingStrip onExpand={() => setIsNowPlayingOpen(true)} />}
							onOpenSettings={handleOpenSettings}
							showDebugButton={debugModeEnabled}
							onOpenDebugDialog={debugModeEnabled ? handleOpenDebugDialog : undefined}
							shortcuts={shortcuts}
							selectedShortcutLabel={selectedShortcutLabel}
							onSelectShortcutLabel={handleSelectShortcutLabel}
							runningShortcutLabel={runningShortcutLabel}
							onRunShortcut={handleRunShortcut}
							onCreateFirstShortcut={currentProjectId ? handleCreateShortcut : undefined}
							openTargetOptions={openTargetOptions}
							selectedOpenTargetId={selectedOpenTargetId}
							onSelectOpenTarget={onSelectOpenTarget}
							onOpenWorkspace={onOpenWorkspace}
							canOpenWorkspace={canOpenWorkspace}
							isOpeningWorkspace={isOpeningWorkspace}
							onToggleGitHistory={hasNoProjects ? undefined : handleToggleGitHistory}
							isGitHistoryOpen={isGitHistoryOpen}
							onToggleEditor={hasNoProjects ? undefined : handleToggleEditor}
							isEditorOpen={isEditorOpen}
							hideProjectDependentActions={shouldHideProjectDependentTopBarActions}
						/>
						<div className="relative flex flex-1 min-h-0 min-w-0 overflow-hidden">
							<div
								className="kb-home-layout"
								aria-hidden={selectedCard ? true : undefined}
								style={selectedCard ? { visibility: "hidden" } : undefined}
							>
								{shouldShowProjectLoadingState ? (
									<div className="flex flex-1 min-h-0 items-center justify-center bg-surface-0">
										<Spinner size={30} />
									</div>
								) : hasNoProjects ? (
									<div className="flex flex-1 min-h-0 items-center justify-center bg-surface-0 p-6">
										<div className="flex flex-col items-center justify-center gap-3 text-text-tertiary">
											<FolderOpen size={48} strokeWidth={1} />
											<h3 className="text-sm font-semibold text-text-primary">No projects yet</h3>
											<p className="text-[13px] text-text-secondary">
												Add a git repository to start using VibeMoggingMaxxer5000.
											</p>
											<Button
												variant="primary"
												onClick={() => {
													void handleAddProject();
												}}
											>
												Add Project
											</Button>
										</div>
									</div>
								) : (
									<div className="flex flex-1 flex-col min-h-0 min-w-0">
										<div className="flex flex-1 min-h-0 min-w-0">
											{isEditorOpen ? (
												<CodeServerView onOpenSettings={() => handleOpenSettings("editor")} />
											) : isGitHistoryOpen ? (
												<GitHistoryView
													workspaceId={currentProjectId}
													gitHistory={gitHistory}
													onCheckoutBranch={(branch) => {
														void switchHomeBranch(branch);
													}}
													onDiscardWorkingChanges={() => {
														void discardHomeWorkingChanges();
													}}
													isDiscardWorkingChangesPending={isDiscardingHomeWorkingChanges}
												/>
											) : (
												<KanbanBoard
													data={board}
													taskSessions={sessions}
													laneStatuses={laneStatuses}
													workspacePath={workspacePath}
													onCardSelect={handleCardSelect}
													onCreateTask={handleOpenCreateTask}
													onStartTask={handleStartTaskFromBoard}
													onStartAllTasks={handleStartAllBacklogTasksFromBoard}
													onClearTrash={handleOpenClearTrash}
													editingTaskId={editingTaskId}
													inlineTaskEditor={inlineTaskEditor}
													onEditTask={handleOpenEditTask}
													onSaveTaskTitle={handleSaveTaskTitle}
													onCommitTask={handleCommitTask}
													onOpenPrTask={handleOpenPrTask}
													onReviewMergeNowTask={handleReviewMergeNow}
													onCancelAutomaticTaskAction={handleCancelAutomaticTaskAction}
													commitTaskLoadingById={commitTaskLoadingById}
													openPrTaskLoadingById={openPrTaskLoadingById}
													reviewMergeTaskLoadingById={reviewMergeTaskLoadingById}
													reviewMergeEnabled={reviewMergeEnabled}
													moveToTrashLoadingById={moveToTrashLoadingById}
													onMoveToTrashTask={handleMoveReviewCardToTrash}
													onRestoreFromTrashTask={handleRestoreTaskFromTrash}
													dependencies={board.dependencies}
													onCreateDependency={handleCreateDependency}
													onDeleteDependency={handleDeleteDependency}
													onRequestProgrammaticCardMoveReady={
														selectedCard ? undefined : handleProgrammaticCardMoveReady
													}
													onDragEnd={handleDragEnd}
													defaultClineModelId={
														runtimeProjectConfig?.clineProviderSettings?.modelId ?? null
													}
												/>
											)}
										</div>
										{showHomeBottomTerminal ? (
											<ResizableBottomPane
												minHeight={200}
												initialHeight={homeTerminalPaneHeight}
												onHeightChange={setHomeTerminalPaneHeight}
												onCollapse={collapseHomeTerminal}
												isExpanded={isHomeTerminalExpanded}
											>
												<div
													style={{
														display: "flex",
														flex: "1 1 0",
														minWidth: 0,
														paddingLeft: 12,
														paddingRight: 12,
													}}
												>
													<AgentTerminalPanel
														key={`home-shell-${homeTerminalTaskId}`}
														taskId={homeTerminalTaskId}
														workspaceId={currentProjectId}
														summary={homeTerminalSummary}
														onSummary={upsertSession}
														showSessionToolbar={false}
														autoFocus
														onClose={closeHomeTerminal}
														minimalHeaderTitle="Terminal"
														minimalHeaderSubtitle={homeTerminalSubtitle}
														panelBackgroundColor="var(--color-surface-1)"
														terminalBackgroundColor={terminalThemeColors.surfaceRaised}
														cursorColor={terminalThemeColors.textPrimary}
														onConnectionReady={markTerminalConnectionReady}
														agentCommand={agentCommand}
														onSendAgentCommand={handleSendAgentCommandToHomeTerminal}
														isExpanded={isHomeTerminalExpanded}
														onToggleExpand={handleToggleExpandHomeTerminal}
													/>
												</div>
											</ResizableBottomPane>
										) : null}
									</div>
								)}
							</div>
							{selectedCard && detailSession ? (
								<div className="absolute inset-0 flex min-h-0 min-w-0">
									<CardDetailView
										selection={selectedCard}
										currentProjectId={currentProjectId}
										workspacePath={workspacePath}
										selectedAgentId={runtimeProjectConfig?.selectedAgentId ?? null}
										runtimeConfig={runtimeProjectConfig ?? null}
										sessionSummary={detailSession}
										taskSessions={sessions}
										onSessionSummary={upsertSession}
										onCardSelect={handleCardSelect}
										onTaskDragEnd={handleDetailTaskDragEnd}
										onCreateTask={handleOpenCreateTask}
										onStartTask={handleStartTaskFromBoard}
										onStartAllTasks={handleStartAllBacklogTasksFromBoard}
										onClearTrash={handleOpenClearTrash}
										editingTaskId={editingTaskId}
										inlineTaskEditor={inlineTaskEditor}
										onEditTask={(task) => {
											handleOpenEditTask(task, { preserveDetailSelection: true });
										}}
										onSaveTaskTitle={handleSaveTaskTitle}
										onCommitTask={handleCommitTask}
										onOpenPrTask={handleOpenPrTask}
										onReviewMergeNowTask={handleReviewMergeNow}
										onAgentCommitTask={handleAgentCommitTask}
										onAgentOpenPrTask={handleAgentOpenPrTask}
										commitTaskLoadingById={commitTaskLoadingById}
										openPrTaskLoadingById={openPrTaskLoadingById}
										reviewMergeTaskLoadingById={reviewMergeTaskLoadingById}
										reviewMergeEnabled={reviewMergeEnabled}
										agentCommitTaskLoadingById={agentCommitTaskLoadingById}
										agentOpenPrTaskLoadingById={agentOpenPrTaskLoadingById}
										moveToTrashLoadingById={moveToTrashLoadingById}
										onMoveReviewCardToTrash={handleMoveReviewCardToTrash}
										onRestoreTaskFromTrash={handleRestoreTaskFromTrash}
										onResumeTask={handleResumeTask}
										onCancelAutomaticTaskAction={handleCancelAutomaticTaskAction}
										onAddReviewComments={(taskId: string, text: string) => {
											void handleAddReviewComments(taskId, text);
										}}
										onSendReviewComments={(taskId: string, text: string) => {
											void handleSendReviewComments(taskId, text);
										}}
										onSendClineChatMessage={sendTaskChatMessage}
										onCancelClineChatTurn={cancelTaskChatTurn}
										onLoadClineChatMessages={fetchTaskChatMessages}
										onMoveToTrash={handleMoveToTrash}
										isMoveToTrashLoading={moveToTrashLoadingById[selectedCard.card.id] ?? false}
										gitHistoryPanel={
											isGitHistoryOpen ? (
												<GitHistoryView workspaceId={currentProjectId} gitHistory={gitHistory} />
											) : undefined
										}
										onCloseGitHistory={handleCloseGitHistory}
										bottomTerminalOpen={isDetailTerminalOpen}
										bottomTerminalTaskId={detailTerminalTaskId}
										bottomTerminalSummary={detailTerminalSummary}
										bottomTerminalSubtitle={detailTerminalSubtitle}
										onBottomTerminalClose={closeDetailTerminal}
										onBottomTerminalCollapse={collapseDetailTerminal}
										bottomTerminalPaneHeight={detailTerminalPaneHeight}
										onBottomTerminalPaneHeightChange={setDetailTerminalPaneHeight}
										onBottomTerminalConnectionReady={markTerminalConnectionReady}
										bottomTerminalAgentCommand={agentCommand}
										onBottomTerminalSendAgentCommand={handleSendAgentCommandToDetailTerminal}
										isBottomTerminalExpanded={isDetailTerminalExpanded}
										onBottomTerminalToggleExpand={handleToggleExpandDetailTerminal}
										isDocumentVisible={isDocumentVisible}
										onClineSettingsSaved={refreshRuntimeProjectConfig}
										onTaskClineSettingsChanged={handleClineTaskSettingsChangedForTask}
									/>
								</div>
							) : null}
						</div>
					</div>
					<RuntimeSettingsDialog
						open={isSettingsOpen}
						workspaceId={settingsWorkspaceId}
						initialConfig={settingsRuntimeProjectConfig}
						liveMcpAuthStatuses={latestMcpAuthStatuses}
						initialSection={settingsInitialSection}
						reviewMergeEnabled={reviewMergeEnabled}
						onReviewMergeEnabledChange={setReviewMergeEnabled}
						nyanCatFrequency={nyanCatFrequency}
						onNyanCatFrequencyChange={setNyanCatFrequency}
						dancersConfig={dancersConfig}
						onDancersConfigChange={setDancersConfig}
						onOpenChange={(nextOpen) => {
							setIsSettingsOpen(nextOpen);
							if (!nextOpen) {
								setSettingsInitialSection(null);
							}
						}}
						onSaved={() => {
							refreshRuntimeProjectConfig();
							refreshSettingsRuntimeProjectConfig();
						}}
						onAccountSwitched={refreshKanbanAccess}
					/>
					<FeedbackDialog
						open={isFeedbackOpen}
						onOpenChange={setIsFeedbackOpen}
						workspaceId={settingsWorkspaceId}
						projectId={settingsWorkspaceId}
					/>
					<DebugDialog
						open={isDebugDialogOpen}
						onOpenChange={handleDebugDialogOpenChange}
						isResetAllStatePending={isResetAllStatePending}
						onShowStartupOnboardingDialog={handleShowStartupOnboardingDialog}
						onResetAllState={handleResetAllState}
					/>
					<TaskCreateDialog
						open={isInlineTaskCreateOpen}
						onOpenChange={handleCreateDialogOpenChange}
						prompt={newTaskPrompt}
						onPromptChange={setNewTaskPrompt}
						images={newTaskImages}
						onImagesChange={setNewTaskImages}
						onCreate={handleCreateTask}
						onCreateAndStart={handleCreateAndStartTask}
						onCreateStartAndOpen={handleCreateStartAndOpenTask}
						onCreateMultiple={handleCreateTasks}
						onCreateAndStartMultiple={handleCreateAndStartTasks}
						startInPlanMode={newTaskStartInPlanMode}
						onStartInPlanModeChange={setNewTaskStartInPlanMode}
						startInPlanModeDisabled={isNewTaskStartInPlanModeDisabled}
						autoReviewEnabled={newTaskAutoReviewEnabled}
						onAutoReviewEnabledChange={setNewTaskAutoReviewEnabled}
						autoReviewMode={newTaskAutoReviewMode}
						onAutoReviewModeChange={setNewTaskAutoReviewMode}
						workspaceId={currentProjectId}
						branchRef={newTaskBranchRef}
						branchOptions={createTaskBranchOptions}
						onBranchRefChange={setNewTaskBranchRef}
						agentId={newTaskAgentId}
						onAgentIdChange={setNewTaskAgentId}
						clineSettings={newTaskClineSettings}
						onClineSettingsChange={setNewTaskClineSettings}
						defaultAgentId={runtimeProjectConfig?.selectedAgentId ?? null}
						defaultProviderId={defaultTaskClineProviderId}
						defaultModelId={runtimeProjectConfig?.clineProviderSettings?.modelId ?? null}
						defaultReasoningEffort={runtimeProjectConfig?.clineProviderSettings?.reasoningEffort ?? null}
					/>
					<ClearTrashDialog
						open={isClearTrashDialogOpen}
						taskCount={trashTaskCount}
						onCancel={() => setIsClearTrashDialogOpen(false)}
						onConfirm={handleConfirmClearTrash}
					/>
					<LanePersonaPickerDialog
						open={isLanePickerOpen}
						onOpenChange={setIsLanePickerOpen}
						onPick={(personaKey) => {
							void handlePickLanePersona(personaKey);
						}}
						disabled={isCreatingThread}
					/>
					<DeleteLaneDialog
						thread={pendingDeleteThread}
						cardCount={pendingDeleteCardCount}
						isPending={pendingDeleteThreadId !== null && deletingThreadId === pendingDeleteThreadId}
						onCancel={handleCancelDeleteThread}
						onConfirm={handleConfirmDeleteThread}
					/>
					<StartupOnboardingDialog
						open={isStartupOnboardingDialogOpen}
						onClose={handleCloseStartupOnboardingDialog}
						selectedAgentId={runtimeProjectConfig?.selectedAgentId ?? null}
						agents={runtimeProjectConfig?.agents ?? []}
						clineProviderSettings={runtimeProjectConfig?.clineProviderSettings ?? null}
						workspaceId={currentProjectId}
						runtimeConfig={runtimeProjectConfig ?? null}
						onSelectAgent={handleSelectOnboardingAgent}
						onClineSetupSaved={handleOnboardingClineSetupSaved}
					/>

					<AddProjectDialog
						open={isAddProjectDialogOpen}
						onOpenChange={setIsAddProjectDialogOpen}
						onProjectAdded={handleAddProjectSuccess}
						currentProjectId={currentProjectId}
						initialGitInitPath={pendingNativeGitInitPath}
					/>

					<UpdateNotificationController />

					{jarvisPanel}

					<AlertDialog
						open={gitActionError !== null}
						onOpenChange={(open) => {
							if (!open) {
								clearGitActionError();
							}
						}}
					>
						<AlertDialogHeader>
							<AlertDialogTitle>{gitActionErrorTitle}</AlertDialogTitle>
						</AlertDialogHeader>
						<AlertDialogBody>
							<p>{gitActionError?.message}</p>
							{gitActionError?.output ? (
								<pre className="max-h-[220px] overflow-auto rounded-md bg-surface-0 p-3 font-mono text-xs text-text-secondary whitespace-pre-wrap">
									{gitActionError.output}
								</pre>
							) : null}
						</AlertDialogBody>
						<AlertDialogFooter className="justify-end">
							<AlertDialogAction asChild>
								<Button variant="default" onClick={clearGitActionError}>
									Close
								</Button>
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialog>
				</div>
				<NyanCatOverlay frequency={nyanCatFrequency} />
				<DancersOverlay config={dancersConfig} />
				<NowPlayingOverlay open={isNowPlayingOpen} onClose={() => setIsNowPlayingOpen(false)} />
			</VisualizerActivityProvider>
		</LayoutCustomizationsProvider>
	);
}
