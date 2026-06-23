import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RuntimeWorkspaceChangesResponse } from "@/runtime/types";
import { useRuntimeWorkspaceChanges } from "@/runtime/use-runtime-workspace-changes";

const getChangesQueryMock = vi.hoisted(() => vi.fn());

vi.mock("@/runtime/trpc-client", () => ({
	getRuntimeTrpcClient: () => ({
		workspace: {
			getChanges: {
				query: getChangesQueryMock,
			},
		},
	}),
}));

function createDeferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((nextResolve, nextReject) => {
		resolve = nextResolve;
		reject = nextReject;
	});
	return { promise, resolve, reject };
}

function createWorkspaceChangesResponse(path: string): RuntimeWorkspaceChangesResponse {
	return {
		repoRoot: "/tmp/project",
		generatedAt: Date.now(),
		files: [
			{
				path,
				status: "modified",
				additions: 3,
				deletions: 1,
				oldText: "old line\n",
				newText: "new line\n",
			},
		],
	};
}

interface HookSnapshot {
	paths: string[];
	changes: RuntimeWorkspaceChangesResponse | null;
	isLoading: boolean;
	isRuntimeAvailable: boolean;
}

function HookHarness({
	taskId,
	stateVersion = 0,
	viewKey = null,
	clearOnViewTransition = true,
	textPath = null,
	onSnapshot,
}: {
	taskId: string;
	stateVersion?: number;
	viewKey?: string | null;
	clearOnViewTransition?: boolean;
	textPath?: string | null;
	onSnapshot: (snapshot: HookSnapshot) => void;
}): null {
	const workspaceChanges = useRuntimeWorkspaceChanges(
		taskId,
		"project-1",
		"main",
		"working_copy",
		stateVersion,
		null,
		viewKey,
		clearOnViewTransition,
		textPath,
	);

	useEffect(() => {
		onSnapshot({
			paths: workspaceChanges.changes?.files.map((file) => file.path) ?? [],
			changes: workspaceChanges.changes,
			isLoading: workspaceChanges.isLoading,
			isRuntimeAvailable: workspaceChanges.isRuntimeAvailable,
		});
	}, [onSnapshot, workspaceChanges.changes, workspaceChanges.isLoading, workspaceChanges.isRuntimeAvailable]);

	return null;
}

