import { createHomeAgentSessionId } from "@runtime-home-agent-session";
import { REVIEW_MERGE_THREAD_ID } from "@runtime-task-state";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type UseGitActionsResult, useGitActions } from "@/hooks/use-git-actions";
import type { RuntimeConfigResponse, RuntimeTaskWorkspaceInfoResponse } from "@/runtime/types";
import { clearTaskWorkspaceInfo, clearTaskWorkspaceSnapshot } from "@/stores/workspace-metadata-store";
import type { BoardData } from "@/types";

const showAppToastMock = vi.hoisted(() => vi.fn());
const useGitHistoryDataMock = vi.hoisted(() => vi.fn());

vi.mock("@/components/app-toaster", () => ({
	showAppToast: showAppToastMock,
}));

vi.mock("@/components/git-history/use-git-history-data", () => ({
	useGitHistoryData: useGitHistoryDataMock,
}));

interface HookSnapshot {
	handleAgentCommitTask: UseGitActionsResult["handleAgentCommitTask"];
	runReviewMergeAction: UseGitActionsResult["runReviewMergeAction"];
}

function createGitHistoryResult(): UseGitActionsResult["gitHistory"] {
	return {
		viewMode: "commit",
		refs: [],
		activeRef: null,
		refsErrorMessage: null,
		isRefsLoading: false,
		workingCopyFileCount: 0,
		hasWorkingCopy: false,
		commits: [],
		totalCommitCount: 0,
		selectedCommitHash: null,
		selectedCommit: null,
		isLogLoading: false,
		isLoadingMoreCommits: false,
		logErrorMessage: null,
		diffSource: null,
		isDiffLoading: false,
		diffErrorMessage: null,
		selectedDiffPath: null,
		selectWorkingCopy: () => {},
		selectRef: () => {},
		selectCommit: () => {},
		selectDiffPath: () => {},
		loadMoreCommits: () => {},
		refresh: () => {},
	};
}

function createBoard(): BoardData {
	return {
		columns: [
			{
				id: "review",
				title: "Review",
				cards: [
					{
						id: "task-1",
						title: "Ship it",
						prompt: "Ship it",
						startInPlanMode: false,
						autoReviewEnabled: false,
						autoReviewMode: "commit",
						baseRef: "main",
						createdAt: 1,
						updatedAt: 1,
					},
				],
			},
		],
		dependencies: [],
		threads: [],
	};
}

function createRuntimeConfig(selectedAgentId: RuntimeConfigResponse["selectedAgentId"]): RuntimeConfigResponse {
	return {
		selectedAgentId,
		selectedShortcutLabel: null,
		agentAutonomousModeEnabled: true,
		effectiveCommand: null,
		globalConfigPath: "/tmp/global-config.json",
		projectConfigPath: "/tmp/project-config.json",
		readyForReviewNotificationsEnabled: true,
		detectedCommands: [],
		agents: [
			{
				id: selectedAgentId,
				label: selectedAgentId,
				binary: selectedAgentId,
				command: selectedAgentId,
				defaultArgs: [],
				installed: true,
				configured: true,
			},
		],
		shortcuts: [],
		clineProviderSettings: {
			providerId: "anthropic",
			modelId: "claude-sonnet-4",
			baseUrl: null,
			apiKeyConfigured: true,
			oauthProvider: null,
			oauthAccessTokenConfigured: false,
			oauthRefreshTokenConfigured: false,
			oauthAccountId: null,
			oauthExpiresAt: null,
		},
		commitPromptTemplate: "commit",
		openPrPromptTemplate: "pr",
		reviewMergePromptTemplate: "review-merge",
		commitPromptTemplateDefault: "commit",
		openPrPromptTemplateDefault: "pr",
		reviewMergePromptTemplateDefault: "review-merge",
		jarvisEnabled: false,
		jarvisRealtimeProvider: "gemini-live",
		jarvisRealtimeModel: "",
		jarvisVertexRegion: "",
		jarvisVoice: "",
		jarvisProactiveEnabled: false,
		jarvisAllowDestructiveActions: false,
		jarvisCredentialConfigured: false,
	};
}

function createWorkspaceInfo(): RuntimeTaskWorkspaceInfoResponse {
	return {
		taskId: "task-1",
		path: "/tmp/task-1",
		exists: true,
		baseRef: "main",
		branch: "task-1",
		isDetached: false,
		headCommit: "abc1234",
	};
}

