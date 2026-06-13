// Backpressure-aware websocket sender for full-replacement runtime state frames.
// When a client's socket is backed up past the high watermark, frames that are
// safe to supersede (each carries the complete latest state for its key, e.g.
// workspace_state_updated per workspace or task_chat_message per message id)
// are parked latest-wins instead of being queued, then replayed once the
// socket drains below the low watermark. Frames without a supersede key are
// always sent so snapshots, errors, and other one-shot messages never drop.

const DEFAULT_SEND_BUFFER_HIGH_WATER_MARK_BYTES = 256 * 1024;
const DEFAULT_SEND_BUFFER_LOW_WATER_MARK_BYTES = 64 * 1024;
const DEFAULT_DRAIN_CHECK_INTERVAL_MS = 150;

// ws WebSocket.OPEN; kept local so fakes in tests do not need the ws module.
const WEB_SOCKET_OPEN_STATE = 1;

/** Structural subset of ws WebSocket used by the sender, so tests can use fakes. */
export interface CoalescingSendClient {
	readyState: number;
	bufferedAmount: number;
	send(data: string): void;
}

export interface CreateCoalescingWebSocketSenderOptions {
	highWaterMarkBytes?: number;
	lowWaterMarkBytes?: number;
	drainCheckIntervalMs?: number;
}

export interface CoalescingWebSocketSender {
	/**
	 * Send a pre-serialized frame. With a supersedeKey, the frame is parked
	 * latest-wins while the client is backed up; without one it always sends.
	 */
	send(client: CoalescingSendClient, serializedPayload: string, supersedeKey?: string): void;
	/** Drop parked frames whose supersede key starts with the given prefix (e.g. after a chat clear). */
	dropDeferredFrames(client: CoalescingSendClient, supersedeKeyPrefix: string): void;
	/** Forget all parked frames and timers for a disconnected client. */
	clearClient(client: CoalescingSendClient): void;
	/** Clear all per-client state and timers. */
	close(): void;
}

export function createCoalescingWebSocketSender(
	options: CreateCoalescingWebSocketSenderOptions = {},
): CoalescingWebSocketSender {
	const highWaterMarkBytes = options.highWaterMarkBytes ?? DEFAULT_SEND_BUFFER_HIGH_WATER_MARK_BYTES;
	const lowWaterMarkBytes = options.lowWaterMarkBytes ?? DEFAULT_SEND_BUFFER_LOW_WATER_MARK_BYTES;
	const drainCheckIntervalMs = options.drainCheckIntervalMs ?? DEFAULT_DRAIN_CHECK_INTERVAL_MS;
	const deferredFramesByClient = new Map<CoalescingSendClient, Map<string, string>>();
	const drainTimersByClient = new Map<CoalescingSendClient, NodeJS.Timeout>();

	const sendSerializedFrame = (client: CoalescingSendClient, serializedPayload: string) => {
		try {
			client.send(serializedPayload);
		} catch {
			// Ignore websocket write errors; close handlers clean up disconnected sockets.
		}
	};

	const scheduleDrainCheck = (client: CoalescingSendClient) => {
		if (drainTimersByClient.has(client)) {
			return;
		}
		const timer = setTimeout(() => {
			drainTimersByClient.delete(client);
			flushDeferredFrames(client);
		}, drainCheckIntervalMs);
		timer.unref();
		drainTimersByClient.set(client, timer);
	};

	const flushDeferredFrames = (client: CoalescingSendClient) => {
		const deferredFrames = deferredFramesByClient.get(client);
		if (!deferredFrames || deferredFrames.size === 0 || client.readyState !== WEB_SOCKET_OPEN_STATE) {
			deferredFramesByClient.delete(client);
			return;
		}
		if (client.bufferedAmount >= lowWaterMarkBytes) {
			scheduleDrainCheck(client);
			return;
		}
		for (const [supersedeKey, serializedPayload] of deferredFrames) {
			deferredFrames.delete(supersedeKey);
			sendSerializedFrame(client, serializedPayload);
			if (client.bufferedAmount >= highWaterMarkBytes) {
				break;
			}
		}
		if (deferredFrames.size > 0) {
			scheduleDrainCheck(client);
		} else {
			deferredFramesByClient.delete(client);
		}
	};

	return {
		send: (client, serializedPayload, supersedeKey) => {
			if (client.readyState !== WEB_SOCKET_OPEN_STATE) {
				return;
			}
			if (!supersedeKey) {
				sendSerializedFrame(client, serializedPayload);
				return;
			}
			if (client.bufferedAmount >= highWaterMarkBytes) {
				const deferredFrames = deferredFramesByClient.get(client) ?? new Map<string, string>();
				// Delete-then-set keeps map order at last write so replays stay fresh-first-out.
				deferredFrames.delete(supersedeKey);
				deferredFrames.set(supersedeKey, serializedPayload);
				deferredFramesByClient.set(client, deferredFrames);
				scheduleDrainCheck(client);
				return;
			}
			// This frame supersedes any parked older version under the same key.
			deferredFramesByClient.get(client)?.delete(supersedeKey);
			sendSerializedFrame(client, serializedPayload);
		},
		dropDeferredFrames: (client, supersedeKeyPrefix) => {
			const deferredFrames = deferredFramesByClient.get(client);
			if (!deferredFrames) {
				return;
			}
			for (const supersedeKey of deferredFrames.keys()) {
				if (supersedeKey.startsWith(supersedeKeyPrefix)) {
					deferredFrames.delete(supersedeKey);
				}
			}
		},
		clearClient: (client) => {
			deferredFramesByClient.delete(client);
			const timer = drainTimersByClient.get(client);
			if (timer) {
				clearTimeout(timer);
			}
			drainTimersByClient.delete(client);
		},
		close: () => {
			deferredFramesByClient.clear();
			for (const timer of drainTimersByClient.values()) {
				clearTimeout(timer);
			}
			drainTimersByClient.clear();
		},
	};
}
