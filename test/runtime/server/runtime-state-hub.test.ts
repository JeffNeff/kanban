import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";

import type { ClineTaskMessage } from "../../../src/cline-sdk/cline-session-state";
import type { RuntimeWorkspaceStateResponse } from "../../../src/core/api-contract";
import { createRuntimeStateHub, type RuntimeStateHub } from "../../../src/server/runtime-state-hub";

const WORKSPACE_ID = "workspace-1";
const WORKSPACE_PATH = "/tmp/kanban-runtime-state-hub-test-does-not-exist";
const TASK_ID = "task-1";
const CHAT_FLUSH_WAIT_MS = 400;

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
		board: { columns: [], dependencies: [] },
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

	beforeEach(async () => {
		connectedClients = [];
		server = createServer();
		hub = createRuntimeStateHub({
			workspaceRegistry: {
				resolveWorkspaceForStream: async () => ({
					workspaceId: WORKSPACE_ID,
					workspacePath: WORKSPACE_PATH,
					removedRequestedWorkspacePath: null,
					didPruneProjects: false,
				}),
				buildProjectsPayload: async () => ({
					currentProjectId: WORKSPACE_ID,
					projects: [],
				}),
				buildWorkspaceStateSnapshot: async () => buildWorkspaceState(),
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
});