function HookHarness({
	onSnapshot,
	sendTaskSessionInput,
	sendTaskChatMessage,
	startHomeAgentTerminalSession = async () => ({ ok: true }),
	selectedAgentId = "cline",
}: {
	onSnapshot: (snapshot: HookSnapshot) => void;
	sendTaskSessionInput: Parameters<typeof useGitActions>[0]["sendTaskSessionInput"];
	sendTaskChatMessage: Parameters<typeof useGitActions>[0]["sendTaskChatMessage"];
	startHomeAgentTerminalSession?: Parameters<typeof useGitActions>[0]["startHomeAgentTerminalSession"];
	selectedAgentId?: RuntimeConfigResponse["selectedAgentId"];
}): null {
	const gitActions = useGitActions({
		currentProjectId: "project-1",
		board: createBoard(),
		selectedCard: null,
		runtimeProjectConfig: createRuntimeConfig(selectedAgentId),
		sendTaskSessionInput,
		sendTaskChatMessage,
		startHomeAgentTerminalSession,
		fetchTaskWorkspaceInfo: async () => createWorkspaceInfo(),
		isGitHistoryOpen: false,
		refreshWorkspaceState: async () => {},
	});

	useEffect(() => {
		onSnapshot({
			handleAgentCommitTask: gitActions.handleAgentCommitTask,
			runReviewMergeAction: gitActions.runReviewMergeAction,
		});
	}, [gitActions.handleAgentCommitTask, gitActions.runReviewMergeAction, onSnapshot]);

	return null;
}

