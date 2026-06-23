import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WebSocketServer } from "ws";

import { startWebSocketHeartbeat } from "../../../src/server/ws-heartbeat";

const HEARTBEAT_INTERVAL_MS = 1_000;

class FakeWebSocketClient extends EventEmitter {
	ping = vi.fn();
	terminate = vi.fn();
}

class FakeWebSocketServer extends EventEmitter {
	clients = new Set<FakeWebSocketClient>();

	connect(client: FakeWebSocketClient): void {
		this.clients.add(client);
		this.emit("connection", client);
	}
}

function asWebSocketServer(server: FakeWebSocketServer): WebSocketServer {
	return server as unknown as WebSocketServer;
}

describe("startWebSocketHeartbeat", () => {
	let server: FakeWebSocketServer;
	let stopHeartbeat: () => void;

	beforeEach(() => {
		vi.useFakeTimers();
		server = new FakeWebSocketServer();
		stopHeartbeat = startWebSocketHeartbeat([asWebSocketServer(server)], HEARTBEAT_INTERVAL_MS);
	});

	afterEach(() => {
		stopHeartbeat();
		vi.useRealTimers();
	});

	it("keeps pinging clients that answer with pongs", () => {
		const client = new FakeWebSocketClient();
		server.connect(client);

		vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
		expect(client.ping).toHaveBeenCalledTimes(1);
		expect(client.terminate).not.toHaveBeenCalled();

		client.emit("pong");
		vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
		expect(client.ping).toHaveBeenCalledTimes(2);
		expect(client.terminate).not.toHaveBeenCalled();
	});

	it("terminates clients that never answer a ping", () => {
		const client = new FakeWebSocketClient();
		server.connect(client);

		vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
		expect(client.terminate).not.toHaveBeenCalled();

		vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
		expect(client.terminate).toHaveBeenCalledTimes(1);
	});

	it("monitors clients across multiple servers", () => {
		stopHeartbeat();
		const secondServer = new FakeWebSocketServer();
		stopHeartbeat = startWebSocketHeartbeat(
			[asWebSocketServer(server), asWebSocketServer(secondServer)],
			HEARTBEAT_INTERVAL_MS,
		);
		const responsiveClient = new FakeWebSocketClient();
		const zombieClient = new FakeWebSocketClient();
		server.connect(responsiveClient);
		secondServer.connect(zombieClient);

		vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
		responsiveClient.emit("pong");
		vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);

		expect(responsiveClient.terminate).not.toHaveBeenCalled();
		expect(zombieClient.terminate).toHaveBeenCalledTimes(1);
	});

	it("stops pinging after the stop function runs", () => {
		const client = new FakeWebSocketClient();
		server.connect(client);

		stopHeartbeat();
		vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS * 3);

		expect(client.ping).not.toHaveBeenCalled();
		expect(client.terminate).not.toHaveBeenCalled();
	});
});
