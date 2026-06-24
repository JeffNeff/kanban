import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { WebSocket } from "ws";
import type { ClineTaskMessage } from "../../../src/cline-sdk/cline-session-state";
import type { ClineTaskSessionService } from "../../../src/cline-sdk/cline-task-session-service";
import type {
	RuntimeProjectSummary,
	RuntimeTaskSessionSummary,
	RuntimeWorkspaceStateResponse,
} from "../../../src/core/api-contract";
import { createHomeAgentSessionId } from "../../../src/core/home-agent-session";
import { REVIEW_MERGE_THREAD_ID } from "../../../src/core/task-board-mutations";
import { createRuntimeStateHub, type RuntimeStateHub } from "../../../src/server/runtime-state-hub";
import type { TerminalSessionManager } from "../../../src/terminal/session-manager";

const WORKSPACE_ID = "workspace-1";
const WORKSPACE_PATH = "/tmp/kanban-runtime-state-hub-test-does-not-exist";
const TASK_ID = "task-1";
const REVIEW_MERGE_SESSION_ID = createHomeAgentSessionId(WORKSPACE_ID, REVIEW_MERGE_THREAD_ID, "cline");
const CHAT_FLUSH_WAIT_MS = 400;
// Short debounce windows so coalesced broadcasts settle quickly under test; the
// task-session flush itself still runs on the fixed 150ms batch interval.
const PROJECTS_DEBOUNCE_MS = 30;
const WORKSPACE_STATE_DEBOUNCE_MS = 30;
const BROADCAST_SETTLE_WAIT_MS = 400;

function buildTaskSessionSummary(overrides: Partial<RuntimeTaskSessionSummary> = {}): RuntimeTaskSessionSummary {
	return {
		taskId: TASK_ID,
		state: "running",
		agentId: "cline",
		workspacePath: WORKSPACE_PATH,
		pid: 1234,
		startedAt: 1,
		updatedAt: 2,
		lastOutputAt: 2,
		reviewReason: null,
		exitCode: null,
		lastHookAt: null,
		latestHookActivity: null,
		...overrides,
	};
}

// A terminal session manager stand-in that lets a test drive summary emissions
// through the hub's onSummary subscription.
function createControllableTerminalManager(): {
	manager: TerminalSessionManager;
	emit: (summary: RuntimeTaskSessionSummary) => void;
} {
	let listener: ((summary: RuntimeTaskSessionSummary) => void) | null = null;
	const manager = {
		onSummary(next: (summary: RuntimeTaskSessionSummary) => void) {
			listener = next;
			return () => {
				listener = null;
			};
		},
		listSummaries() {
			return [];
		},
	} as unknown as TerminalSessionManager;
	return {
		manager,
		emit: (summary) => listener?.(summary),
	};
}

// A native Cline session service stand-in that lets a test drive assistant
// message emissions through the hub's onMessage subscription.
function createControllableClineService(): {
	service: ClineTaskSessionService;
	emitMessage: (taskId: string, message: ClineTaskMessage) => void;
} {
	let messageListener: ((taskId: string, message: ClineTaskMessage) => void) | null = null;
	const service = {
		onSummary() {
			return () => {};
		},
		onMessage(next: (taskId: string, message: ClineTaskMessage) => void) {
			messageListener = next;
			return () => {
				messageListener = null;
			};
		},
		listSummaries() {
			return [];
		},
	} as unknown as ClineTaskSessionService;
	return {
		service,
		emitMessage: (taskId, message) => messageListener?.(taskId, message),
	};
}

interface ConnectedClient {
	ws: WebSocket;
	frames: Array<Record<string, unknown>>;
	framesOfType: (type: string) => Array<Record<string, unknown>>;
}

function buildWorkspaceState(): RuntimeWorkspaceStateResponse {
	return {
		repoPath: WORKSPACE_PATH,
		statePath: `${WORKSPACE_PATH}/.kanban`,
		git: { currentBranch: null, defaultBranch: null, branches: [] },
		board: { columns: [], dependencies: [], threads: [] },
		sessions: {},
		revision: 1,
	};
}