describe("useGitActions", () => {
	let container: HTMLDivElement;
	let root: Root;
	let previousActEnvironment: boolean | undefined;

	beforeEach(() => {
		showAppToastMock.mockReset();
		useGitHistoryDataMock.mockReset();
		useGitHistoryDataMock.mockReturnValue(createGitHistoryResult());
		clearTaskWorkspaceInfo("task-1");
		clearTaskWorkspaceSnapshot("task-1");
		previousActEnvironment = (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean })
			.IS_REACT_ACT_ENVIRONMENT;
		(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
	});

	afterEach(() => {
		act(() => {
			root.unmount();
		});
		container.remove();
		clearTaskWorkspaceInfo("task-1");
		clearTaskWorkspaceSnapshot("task-1");
		if (previousActEnvironment === undefined) {
			delete (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
		} else {
			(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
				previousActEnvironment;
		}
	});

	it("sends commit prompts through the native cline chat API", async () => {
		const sendTaskSessionInput = vi.fn(async () => ({ ok: true }));
		const sendTaskChatMessage = vi.fn(async () => ({ ok: true }));
		let latestSnapshot: HookSnapshot | null = null;

		await act(async () => {
			root.render(
				<HookHarness
					sendTaskSessionInput={sendTaskSessionInput}
					sendTaskChatMessage={sendTaskChatMessage}
					onSnapshot={(snapshot) => {
						latestSnapshot = snapshot;
					}}
				/>,
			);
			await Promise.resolve();
		});

		if (latestSnapshot === null) {
			throw new Error("Expected a hook snapshot.");
		}

		await act(async () => {
			latestSnapshot?.handleAgentCommitTask("task-1");
			await Promise.resolve();
			await Promise.resolve();
			await Promise.resolve();
		});

		expect(sendTaskChatMessage).toHaveBeenCalledWith("task-1", expect.any(String), { mode: "act" });
		expect(sendTaskSessionInput).not.toHaveBeenCalled();
		expect(showAppToastMock).not.toHaveBeenCalled();
	});

	async function renderHarness(props: {
		sendTaskSessionInput: Parameters<typeof useGitActions>[0]["sendTaskSessionInput"];
		sendTaskChatMessage: Parameters<typeof useGitActions>[0]["sendTaskChatMessage"];
		startHomeAgentTerminalSession?: Parameters<typeof useGitActions>[0]["startHomeAgentTerminalSession"];
		selectedAgentId?: RuntimeConfigResponse["selectedAgentId"];
	}): Promise<HookSnapshot> {
		let latestSnapshot: HookSnapshot | null = null;
		await act(async () => {
			root.render(
				<HookHarness
					sendTaskSessionInput={props.sendTaskSessionInput}
					sendTaskChatMessage={props.sendTaskChatMessage}
					startHomeAgentTerminalSession={props.startHomeAgentTerminalSession}
					selectedAgentId={props.selectedAgentId}
					onSnapshot={(snapshot) => {
						latestSnapshot = snapshot;
					}}
				/>,
			);
			await Promise.resolve();
		});
		if (latestSnapshot === null) {
			throw new Error("Expected a hook snapshot.");
		}
		return latestSnapshot;
	}

	it("routes the review/merge agent through the native cline chat session", async () => {
		const sendTaskSessionInput = vi.fn(async () => ({ ok: true }));
		const sendTaskChatMessage = vi.fn(async () => ({ ok: true }));
		const startHomeAgentTerminalSession = vi.fn(async () => ({ ok: true }));
		const snapshot = await renderHarness({
			sendTaskSessionInput,
			sendTaskChatMessage,
			startHomeAgentTerminalSession,
			selectedAgentId: "cline",
		});

		let result: boolean | undefined;
		await act(async () => {
			result = await snapshot.runReviewMergeAction("task-1");
		});

		const expectedSessionId = createHomeAgentSessionId("project-1", REVIEW_MERGE_THREAD_ID, "cline");
		expect(result).toBe(true);
		expect(sendTaskChatMessage).toHaveBeenCalledWith(expectedSessionId, expect.any(String), { mode: "act" });
		expect(sendTaskSessionInput).not.toHaveBeenCalled();
		expect(startHomeAgentTerminalSession).not.toHaveBeenCalled();
		expect(showAppToastMock).not.toHaveBeenCalled();
	});

	it("delivers the review brief to a running non-cline home agent over the terminal", async () => {
		const sendTaskSessionInput = vi.fn(async () => ({ ok: true }));
		const sendTaskChatMessage = vi.fn(async () => ({ ok: true }));
		const startHomeAgentTerminalSession = vi.fn(async () => ({ ok: true }));
		const snapshot = await renderHarness({
			sendTaskSessionInput,
			sendTaskChatMessage,
			startHomeAgentTerminalSession,
			selectedAgentId: "claude",
		});

		let result: boolean | undefined;
		await act(async () => {
			result = await snapshot.runReviewMergeAction("task-1");
		});

		const expectedSessionId = createHomeAgentSessionId("project-1", REVIEW_MERGE_THREAD_ID, "claude");
		expect(result).toBe(true);
		// A live PTY is reused as-is: no boot, no native chat.
		expect(startHomeAgentTerminalSession).not.toHaveBeenCalled();
		expect(sendTaskChatMessage).not.toHaveBeenCalled();
		expect(sendTaskSessionInput).toHaveBeenCalledTimes(2);
		expect(sendTaskSessionInput).toHaveBeenNthCalledWith(1, expectedSessionId, expect.any(String), {
			appendNewline: false,
			mode: "paste",
		});
		expect(sendTaskSessionInput).toHaveBeenNthCalledWith(2, expectedSessionId, "\r", { appendNewline: false });
		expect(showAppToastMock).not.toHaveBeenCalled();
	});

	it("lazily boots a non-cline home agent session when it is not running, then delivers", async () => {
		let inputCallCount = 0;
		const sendTaskSessionInput = vi.fn(async () => {
			inputCallCount += 1;
			if (inputCallCount === 1) {
				return { ok: false, message: "Task session is not running." };
			}
			return { ok: true };
		});
		const sendTaskChatMessage = vi.fn(async () => ({ ok: true }));
		const startHomeAgentTerminalSession = vi.fn(async () => ({ ok: true }));
		const snapshot = await renderHarness({
			sendTaskSessionInput,
			sendTaskChatMessage,
			startHomeAgentTerminalSession,
			selectedAgentId: "claude",
		});

		let result: boolean | undefined;
		await act(async () => {
			result = await snapshot.runReviewMergeAction("task-1");
		});

		const expectedSessionId = createHomeAgentSessionId("project-1", REVIEW_MERGE_THREAD_ID, "claude");
		expect(result).toBe(true);
		// First paste reports not-running -> boot the session -> retry paste -> enter.
		expect(startHomeAgentTerminalSession).toHaveBeenCalledTimes(1);
		expect(startHomeAgentTerminalSession).toHaveBeenCalledWith(expectedSessionId, expect.any(String));
		expect(sendTaskSessionInput).toHaveBeenCalledTimes(3);
		expect(sendTaskChatMessage).not.toHaveBeenCalled();
		expect(showAppToastMock).not.toHaveBeenCalled();
	});

	it("surfaces an error and aborts when a non-cline home agent session cannot boot", async () => {
		const sendTaskSessionInput = vi.fn(async () => ({ ok: false, message: "Task session is not running." }));
		const sendTaskChatMessage = vi.fn(async () => ({ ok: true }));
		const startHomeAgentTerminalSession = vi.fn(async () => ({ ok: false, message: "boot failed" }));
		const snapshot = await renderHarness({
			sendTaskSessionInput,
			sendTaskChatMessage,
			startHomeAgentTerminalSession,
			selectedAgentId: "claude",
		});

		let result: boolean | undefined;
		await act(async () => {
			result = await snapshot.runReviewMergeAction("task-1");
		});

		expect(result).toBe(false);
		expect(startHomeAgentTerminalSession).toHaveBeenCalledTimes(1);
		// Only the initial probing paste ran; no enter is submitted after a failed boot.
		expect(sendTaskSessionInput).toHaveBeenCalledTimes(1);
		expect(sendTaskChatMessage).not.toHaveBeenCalled();
		expect(showAppToastMock).toHaveBeenCalled();
	});
});
