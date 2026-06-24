import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskGitAction } from "@/git-actions/build-task-git-action-prompt";
import { useReviewAutoActions } from "@/hooks/use-review-auto-actions";
import { resetWorkspaceMetadataStore, setTaskWorkspaceSnapshot } from "@/stores/workspace-metadata-store";
import type { BoardColumnId, BoardData, ReviewTaskWorkspaceSnapshot } from "@/types";

function createBoard(autoReviewEnabled: boolean): BoardData {
	return {
		columns: [
			{ id: "backlog", title: "Backlog", cards: [] },
			{ id: "in_progress", title: "In Progress", cards: [] },
			{
				id: "review",
				title: "Review",
				cards: [
					{
						id: "task-1",
						title: "Test task",
						prompt: "Test task",
						startInPlanMode: false,
						autoReviewEnabled,
						autoReviewMode: "commit",
						baseRef: "main",
						createdAt: 1,
						updatedAt: 1,
					},
				],
			},
			{ id: "trash", title: "Done", cards: [] },
		],
		dependencies: [],
		threads: [],
	};
}

const workspaceSnapshots: Record<string, ReviewTaskWorkspaceSnapshot> = {
	"task-1": {
		taskId: "task-1",
		path: "/tmp/task-1",
		branch: "task-1",
		isDetached: false,
		headCommit: "abc123",
		changedFiles: 3,
		additions: 10,
		deletions: 2,
	},
};

function HookHarness({
	board,
	runAutoReviewGitAction,
	requestMoveTaskToTrash,
	reviewMergeEnabled,
	runReviewMergeAction,
	escalatedTaskIds,
	changedFiles = 3,
	taskGitActionLoadingByTaskId = {},
}: {
	board: BoardData;
	runAutoReviewGitAction: (taskId: string, action: TaskGitAction) => Promise<boolean>;
	requestMoveTaskToTrash: (taskId: string, fromColumnId: BoardColumnId) => Promise<void>;
	reviewMergeEnabled?: boolean;
	runReviewMergeAction?: (taskId: string) => Promise<boolean>;
	escalatedTaskIds?: ReadonlySet<string>;
	changedFiles?: number;
	taskGitActionLoadingByTaskId?: Record<string, { commitSource: string | null; prSource: string | null }>;
}): null {
	const baseSnapshot = workspaceSnapshots["task-1"];
	setTaskWorkspaceSnapshot(baseSnapshot ? { ...baseSnapshot, changedFiles } : null);
	useReviewAutoActions({
		board,
		taskGitActionLoadingByTaskId,
		runAutoReviewGitAction,
		requestMoveTaskToTrash,
		reviewMergeEnabled,
		runReviewMergeAction,
		escalatedTaskIds,
	});
	return null;
}

