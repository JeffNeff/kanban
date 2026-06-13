// Standard ws protocol heartbeat shared by every Kanban WebSocketServer.
// Browsers and the ws client both auto-respond to protocol pings, so the
// server can reap zombie connections (half-open sockets that never error)
// without any client-side changes.
import type { WebSocket, WebSocketServer } from "ws";

export const WS_HEARTBEAT_INTERVAL_MS = 30_000;

/**
 * Track pong responsiveness for every connection on the given servers and
 * terminate clients that fail to answer a ping within one full interval.
 * Returns a stop function that clears the interval and detaches listeners.
 */
export function startWebSocketHeartbeat(
	servers: WebSocketServer[],
	intervalMs: number = WS_HEARTBEAT_INTERVAL_MS,
): () => void {
	const responsiveClients = new WeakSet<WebSocket>();
	const onConnection = (client: WebSocket) => {
		responsiveClients.add(client);
		client.on("pong", () => {
			responsiveClients.add(client);
		});
	};
	for (const server of servers) {
		server.on("connection", onConnection);
	}
	const timer = setInterval(() => {
		for (const server of servers) {
			for (const client of server.clients) {
				if (!responsiveClients.has(client)) {
					try {
						client.terminate();
					} catch {
						// Ignore termination errors; close handlers clean up disconnected sockets.
					}
					continue;
				}
				responsiveClients.delete(client);
				try {
					client.ping();
				} catch {
					// Ignore ping failures; the next sweep terminates unresponsive clients.
				}
			}
		}
	}, intervalMs);
	timer.unref();
	return () => {
		clearInterval(timer);
		for (const server of servers) {
			server.off("connection", onConnection);
		}
	};
}
