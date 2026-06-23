import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";

import type { RuntimeConfigState } from "../../../src/config/runtime-config";
import { getKanbanRuntimePort, setKanbanRuntimePort } from "../../../src/core/runtime-endpoint";
import type { JarvisCredentialService } from "../../../src/jarvis/jarvis-credential-service";
import {
	createJarvisLiveProxyBridge,
	JARVIS_LIVE_WS_PATH,
	type JarvisLiveProxyBridge,
	type JarvisLiveWorkspaceScope,
} from "../../../src/jarvis/jarvis-live-proxy";
import type { JarvisRealtimeService } from "../../../src/jarvis/jarvis-realtime-service";

const WORKSPACE_ID = "ws-1";

function buildRuntimeConfig(overrides: Partial<RuntimeConfigState> = {}): RuntimeConfigState {
	return {
		jarvisEnabled: true,
		jarvisRealtimeProvider: "gemini-live",
		jarvisRealtimeModel: "gemini-live-2.5-flash",
		jarvisVoice: "Puck",
		jarvisProactiveEnabled: false,
		jarvisAllowDestructiveActions: false,
		...overrides,
	} as RuntimeConfigState;
}

function stubCredentialService(): JarvisCredentialService {
	return {
		getProjectId: async () => "test-project",
	} as unknown as JarvisCredentialService;
}

function stubRealtimeService(mintGate?: Promise<void>): JarvisRealtimeService {
	return {
		mintRealtimeToken: async () => {
			// When a gate is supplied the test holds the mint pending so it can deliver
			// browser frames during the async window before the upstream socket exists.
			if (mintGate) {
				await mintGate;
			}
			return {
				ok: true,
				provider: "gemini-live",
				model: "gemini-live-2.5-flash",
				voice: "Puck",
				token: "vertex-access-token",
				expiresAt: null,
			};
		},
		resetRateLimit: () => undefined,
	} as unknown as JarvisRealtimeService;
}

interface TestHarness {
	server: Server;
	bridge: JarvisLiveProxyBridge;
	upstream: WebSocketServer;
	port: number;
	capturedAuthHeaders: string[];
	upstreamReceived: string[];
	upstreamBinaryReceived: Buffer[];
	upstreamSocket: () => WebSocket | null;
}

async function startHarness(config: RuntimeConfigState, mintGate?: Promise<void>): Promise<TestHarness> {
	const upstream = new WebSocketServer({ port: 0 });
	let upstreamSocket: WebSocket | null = null;
	const upstreamReceived: string[] = [];
	const upstreamBinaryReceived: Buffer[] = [];
	upstream.on("connection", (socket) => {
		upstreamSocket = socket;
		socket.on("message", (data, isBinary) => {
			if (isBinary) {
				upstreamBinaryReceived.push(data as Buffer);
			} else {
				upstreamReceived.push(data.toString());
			}
		});
	});
	await new Promise<void>((resolve) => upstream.once("listening", resolve));
	const upstreamPort = (upstream.address() as AddressInfo).port;

	const capturedAuthHeaders: string[] = [];
	const server = createServer();
	const bridge = createJarvisLiveProxyBridge({
		server,
		isJarvisLiveWebSocketPath: (pathname) => pathname === JARVIS_LIVE_WS_PATH,
		resolveWorkspaceScope: async (workspaceId): Promise<JarvisLiveWorkspaceScope | null> =>
			workspaceId === WORKSPACE_ID ? { workspaceId, workspacePath: "/tmp/ws-1" } : null,
		loadRuntimeConfig: async () => config,
		realtimeService: stubRealtimeService(mintGate),
		credentialService: stubCredentialService(),
		createUpstreamSocket: (_url, headers) => {
			capturedAuthHeaders.push(headers.Authorization ?? "");
			return new WebSocket(`ws://127.0.0.1:${upstreamPort}`);
		},
	});

	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as AddressInfo).port;
	setKanbanRuntimePort(port);

	return {
		server,
		bridge,
		upstream,
		port,
		capturedAuthHeaders,
		upstreamReceived,
		upstreamBinaryReceived,
		upstreamSocket: () => upstreamSocket,
	};
}

async function stopHarness(harness: TestHarness): Promise<void> {
	await harness.bridge.close();
	for (const client of harness.upstream.clients) {
		client.terminate();
	}
	// Force-close any lingering upgraded sockets so the HTTP servers can close
	// promptly instead of waiting on a half-open connection.
	harness.server.closeAllConnections();
	await new Promise<void>((resolve) => harness.upstream.close(() => resolve()));
	await new Promise<void>((resolve) => harness.server.close(() => resolve()));
}

function clientUrl(port: number, workspaceId: string | null): string {
	const url = new URL(`ws://127.0.0.1:${port}${JARVIS_LIVE_WS_PATH}`);
	if (workspaceId) {
		url.searchParams.set("workspaceId", workspaceId);
	}
	return url.toString();
}

