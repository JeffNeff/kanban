// Top-level orchestration for the Jarvis voice widget. This is the single thing
// App.tsx renders for Jarvis (it returns the dock element or null). It assembles
// the tool-execution context from the live board + App's board-action handlers,
// owns the realtime session, keeps the model's board context fresh, bridges
// runtime events into proactive speech, and feeds the transcript — keeping every
// child component presentational.

import type { ReactElement } from "react";
import { useCallback, useEffect, useMemo, useRef } from "react";

import { JarvisDock } from "@/components/jarvis/jarvis-dock";
import type { ClineChatActionResult } from "@/hooks/use-cline-chat-runtime-actions";
import { useJarvisBoardActions } from "@/hooks/use-jarvis-board-actions";
import { useJarvisProactiveNarration } from "@/hooks/use-jarvis-proactive-narration";
import { useJarvisSession } from "@/hooks/use-jarvis-session";
import { useJarvisTranscript } from "@/hooks/use-jarvis-transcript";
import { buildBoardContextItem } from "@/jarvis/context/build-board-context";
import { useJarvisBoardSync } from "@/jarvis/context/use-jarvis-board-sync";
import { useJarvisHomeAgentChannel } from "@/jarvis/home-agent/use-jarvis-home-agent-channel";
import { buildJarvisSystemInstruction } from "@/jarvis/jarvis-system-instruction";
import { createJarvisToolReads } from "@/jarvis/tools/jarvis-runtime-tool-reads";
import type { JarvisToolContext } from "@/jarvis/tools/jarvis-tool-context";
import { toRealtimeFunctionDeclarations } from "@/jarvis/tools/jarvis-tool-registry";
import type {
	RuntimeConfigResponse,
	RuntimeStateStreamTaskReadyForReviewMessage,
	RuntimeTaskSessionSummary,
} from "@/runtime/types";
import { LocalStorageKey } from "@/storage/local-storage-store";
import {
	clearReviewEscalation,
	useLatestReviewEscalation,
	useReviewEscalationByTaskId,
} from "@/stores/review-escalation-store";
import type { BoardData } from "@/types";
import { useBooleanLocalStorageValue } from "@/utils/react-use";

export interface UseJarvisPanelInput {
	/** The persisted UI on/off toggle (top-bar mic / hotkey). */
	enabled: boolean;
	/** Turn the UI toggle off (the dock's "end" control). */
	onDisable: () => void;
	/** Open the Voice / Jarvis settings tab. */
	onOpenSettings: () => void;
	runtimeConfig: RuntimeConfigResponse | null;
	workspaceId: string | null;
	board: BoardData;
	setBoard: (updater: (current: BoardData) => BoardData) => void;
	sessions: Record<string, RuntimeTaskSessionSummary>;
	latestTaskReadyForReview: RuntimeStateStreamTaskReadyForReviewMessage | null;
	defaultTaskBranchRef: string | null;
	onStartTask: (taskId: string) => void;
	onMarkTaskDone: (taskId: string) => void;
	onStopTask: (taskId: string) => Promise<void>;
	onDeleteTask: (taskId: string) => void;
	onLinkTasks: (blockerTaskId: string, blockedTaskId: string) => void;
	onUnlinkTasks: (dependencyId: string) => void;
	onSendAgentMessage: (taskId: string, message: string) => Promise<ClineChatActionResult>;
	/** Route a review task to the global review/merge agent (powers `review_merge_task`). */
	onReviewMergeTask: (taskId: string) => Promise<boolean>;
}