function createChatMessage(id: string, content: string): ClineTaskMessage {
	return {
		id,
		role: "assistant",
		content,
		createdAt: Date.now(),
	};
}

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!predicate()) {
		if (Date.now() > deadline) {
			throw new Error("Timed out waiting for condition.");
		}
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

async function wait(durationMs: number): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, durationMs));
}

describe("createRuntimeStateHub", () => {
	let server: Server;
	let hub: RuntimeStateHub;
	let port: number;
	let connectedClients: ConnectedClient[];
	let buildProjectsPayload: Mock<
		(preferred: string | null) => Promise<{ currentProjectId: string | null; projects: RuntimeProjectSummary[] }>
	>;
	let buildWorkspaceStateSnapshot: Mock<
		(workspaceId: string, workspacePath: string) => Promise<RuntimeWorkspaceStateResponse>
	>;

	beforeEach(async () => {
		connectedClients = [];
		server = createServer();
		buildProjectsPayload = vi.fn(async () => ({
			currentProjectId: WORKSPACE_ID,
			projects: [] as [],
		}));
		buildWorkspaceStateSnapshot = vi.fn(async () => buildWorkspaceState());
		hub = createRuntimeStateHub({
			projectsBroadcastDebounceMs: PROJECTS_DEBOUNCE_MS,
			workspaceStateBroadcastDebounceMs: WORKSPACE_STATE_DEBOUNCE_MS,
			workspaceRegistry: {
				resolveWorkspaceForStream: async () => ({
					workspaceId: WORKSPACE_ID,
					workspacePath: WORKSPACE_PATH,
					removedRequestedWorkspacePath: null,
					didPruneProjects: false,
				}),
				buildProjectsPayload,
				buildWorkspaceStateSnapshot,
			},
		});
		server.on("upgrade", (request, socket, head) => {
			hub.handleUpgrade(request, socket, head, { requestedWorkspaceId: WORKSPACE_ID });
		});
		await new Promise<void>((resolve) => {
			server.listen(0, "127.0.0.1", resolve);
		});
		port = (server.address() as AddressInfo).port;
	});

	afterEach(async () => {
		for (const client of connectedClients) {
			client.ws.terminate();
		}
		await hub.close();
		await new Promise<void>((resolve) => {
			server.close(() => {
				resolve();
			});
		});
	});

	// Clients only join the workspace broadcast set after the initial snapshot
	// frame is sent, so connection helpers wait for it before returning.
	async function connectClient(): Promise<ConnectedClient> {
		const ws = new WebSocket(`ws://127.0.0.1:${port}/api/runtime/stream`);
		const frames: Array<Record<string, unknown>> = [];
		ws.on("message", (data) => {
			frames.push(JSON.parse(String(data)) as Record<string, unknown>);
		});
		const client: ConnectedClient = {
			ws,
			frames,
			framesOfType: (type: string) => frames.filter((frame) => frame.type === type),
		};
		connectedClients.push(client);
		await waitFor(() => client.framesOfType("snapshot").length > 0);
		return client;
	}

	it("coalesces streamed chat updates per message id and keeps distinct messages", async () => {
		const client = await connectClient();

		hub.broadcastTaskChatMessage(WORKSPACE_ID, TASK_ID, createChatMessage("m1", "Hel"));
		hub.broadcastTaskChatMessage(WORKSPACE_ID, TASK_ID, createChatMessage("m1", "Hello"));
		hub.broadcastTaskChatMessage(WORKSPACE_ID, TASK_ID, createChatMessage("m2", "Reading the file"));
		hub.broadcastTaskChatMessage(WORKSPACE_ID, TASK_ID, createChatMessage("m1", "Hello world"));

		await waitFor(() => client.framesOfType("task_chat_message").length >= 2);
		await wait(CHAT_FLUSH_WAIT_MS);

		const chatFrames = client.framesOfType("task_chat_message");
		expect(chatFrames).toHaveLength(2);
		const messageById = new Map(
			chatFrames.map((frame) => {
				const message = frame.message as ClineTaskMessage;
				return [message.id, message.content] as const;
			}),
		);
		expect(messageById.get("m1")).toBe("Hello world");
		expect(messageById.get("m2")).toBe("Reading the file");
	});

	it("delivers coalesced chat frames to every connected client", async () => {
		const firstClient = await connectClient();
		const secondClient = await connectClient();

		hub.broadcastTaskChatMessage(WORKSPACE_ID, TASK_ID, createChatMessage("m1", "Streaming"));
		hub.broadcastTaskChatMessage(WORKSPACE_ID, TASK_ID, createChatMessage("m1", "Streaming tokens"));

		for (const client of [firstClient, secondClient]) {
			await waitFor(() => client.framesOfType("task_chat_message").length >= 1);
		}
		await wait(CHAT_FLUSH_WAIT_MS);

		for (const client of [firstClient, secondClient]) {
			const chatFrames = client.framesOfType("task_chat_message");
			expect(chatFrames).toHaveLength(1);
			expect((chatFrames[0]?.message as ClineTaskMessage).content).toBe("Streaming tokens");
		}
	});

	it("drops pending chat frames for a task when its chat is cleared", async () => {
		const client = await connectClient();

		hub.broadcastTaskChatMessage(WORKSPACE_ID, TASK_ID, createChatMessage("m1", "Will be cleared"));
		hub.broadcastTaskChatMessage(WORKSPACE_ID, "task-2", createChatMessage("m9", "Other task survives"));
		hub.broadcastTaskChatCleared(WORKSPACE_ID, TASK_ID);

		await waitFor(() => client.framesOfType("task_chat_cleared").length >= 1);
		await waitFor(() => client.framesOfType("task_chat_message").length >= 1);
		await wait(CHAT_FLUSH_WAIT_MS);

		const chatFrames = client.framesOfType("task_chat_message");
		expect(chatFrames).toHaveLength(1);
		expect(chatFrames[0]?.taskId).toBe("task-2");
		expect(client.framesOfType("task_chat_cleared")).toHaveLength(1);
	});

	it("broadcasts a review_merged event from the review/merge agent's settled message", async () => {
		const client = await connectClient();
		const { service, emitMessage } = createControllableClineService();
		hub.trackClineTaskSessionService(WORKSPACE_ID, WORKSPACE_PATH, service);

		emitMessage(
			REVIEW_MERGE_SESSION_ID,
			createChatMessage(
				"rm-1",
				'Merged.\n```kanban:review-merged\n{"taskId":"task-9","mergedCommit":"deadbeef"}\n```',
			),
		);

		await waitFor(() => client.framesOfType("review_merged").length >= 1);
		const frame = client.framesOfType("review_merged")[0];
		expect(frame?.taskId).toBe("task-9");
		expect(frame?.mergedCommit).toBe("deadbeef");
		expect(frame?.threadId).toBe(REVIEW_MERGE_THREAD_ID);
	});

	it("broadcasts a review_escalation event and dedupes repeats of the same message", async () => {
		const client = await connectClient();
		const { service, emitMessage } = createControllableClineService();
		hub.trackClineTaskSessionService(WORKSPACE_ID, WORKSPACE_PATH, service);

		const escalationMessage = createChatMessage(
			"rm-esc",
			`Blocking.\n\`\`\`kanban:review-escalation\n${JSON.stringify({
				taskId: "task-7",
				severity: "blocker",
				summary: "Breaks the build.",
				points: [{ file: "src/x.ts", detail: "syntax error" }],
				suggestedAction: "rework",
			})}\n\`\`\``,
		);
		emitMessage(REVIEW_MERGE_SESSION_ID, escalationMessage);
		// Re-emitting the same message id (streaming completion) must not duplicate.
		emitMessage(REVIEW_MERGE_SESSION_ID, escalationMessage);

		await waitFor(() => client.framesOfType("review_escalation").length >= 1);
		await wait(BROADCAST_SETTLE_WAIT_MS);

		const frames = client.framesOfType("review_escalation");
		expect(frames).toHaveLength(1);
		const escalation = frames[0]?.escalation as Record<string, unknown>;
		expect(escalation.taskId).toBe("task-7");
		expect(escalation.severity).toBe("blocker");
		expect(escalation.threadId).toBe(REVIEW_MERGE_THREAD_ID);
	});

	it("ignores review signals from non-review-merge sessions", async () => {
		const client = await connectClient();
		const { service, emitMessage } = createControllableClineService();
		hub.trackClineTaskSessionService(WORKSPACE_ID, WORKSPACE_PATH, service);

		emitMessage(
			createHomeAgentSessionId(WORKSPACE_ID, "sprint-default", "cline"),
			createChatMessage("sp-1", '```kanban:review-merged\n{"taskId":"task-1","mergedCommit":"abc"}\n```'),
		);
		await wait(BROADCAST_SETTLE_WAIT_MS);
		expect(client.framesOfType("review_merged")).toHaveLength(0);
	});

	it("rebuilds the projects payload only when a task's state changes", async () => {
		await connectClient();
		const { manager, emit } = createControllableTerminalManager();
		hub.trackTerminalManager(WORKSPACE_ID, manager);
		buildProjectsPayload.mockClear();

		// A task appearing in a new state can move project task counts, so it
		// triggers a projects rebuild.
		emit(buildTaskSessionSummary({ state: "running", updatedAt: 10 }));
		await waitFor(() => buildProjectsPayload.mock.calls.length >= 1);

		// Streaming activity keeps the same state and must not rebuild the payload.
		buildProjectsPayload.mockClear();
		emit(buildTaskSessionSummary({ state: "running", updatedAt: 20, lastOutputAt: 20 }));
		emit(buildTaskSessionSummary({ state: "running", updatedAt: 30, lastOutputAt: 30 }));
		await wait(BROADCAST_SETTLE_WAIT_MS);
		expect(buildProjectsPayload).not.toHaveBeenCalled();

		// A real state transition rebuilds again.
		emit(buildTaskSessionSummary({ state: "awaiting_review", updatedAt: 40, reviewReason: "hook" }));
		await waitFor(() => buildProjectsPayload.mock.calls.length >= 1);
	});

	it("skips re-sending an unchanged projects payload", async () => {
		const client = await connectClient();

		await hub.broadcastRuntimeProjectsUpdated(WORKSPACE_ID);
		await waitFor(() => client.framesOfType("projects_updated").length >= 1);
		await hub.broadcastRuntimeProjectsUpdated(WORKSPACE_ID);
		await wait(BROADCAST_SETTLE_WAIT_MS);

		expect(client.framesOfType("projects_updated")).toHaveLength(1);
	});

	it("broadcasts a precomputed workspace state without re-reading from disk", async () => {
		const client = await connectClient();
		buildWorkspaceStateSnapshot.mockClear();
		const precomputed: RuntimeWorkspaceStateResponse = {
			...buildWorkspaceState(),
			revision: 99,
		};

		await hub.broadcastRuntimeWorkspaceStateUpdated(WORKSPACE_ID, WORKSPACE_PATH, { workspaceState: precomputed });
		await waitFor(() => client.framesOfType("workspace_state_updated").length >= 1);

		expect(buildWorkspaceStateSnapshot).not.toHaveBeenCalled();
		const frame = client.framesOfType("workspace_state_updated")[0];
		expect((frame?.workspaceState as RuntimeWorkspaceStateResponse).revision).toBe(99);
	});

	it("coalesces a burst of workspace state broadcasts into a single disk rebuild", async () => {
		await connectClient();
		buildWorkspaceStateSnapshot.mockClear();

		void hub.broadcastRuntimeWorkspaceStateUpdated(WORKSPACE_ID, WORKSPACE_PATH);
		void hub.broadcastRuntimeWorkspaceStateUpdated(WORKSPACE_ID, WORKSPACE_PATH);
		void hub.broadcastRuntimeWorkspaceStateUpdated(WORKSPACE_ID, WORKSPACE_PATH);
		await wait(BROADCAST_SETTLE_WAIT_MS);

		expect(buildWorkspaceStateSnapshot).toHaveBeenCalledTimes(1);
	});
});