describe("useRuntimeWorkspaceChanges", () => {
	let container: HTMLDivElement;
	let root: Root;
	let previousActEnvironment: boolean | undefined;

	beforeEach(() => {
		getChangesQueryMock.mockReset();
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
		if (previousActEnvironment === undefined) {
			delete (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
		} else {
			(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
				previousActEnvironment;
		}
	});

	it("clears the previous task diff immediately when switching tasks", async () => {
		const taskBDiffDeferred = createDeferred<RuntimeWorkspaceChangesResponse>();
		getChangesQueryMock.mockResolvedValueOnce(createWorkspaceChangesResponse("task-a.ts"));
		getChangesQueryMock.mockImplementationOnce(() => taskBDiffDeferred.promise);

		const snapshots: HookSnapshot[] = [];

		await act(async () => {
			root.render(
				<HookHarness
					taskId="task-a"
					onSnapshot={(snapshot) => {
						snapshots.push(snapshot);
					}}
				/>,
			);
			await Promise.resolve();
		});

		expect(snapshots.at(-1)).toMatchObject({
			paths: ["task-a.ts"],
			isLoading: false,
			isRuntimeAvailable: true,
		});

		await act(async () => {
			root.render(
				<HookHarness
					taskId="task-b"
					onSnapshot={(snapshot) => {
						snapshots.push(snapshot);
					}}
				/>,
			);
		});

		expect(snapshots.at(-1)).toMatchObject({
			paths: [],
			isLoading: true,
			isRuntimeAvailable: true,
		});

		await act(async () => {
			taskBDiffDeferred.resolve(createWorkspaceChangesResponse("task-b.ts"));
			await taskBDiffDeferred.promise;
		});

		expect(snapshots.at(-1)).toMatchObject({
			paths: ["task-b.ts"],
			isLoading: false,
			isRuntimeAvailable: true,
		});
	});

	it("clears the previous diff immediately when the last-turn view key changes", async () => {
		const nextTurnDiffDeferred = createDeferred<RuntimeWorkspaceChangesResponse>();
		getChangesQueryMock.mockResolvedValueOnce(createWorkspaceChangesResponse("turn-1.ts"));
		getChangesQueryMock.mockImplementationOnce(() => nextTurnDiffDeferred.promise);

		const snapshots: HookSnapshot[] = [];

		await act(async () => {
			root.render(
				<HookHarness
					taskId="task-a"
					viewKey="awaiting_review:checkpoint-2:checkpoint-1"
					onSnapshot={(snapshot) => {
						snapshots.push(snapshot);
					}}
				/>,
			);
			await Promise.resolve();
		});

		expect(snapshots.at(-1)).toMatchObject({
			paths: ["turn-1.ts"],
			isLoading: false,
			isRuntimeAvailable: true,
		});

		await act(async () => {
			root.render(
				<HookHarness
					taskId="task-a"
					viewKey="running:checkpoint-2:checkpoint-1"
					onSnapshot={(snapshot) => {
						snapshots.push(snapshot);
					}}
				/>,
			);
		});

		expect(snapshots.at(-1)).toMatchObject({
			paths: [],
			isLoading: true,
			isRuntimeAvailable: true,
		});

		await act(async () => {
			nextTurnDiffDeferred.resolve(createWorkspaceChangesResponse("turn-2.ts"));
			await nextTurnDiffDeferred.promise;
		});

		expect(snapshots.at(-1)).toMatchObject({
			paths: ["turn-2.ts"],
			isLoading: false,
			isRuntimeAvailable: true,
		});
	});

	it("keeps the previous diff visible during a view-key transition when requested", async () => {
		const nextTurnDiffDeferred = createDeferred<RuntimeWorkspaceChangesResponse>();
		getChangesQueryMock.mockResolvedValueOnce(createWorkspaceChangesResponse("turn-1.ts"));
		getChangesQueryMock.mockImplementationOnce(() => nextTurnDiffDeferred.promise);

		const snapshots: HookSnapshot[] = [];

		await act(async () => {
			root.render(
				<HookHarness
					taskId="task-a"
					viewKey="running:checkpoint-1:none"
					clearOnViewTransition={false}
					onSnapshot={(snapshot) => {
						snapshots.push(snapshot);
					}}
				/>,
			);
			await Promise.resolve();
		});

		expect(snapshots.at(-1)).toMatchObject({
			paths: ["turn-1.ts"],
			isLoading: false,
			isRuntimeAvailable: true,
		});

		await act(async () => {
			root.render(
				<HookHarness
					taskId="task-a"
					viewKey="awaiting_review:checkpoint-2:checkpoint-1"
					clearOnViewTransition={false}
					onSnapshot={(snapshot) => {
						snapshots.push(snapshot);
					}}
				/>,
			);
		});

		expect(snapshots.at(-1)).toMatchObject({
			paths: ["turn-1.ts"],
			isLoading: true,
			isRuntimeAvailable: true,
		});

		await act(async () => {
			nextTurnDiffDeferred.resolve(createWorkspaceChangesResponse("turn-2.ts"));
			await nextTurnDiffDeferred.promise;
		});

		expect(snapshots.at(-1)).toMatchObject({
			paths: ["turn-2.ts"],
			isLoading: false,
			isRuntimeAvailable: true,
		});
	});

	it("echoes the state key and keeps the previous diff object on unchanged responses", async () => {
		const firstResponse = {
			...createWorkspaceChangesResponse("task-a.ts"),
			stateKey: "key-1",
		};
		getChangesQueryMock.mockResolvedValueOnce(firstResponse);
		getChangesQueryMock.mockResolvedValueOnce({
			repoRoot: "/tmp/project",
			generatedAt: Date.now(),
			files: [],
			stateKey: "key-1",
			unchanged: true,
		});

		const snapshots: HookSnapshot[] = [];

		await act(async () => {
			root.render(
				<HookHarness
					taskId="task-a"
					textPath="task-a.ts"
					onSnapshot={(snapshot) => {
						snapshots.push(snapshot);
					}}
				/>,
			);
			await Promise.resolve();
		});

		expect(getChangesQueryMock.mock.calls[0]?.[0]).toMatchObject({
			lazyText: true,
			textPath: "task-a.ts",
		});
		expect(getChangesQueryMock.mock.calls[0]?.[0]?.knownStateKey).toBeUndefined();
		const settledChanges = snapshots.at(-1)?.changes;
		expect(settledChanges?.files.map((file) => file.path)).toEqual(["task-a.ts"]);

		await act(async () => {
			root.render(
				<HookHarness
					taskId="task-a"
					stateVersion={1}
					textPath="task-a.ts"
					onSnapshot={(snapshot) => {
						snapshots.push(snapshot);
					}}
				/>,
			);
			await Promise.resolve();
		});

		expect(getChangesQueryMock.mock.calls[1]?.[0]).toMatchObject({ knownStateKey: "key-1" });
		// The unchanged stub must not replace the data: identity is preserved so
		// consumers skip re-rendering.
		expect(snapshots.at(-1)?.changes).toBe(settledChanges);
		expect(snapshots.at(-1)).toMatchObject({
			paths: ["task-a.ts"],
			isLoading: false,
		});
	});

	it("withholds the state key when the selected file's text has not been loaded yet", async () => {
		const metadataOnlyResponse: RuntimeWorkspaceChangesResponse = {
			repoRoot: "/tmp/project",
			generatedAt: Date.now(),
			files: [
				{
					path: "task-a.ts",
					status: "modified",
					additions: 3,
					deletions: 1,
					oldText: null,
					newText: null,
					textOmitted: true,
					omitReason: "not-loaded",
				},
			],
			stateKey: "key-1",
		};
		getChangesQueryMock.mockResolvedValue(metadataOnlyResponse);

		const snapshots: HookSnapshot[] = [];

		await act(async () => {
			root.render(
				<HookHarness
					taskId="task-a"
					textPath="task-a.ts"
					onSnapshot={(snapshot) => {
						snapshots.push(snapshot);
					}}
				/>,
			);
			await Promise.resolve();
		});

		await act(async () => {
			root.render(
				<HookHarness
					taskId="task-a"
					stateVersion={1}
					textPath="task-a.ts"
					onSnapshot={(snapshot) => {
						snapshots.push(snapshot);
					}}
				/>,
			);
			await Promise.resolve();
		});

		// The selected file still needs its text, so the poll must not be
		// answered with an unchanged stub.
		expect(getChangesQueryMock.mock.calls[1]?.[0]?.knownStateKey).toBeUndefined();
	});
});