export function useJarvisPanel(input: UseJarvisPanelInput): ReactElement | null {
	const {
		enabled,
		onDisable,
		onOpenSettings,
		runtimeConfig,
		workspaceId,
		board,
		setBoard,
		sessions,
		latestTaskReadyForReview,
		defaultTaskBranchRef,
		onStartTask,
		onMarkTaskDone,
		onStopTask,
		onDeleteTask,
		onLinkTasks,
		onUnlinkTasks,
		onSendAgentMessage,
		onReviewMergeTask,
	} = input;

	const featureEnabled = runtimeConfig?.jarvisEnabled ?? false;
	const credentialConfigured = runtimeConfig?.jarvisCredentialConfigured ?? false;
	const proactiveEnabled = runtimeConfig?.jarvisProactiveEnabled ?? false;
	const allowDestructiveActions = runtimeConfig?.jarvisAllowDestructiveActions ?? true;
	const configured = featureEnabled && credentialConfigured;
	const active = enabled && configured;

	const [transcriptCollapsed, setTranscriptCollapsed] = useBooleanLocalStorageValue(
		LocalStorageKey.JarvisTranscriptCollapsed,
		false,
	);
	const transcript = useJarvisTranscript();

	// Two-way bridge to the Kanban sidebar (home) agent: ask() powers the
	// `ask_kanban_agent` tool, latestPeerMessage feeds proactive narration.
	const homeAgentChannel = useJarvisHomeAgentChannel({
		workspaceId,
		selectedAgentId: runtimeConfig?.selectedAgentId ?? null,
		active,
		threads: board.threads,
	});

	const boardActions = useJarvisBoardActions({
		board,
		setBoard,
		defaultTaskBranchRef,
		onStartTask,
		onMarkTaskDone,
		onStopTask,
		onDeleteTask,
		onLinkTasks,
		onUnlinkTasks,
		onSendAgentMessage,
		onAskThreadAgent: homeAgentChannel.ask,
		onReviewMergeTask,
		onClearReviewEscalation: clearReviewEscalation,
	});

	const reviewEscalations = useReviewEscalationByTaskId();
	const latestReviewEscalation = useLatestReviewEscalation();

	// Memoize the snapshot so the per-frame session renders never invalidate the
	// debounced board-sync timer (which keys on snapshot identity).
	const snapshot = useMemo(
		() => ({ board, sessions, escalations: reviewEscalations }),
		[board, sessions, reviewEscalations],
	);
	const snapshotRef = useRef(snapshot);
	snapshotRef.current = snapshot;

	const reads = useMemo(
		() => createJarvisToolReads({ workspaceId, getBoardSnapshot: () => snapshotRef.current }),
		[workspaceId],
	);
	const toolContext = useMemo<JarvisToolContext>(
		() => ({ workspaceId, allowDestructiveActions, reads, actions: boardActions }),
		[workspaceId, allowDestructiveActions, reads, boardActions],
	);
	const toolContextRef = useRef(toolContext);
	toolContextRef.current = toolContext;

	const tools = useMemo(() => toRealtimeFunctionDeclarations(), []);
	const systemInstruction = useMemo(
		() => buildJarvisSystemInstruction({ allowDestructiveActions }),
		[allowDestructiveActions],
	);
	const getInitialContext = useCallback(() => buildBoardContextItem(snapshotRef.current), []);

	const session = useJarvisSession({
		active,
		workspaceId,
		tools,
		systemInstruction,
		getInitialContext,
		toolContextRef,
		onToolAction: transcript.pushAction,
		onTranscriptDelta: transcript.pushTranscriptDelta,
	});

	const sessionActive = session.connectionState === "connected" && !session.paused;

	useJarvisBoardSync({ transport: session.transport, snapshot, active: sessionActive });

	const { proactivePending } = useJarvisProactiveNarration({
		transport: session.transport,
		active: sessionActive,
		enabled: proactiveEnabled,
		muted: session.proactiveMuted,
		isUserSpeaking: session.phase === "user-speaking",
		board,
		sessions,
		escalations: reviewEscalations,
		latestTaskReadyForReview,
		latestReviewEscalation,
		workspaceId,
		peerMessage: homeAgentChannel.latestPeerMessage,
	});

	// Reset the transcript whenever Jarvis is fully turned off, so the next session
	// starts clean instead of resuming the prior conversation's rows.
	const transcriptClear = transcript.clear;
	useEffect(() => {
		if (!enabled) {
			transcriptClear();
		}
	}, [enabled, transcriptClear]);

	const toggleTranscriptCollapsed = useCallback(() => {
		setTranscriptCollapsed((current) => !current);
	}, [setTranscriptCollapsed]);

	if (!enabled) {
		return null;
	}

	return (
		<JarvisDock
			phase={session.phase}
			subscribeLevels={session.subscribeLevels}
			proactivePending={proactivePending}
			micMuted={session.micMuted}
			paused={session.paused}
			proactiveMuted={session.proactiveMuted}
			errorMessage={session.errorMessage}
			micDenied={session.micDenied}
			hasAudioOutput={session.hasAudioOutput}
			configured={configured}
			transcriptEntries={transcript.entries}
			transcriptCollapsed={transcriptCollapsed}
			onToggleTranscriptCollapsed={toggleTranscriptCollapsed}
			onToggleMicMute={session.toggleMicMute}
			onTogglePause={session.togglePause}
			onToggleProactiveMute={session.toggleProactiveMute}
			onEnd={onDisable}
			onRetry={session.retry}
			onOpenSettings={onOpenSettings}
		/>
	);
}