describe("useReviewAutoActions", () => {
	let container: HTMLDivElement;
	let root: Root;
	let previousActEnvironment: boolean | undefined;

	beforeEach(() => {
		vi.useFakeTimers();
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
		resetWorkspaceMetadataStore();
		container.remove();
		if (previousActEnvironment === undefined) {
			delete (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
		} else {
			(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
				previousActEnvironment;
		}
		vi.useRealTimers();
	});

	it("cancels a scheduled auto review action when autoReviewEnabled is turned off", async () => {
		const runAutoReviewGitAction = vi.fn(async () => true);
		const requestMoveTaskToTrash = vi.fn(async () => {});

		await act(async () => {
			root.render(
				<HookHarness
					board={createBoard(true)}
					runAutoReviewGitAction={runAutoReviewGitAction}
					requestMoveTaskToTrash={requestMoveTaskToTrash}
				/>,
			);
		});

		await act(async () => {
			root.render(
				<HookHarness
					board={createBoard(false)}
					runAutoReviewGitAction={runAutoReviewGitAction}
					requestMoveTaskToTrash={requestMoveTaskToTrash}
				/>,
			);
		});

		await act(async () => {
			vi.advanceTimersByTime(1000);
		});

		expect(runAutoReviewGitAction).not.toHaveBeenCalled();
		expect(requestMoveTaskToTrash).not.toHaveBeenCalled();
	});

	it("routes to the review/merge agent when reviewMergeEnabled is set", async () => {
		const runAutoReviewGitAction = vi.fn(async () => true);
		const runReviewMergeAction = vi.fn(async () => true);
		const requestMoveTaskToTrash = vi.fn(async () => {});

		await act(async () => {
			root.render(
				<HookHarness
					board={createBoard(true)}
					runAutoReviewGitAction={runAutoReviewGitAction}
					requestMoveTaskToTrash={requestMoveTaskToTrash}
					reviewMergeEnabled
					runReviewMergeAction={runReviewMergeAction}
				/>,
			);
		});
		await act(async () => {
			vi.advanceTimersByTime(1000);
		});

		expect(runReviewMergeAction).toHaveBeenCalledWith("task-1");
		expect(runAutoReviewGitAction).not.toHaveBeenCalled();
	});

	it("route-all: routes a NON-auto-review card to the review/merge agent when reviewMergeEnabled is true", async () => {
		const runAutoReviewGitAction = vi.fn(async () => true);
		const runReviewMergeAction = vi.fn(async () => true);
		const requestMoveTaskToTrash = vi.fn(async () => {});

		await act(async () => {
			root.render(
				<HookHarness
					board={createBoard(false)}
					runAutoReviewGitAction={runAutoReviewGitAction}
					requestMoveTaskToTrash={requestMoveTaskToTrash}
					reviewMergeEnabled
					runReviewMergeAction={runReviewMergeAction}
				/>,
			);
		});
		await act(async () => {
			vi.advanceTimersByTime(1000);
		});

		expect(runReviewMergeAction).toHaveBeenCalledWith("task-1");
		expect(runAutoReviewGitAction).not.toHaveBeenCalled();
	});

	it("route-all: does NOT route a non-auto-review card when reviewMergeEnabled is false", async () => {
		const runAutoReviewGitAction = vi.fn(async () => true);
		const runReviewMergeAction = vi.fn(async () => true);
		const requestMoveTaskToTrash = vi.fn(async () => {});

		await act(async () => {
			root.render(
				<HookHarness
					board={createBoard(false)}
					runAutoReviewGitAction={runAutoReviewGitAction}
					requestMoveTaskToTrash={requestMoveTaskToTrash}
					runReviewMergeAction={runReviewMergeAction}
				/>,
			);
		});
		await act(async () => {
			vi.advanceTimersByTime(1000);
		});

		expect(runReviewMergeAction).not.toHaveBeenCalled();
		expect(runAutoReviewGitAction).not.toHaveBeenCalled();
	});

	it("route-all: does not route a card with a review/merge dispatch already in flight", async () => {
		const runAutoReviewGitAction = vi.fn(async () => true);
		const runReviewMergeAction = vi.fn(async () => true);
		const requestMoveTaskToTrash = vi.fn(async () => {});

		await act(async () => {
			root.render(
				<HookHarness
					board={createBoard(false)}
					runAutoReviewGitAction={runAutoReviewGitAction}
					requestMoveTaskToTrash={requestMoveTaskToTrash}
					reviewMergeEnabled
					runReviewMergeAction={runReviewMergeAction}
					taskGitActionLoadingByTaskId={{ "task-1": { commitSource: "review_agent", prSource: null } }}
				/>,
			);
		});
		await act(async () => {
			vi.advanceTimersByTime(1000);
		});

		expect(runReviewMergeAction).not.toHaveBeenCalled();
	});

	it("does not fire or auto-move an escalated task", async () => {
		const runAutoReviewGitAction = vi.fn(async () => true);
		const runReviewMergeAction = vi.fn(async () => true);
		const requestMoveTaskToTrash = vi.fn(async () => {});

		await act(async () => {
			root.render(
				<HookHarness
					board={createBoard(true)}
					runAutoReviewGitAction={runAutoReviewGitAction}
					requestMoveTaskToTrash={requestMoveTaskToTrash}
					reviewMergeEnabled
					runReviewMergeAction={runReviewMergeAction}
					escalatedTaskIds={new Set(["task-1"])}
					changedFiles={0}
				/>,
			);
		});
		await act(async () => {
			vi.advanceTimersByTime(1000);
		});

		expect(runReviewMergeAction).not.toHaveBeenCalled();
		expect(runAutoReviewGitAction).not.toHaveBeenCalled();
		expect(requestMoveTaskToTrash).not.toHaveBeenCalled();
	});

	it("still auto-commits then moves a clean task to done with the git-action fallback", async () => {
		const runAutoReviewGitAction = vi.fn(async () => true);
		const requestMoveTaskToTrash = vi.fn(async () => {});

		// Working changes present -> arm + fire the commit git action.
		await act(async () => {
			root.render(
				<HookHarness
					board={createBoard(true)}
					runAutoReviewGitAction={runAutoReviewGitAction}
					requestMoveTaskToTrash={requestMoveTaskToTrash}
					changedFiles={3}
				/>,
			);
		});
		await act(async () => {
			vi.advanceTimersByTime(1000);
		});
		expect(runAutoReviewGitAction).toHaveBeenCalledWith("task-1", "commit");

		// Once the commit lands (no changed files), the armed task moves to done.
		await act(async () => {
			root.render(
				<HookHarness
					board={createBoard(true)}
					runAutoReviewGitAction={runAutoReviewGitAction}
					requestMoveTaskToTrash={requestMoveTaskToTrash}
					changedFiles={0}
				/>,
			);
		});
		await act(async () => {
			vi.advanceTimersByTime(1000);
		});
		expect(requestMoveTaskToTrash).toHaveBeenCalledWith("task-1", "review", expect.anything());
	});
});
