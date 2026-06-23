import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	type CoalescingWebSocketSender,
	createCoalescingWebSocketSender,
} from "../../../src/server/ws-coalescing-sender";

const HIGH_WATER_MARK_BYTES = 100;
const LOW_WATER_MARK_BYTES = 10;
const DRAIN_CHECK_INTERVAL_MS = 50;

const WEB_SOCKET_OPEN_STATE = 1;
const WEB_SOCKET_CLOSED_STATE = 3;

class FakeSendClient {
	readyState = WEB_SOCKET_OPEN_STATE;
	bufferedAmount = 0;
	sentFrames: string[] = [];

	send(data: string): void {
		this.sentFrames.push(data);
	}
}

describe("createCoalescingWebSocketSender", () => {
	let sender: CoalescingWebSocketSender;
	let client: FakeSendClient;

	beforeEach(() => {
		vi.useFakeTimers();
		sender = createCoalescingWebSocketSender({
			highWaterMarkBytes: HIGH_WATER_MARK_BYTES,
			lowWaterMarkBytes: LOW_WATER_MARK_BYTES,
			drainCheckIntervalMs: DRAIN_CHECK_INTERVAL_MS,
		});
		client = new FakeSendClient();
	});

	afterEach(() => {
		sender.close();
		vi.useRealTimers();
	});

	it("sends immediately while the socket is below the high watermark", () => {
		sender.send(client, "frame-1", "key-a");
		sender.send(client, "frame-2");

		expect(client.sentFrames).toEqual(["frame-1", "frame-2"]);
	});

	it("never sends to a non-open socket", () => {
		client.readyState = WEB_SOCKET_CLOSED_STATE;
		sender.send(client, "frame-1", "key-a");
		sender.send(client, "frame-2");

		expect(client.sentFrames).toEqual([]);
	});

	it("parks superseded frames latest-wins while backed up and replays them after drain", () => {
		client.bufferedAmount = HIGH_WATER_MARK_BYTES;
		sender.send(client, "a-v1", "key-a");
		sender.send(client, "a-v2", "key-a");
		sender.send(client, "b-v1", "key-b");
		expect(client.sentFrames).toEqual([]);

		vi.advanceTimersByTime(DRAIN_CHECK_INTERVAL_MS);
		expect(client.sentFrames).toEqual([]);

		client.bufferedAmount = 0;
		vi.advanceTimersByTime(DRAIN_CHECK_INTERVAL_MS);
		expect(client.sentFrames).toEqual(["a-v2", "b-v1"]);
	});

	it("still sends frames without a supersede key while backed up", () => {
		client.bufferedAmount = HIGH_WATER_MARK_BYTES;
		sender.send(client, "one-shot-frame");

		expect(client.sentFrames).toEqual(["one-shot-frame"]);
	});

	it("drops a parked frame once a newer frame under the same key sends directly", () => {
		client.bufferedAmount = HIGH_WATER_MARK_BYTES;
		sender.send(client, "a-v1", "key-a");

		client.bufferedAmount = 0;
		sender.send(client, "a-v2", "key-a");
		vi.advanceTimersByTime(DRAIN_CHECK_INTERVAL_MS);

		expect(client.sentFrames).toEqual(["a-v2"]);
	});

	it("drops parked frames matching a supersede key prefix", () => {
		client.bufferedAmount = HIGH_WATER_MARK_BYTES;
		sender.send(client, "task-1-message", "task_chat:ws-1:task-1:m1");
		sender.send(client, "task-2-message", "task_chat:ws-1:task-2:m1");

		sender.dropDeferredFrames(client, "task_chat:ws-1:task-1:");
		client.bufferedAmount = 0;
		vi.advanceTimersByTime(DRAIN_CHECK_INTERVAL_MS);

		expect(client.sentFrames).toEqual(["task-2-message"]);
	});

	it("forgets parked frames for a cleared client", () => {
		client.bufferedAmount = HIGH_WATER_MARK_BYTES;
		sender.send(client, "a-v1", "key-a");

		sender.clearClient(client);
		client.bufferedAmount = 0;
		vi.advanceTimersByTime(DRAIN_CHECK_INTERVAL_MS);

		expect(client.sentFrames).toEqual([]);
	});

	it("keeps rechecking until the socket drains below the low watermark", () => {
		client.bufferedAmount = HIGH_WATER_MARK_BYTES;
		sender.send(client, "a-v1", "key-a");

		client.bufferedAmount = LOW_WATER_MARK_BYTES;
		vi.advanceTimersByTime(DRAIN_CHECK_INTERVAL_MS);
		expect(client.sentFrames).toEqual([]);

		client.bufferedAmount = LOW_WATER_MARK_BYTES - 1;
		vi.advanceTimersByTime(DRAIN_CHECK_INTERVAL_MS);
		expect(client.sentFrames).toEqual(["a-v1"]);
	});

	it("drops parked frames for sockets that close before draining", () => {
		client.bufferedAmount = HIGH_WATER_MARK_BYTES;
		sender.send(client, "a-v1", "key-a");

		client.readyState = WEB_SOCKET_CLOSED_STATE;
		client.bufferedAmount = 0;
		vi.advanceTimersByTime(DRAIN_CHECK_INTERVAL_MS);

		expect(client.sentFrames).toEqual([]);
	});
});