describe("jarvis-live-proxy", () => {
	const originalPort = getKanbanRuntimePort();
	let harness: TestHarness | null = null;

	beforeEach(() => {
		harness = null;
	});

	afterEach(async () => {
		if (harness) {
			await stopHarness(harness);
			harness = null;
		}
		setKanbanRuntimePort(originalPort);
	});

	it("relays frames both ways and rewrites setup.model with the server-side token", async () => {
		harness = await startHarness(buildRuntimeConfig());
		const client = new WebSocket(clientUrl(harness.port, WORKSPACE_ID));
		await new Promise<void>((resolve, reject) => {
			client.once("open", resolve);
			client.once("error", reject);
		});

		const clientReceived: string[] = [];
		client.on("message", (data) => clientReceived.push(data.toString()));

		client.send(JSON.stringify({ setup: { model: "gemini-live-2.5-flash", generationConfig: {} } }));

		// Wait for the upstream to receive the (rewritten) setup frame.
		const activeHarness = harness;
		await waitFor(() => activeHarness.upstreamReceived.length > 0);
		const forwarded = JSON.parse(activeHarness.upstreamReceived[0] ?? "{}") as {
			setup?: { model?: string };
		};
		expect(forwarded.setup?.model).toBe(
			"projects/test-project/locations/us-central1/publishers/google/models/gemini-live-2.5-flash",
		);
		expect(activeHarness.capturedAuthHeaders).toEqual(["Bearer vertex-access-token"]);

		// Upstream → client relay.
		activeHarness.upstreamSocket()?.send(JSON.stringify({ serverContent: { turnComplete: true } }));
		await waitFor(() => clientReceived.length > 0);
		expect(JSON.parse(clientReceived[0] ?? "{}")).toEqual({ serverContent: { turnComplete: true } });

		client.close();
	});

	it("forwards client frames delivered before the async token mint resolves", async () => {
		// The browser transport sends its Live `setup` frame the instant the socket
		// opens — which is while the proxy is still awaiting the project id and token
		// mint, before the upstream socket exists. The bridge must have its browser
		// "message" listener attached synchronously (before those awaits) so these
		// early frames are queued, not dropped, and flushed once upstream opens.
		let releaseMint: () => void = () => undefined;
		const mintGate = new Promise<void>((resolve) => {
			releaseMint = resolve;
		});
		harness = await startHarness(buildRuntimeConfig(), mintGate);
		const activeHarness = harness;

		const client = new WebSocket(clientUrl(activeHarness.port, WORKSPACE_ID));
		await new Promise<void>((resolve, reject) => {
			client.once("open", resolve);
			client.once("error", reject);
		});

		// Deliver the setup frame and an audio frame while the mint is still gated.
		client.send(JSON.stringify({ setup: { model: "gemini-live-2.5-flash", generationConfig: {} } }));
		const audioBytes = Buffer.from([0x01, 0x02, 0x03, 0x04]);
		client.send(audioBytes, { binary: true });

		// The upstream socket has not been created yet, so nothing can be forwarded.
		expect(activeHarness.upstreamReceived.length).toBe(0);
		expect(activeHarness.upstreamBinaryReceived.length).toBe(0);

		// Let the mint resolve: the proxy opens upstream and flushes the queue.
		releaseMint();

		await waitFor(() => activeHarness.upstreamReceived.length > 0 && activeHarness.upstreamBinaryReceived.length > 0);
		const forwarded = JSON.parse(activeHarness.upstreamReceived[0] ?? "{}") as { setup?: { model?: string } };
		expect(forwarded.setup?.model).toBe(
			"projects/test-project/locations/us-central1/publishers/google/models/gemini-live-2.5-flash",
		);
		expect(activeHarness.upstreamBinaryReceived[0]?.equals(audioBytes)).toBe(true);

		client.close();
	});

	it("rejects the upgrade when Jarvis is disabled", async () => {
		harness = await startHarness(buildRuntimeConfig({ jarvisEnabled: false }));
		const status = await expectUpgradeRejected(clientUrl(harness.port, WORKSPACE_ID));
		expect(status).toBe(403);
	});

	it("rejects the upgrade for a non-gemini provider", async () => {
		harness = await startHarness(buildRuntimeConfig({ jarvisRealtimeProvider: "openai-realtime" }));
		const status = await expectUpgradeRejected(clientUrl(harness.port, WORKSPACE_ID));
		expect(status).toBe(409);
	});

	it("rejects the upgrade when workspaceId is missing", async () => {
		harness = await startHarness(buildRuntimeConfig());
		const status = await expectUpgradeRejected(clientUrl(harness.port, null));
		expect(status).toBe(400);
	});

	it("relays a clearer reason to the client when Vertex closes with a permission error", async () => {
		harness = await startHarness(buildRuntimeConfig());
		const activeHarness = harness;
		const client = new WebSocket(clientUrl(activeHarness.port, WORKSPACE_ID));
		await new Promise<void>((resolve, reject) => {
			client.once("open", resolve);
			client.once("error", reject);
		});

		let closeCode = 0;
		let closeReason = "";
		client.on("close", (code, reason) => {
			closeCode = code;
			closeReason = reason.toString();
		});

		// Sending the setup frame drives the mint + upstream connect, so an upstream
		// socket exists to close.
		client.send(JSON.stringify({ setup: { model: "gemini-live-2.5-flash", generationConfig: {} } }));
		await waitFor(() => activeHarness.upstreamSocket() !== null);

		// Vertex denies the session (close 1008, policy violation). The proxy should
		// forward the code and a reason carrying the close detail plus a hint, not a
		// generic "upstream closed".
		activeHarness.upstreamSocket()?.close(1008, "permission denied");

		await waitFor(() => closeCode !== 0);
		expect(closeCode).toBe(1008);
		expect(closeReason).toContain("permission denied");
		expect(closeReason).toContain("project/region");
	});
});

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
	const start = Date.now();
	while (!predicate()) {
		if (Date.now() - start > timeoutMs) {
			throw new Error("waitFor timed out");
		}
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

async function expectUpgradeRejected(url: string): Promise<number> {
	return await new Promise<number>((resolve, reject) => {
		const client = new WebSocket(url);
		client.once("unexpected-response", (_request, response) => {
			resolve(response.statusCode ?? 0);
			client.terminate();
		});
		client.once("open", () => {
			client.close();
			reject(new Error("Expected the upgrade to be rejected, but it succeeded."));
		});
		client.once("error", (error) => {
			// `ws` surfaces some rejections as errors without a response object.
			reject(error);
		});
	});
}
