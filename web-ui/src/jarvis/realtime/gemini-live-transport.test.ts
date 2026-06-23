import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createGeminiLiveTransport } from "./gemini-live-transport";
import type {
	JarvisRealtimeConnectionState,
	JarvisRealtimeSessionDescriptor,
	JarvisRealtimeTransportOptions,
} from "./jarvis-realtime-transport";

// The audio modules need getUserMedia / AudioContext, which jsdom lacks. Mock them
// so the transport's reconnect/close logic is exercised in isolation, and so we can
// assert how capture is suspended/resumed/stopped across the socket lifecycle.
const audioMocks = vi.hoisted(() => ({
	micSetMuted: vi.fn(),
	micStop: vi.fn(async () => {}),
	startMic: vi.fn(),
	playbackEnqueue: vi.fn(),
	playbackInterrupt: vi.fn(),
	playbackStop: vi.fn(async () => {}),
	createPlayback: vi.fn(),
}));

vi.mock("./audio/jarvis-microphone-capture", () => ({
	startJarvisMicrophoneCapture: audioMocks.startMic,
	JARVIS_INPUT_SAMPLE_RATE: 16_000,
}));

vi.mock("./audio/jarvis-audio-playback", () => ({
	createJarvisAudioPlayback: audioMocks.createPlayback,
	JARVIS_OUTPUT_SAMPLE_RATE: 24_000,
}));

interface FakeCloseEvent {
	code: number;
	reason: string;
}

class FakeWebSocket {
	static readonly CONNECTING = 0;
	static readonly OPEN = 1;
	static readonly CLOSING = 2;
	static readonly CLOSED = 3;
	static instances: FakeWebSocket[] = [];

	url: string;
	binaryType = "blob";
	readyState: number = FakeWebSocket.CONNECTING;
	onopen: (() => void) | null = null;
	onmessage: ((event: { data: unknown }) => void) | null = null;
	onerror: (() => void) | null = null;
	onclose: ((event: FakeCloseEvent) => void) | null = null;
	sent: unknown[] = [];

	constructor(url: string) {
		this.url = url;
		FakeWebSocket.instances.push(this);
	}

	send(data: unknown): void {
		this.sent.push(data);
	}

	close(): void {
		this.readyState = FakeWebSocket.CLOSED;
	}

	simulateOpen(): void {
		this.readyState = FakeWebSocket.OPEN;
		this.onopen?.();
	}

	simulateMessage(data: string): void {
		this.onmessage?.({ data });
	}

	// Vertex Live delivers its frames as BINARY WebSocket frames. With
	// binaryType="arraybuffer" the browser hands them back as an ArrayBuffer, which
	// is the path that decoded as "[object Blob]" before the fix.
	simulateBinaryMessage(data: ArrayBuffer): void {
		this.onmessage?.({ data });
	}

	simulateClose(code: number, reason = ""): void {
		this.readyState = FakeWebSocket.CLOSED;
		this.onclose?.({ code, reason });
	}
}

const SETUP_COMPLETE_FRAME = JSON.stringify({ setupComplete: {} });

// A 4-byte (two-sample) PCM16 chunk: base64 "AAAAAA==" decodes to four zero bytes.
const AUDIO_FRAME = JSON.stringify({
	serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: "AAAAAA==" } }] } },
});

/**
 * Encode a server frame the way Vertex sends it on the wire: a binary ArrayBuffer.
 * The buffer is allocated via the realm-local `ArrayBuffer` constructor so it passes
 * the transport's `data instanceof ArrayBuffer` check — under jsdom, a buffer minted
 * by Node's `TextEncoder` belongs to a different realm and would fail that check
 * (a test-harness artifact; in a real browser every binary frame is a true ArrayBuffer).
 */
function encodeFrame(text: string): ArrayBuffer {
	const bytes = new TextEncoder().encode(text);
	const buffer = new ArrayBuffer(bytes.byteLength);
	new Uint8Array(buffer).set(bytes);
	return buffer;
}

const SESSION: JarvisRealtimeSessionDescriptor = {
	provider: "gemini-live",
	model: "gemini-live-2.5-flash",
	voice: "Puck",
};

function buildOptions(): JarvisRealtimeTransportOptions {
	return {
		workspaceId: "ws-1",
		session: SESSION,
		systemInstruction: "Be Jarvis.",
		tools: [],
	};
}

async function flushMicrotasks(): Promise<void> {
	for (let i = 0; i < 6; i++) {
		await Promise.resolve();
	}
}

function latestSocket(): FakeWebSocket {
	const socket = FakeWebSocket.instances.at(-1);
	if (!socket) {
		throw new Error("No FakeWebSocket has been created yet.");
	}
	return socket;
}

describe("createGeminiLiveTransport lifecycle", () => {
	let originalWebSocket: typeof WebSocket;
	let states: JarvisRealtimeConnectionState[];
	let errors: string[];

	beforeEach(() => {
		vi.useFakeTimers();
		FakeWebSocket.instances = [];
		originalWebSocket = globalThis.WebSocket;
		globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
		states = [];
		errors = [];
		audioMocks.startMic.mockReset();
		audioMocks.micSetMuted.mockReset();
		audioMocks.micStop.mockReset();
		audioMocks.startMic.mockResolvedValue({ setMuted: audioMocks.micSetMuted, stop: audioMocks.micStop });
		audioMocks.createPlayback.mockReturnValue({
			enqueue: audioMocks.playbackEnqueue,
			interrupt: audioMocks.playbackInterrupt,
			stop: audioMocks.playbackStop,
		});
	});

	afterEach(() => {
		globalThis.WebSocket = originalWebSocket;
		vi.useRealTimers();
	});

	function startTransport() {
		const transport = createGeminiLiveTransport(buildOptions());
		transport.onStateChange((state) => states.push(state));
		transport.onError((message) => errors.push(message));
		void transport.connect();
		return transport;
	}

	// Drive close→reconnect cycles on the freshest socket, firing the backoff timer
	// each round, until the transport goes terminal or we hit the safety bound.
	async function driveCloses(code: number, reason = ""): Promise<void> {
		for (let i = 0; i < 12 && !states.includes("failed"); i++) {
			latestSocket().simulateClose(code, reason);
			await vi.advanceTimersByTimeAsync(5_000);
		}
	}

	it("stops retrying and reports a terminal failure once the reconnect cap is exceeded", async () => {
		startTransport();
		expect(states[0]).toBe("connecting");

		// A transient code (network drop) earns bounded resume reconnects...
		await driveCloses(1006, "drop");

		expect(states).toContain("reconnecting");
		expect(states.at(-1)).toBe("failed");
		expect(errors).toContain("Jarvis couldn't reconnect — reload to try again.");
		// The cap is finite: it did not open an unbounded number of sockets.
		expect(FakeWebSocket.instances.length).toBeLessThanOrEqual(7);
		// And once terminal, the backoff timer no longer opens new sockets.
		const socketsAtTerminal = FakeWebSocket.instances.length;
		await vi.advanceTimersByTimeAsync(60_000);
		expect(FakeWebSocket.instances.length).toBe(socketsAtTerminal);
	});

	it("fails fast on a protocol/server close code after a single retry, surfacing the reason", async () => {
		startTransport();

		// First fatal close: one bounded retry.
		latestSocket().simulateClose(1011, "boom");
		await vi.advanceTimersByTimeAsync(5_000);
		expect(states).toContain("reconnecting");
		expect(states.filter((state) => state === "reconnecting")).toHaveLength(1);
		expect(states).not.toContain("failed");

		// Second fatal close: no more retries — terminal, quoting the relayed reason.
		latestSocket().simulateClose(1011, "boom");
		await flushMicrotasks();

		expect(states.at(-1)).toBe("failed");
		expect(errors).toContain("Jarvis stopped: boom. Reload to try again.");
	});

	it("treats normal/expected closes as transient and keeps doing bounded resume reconnects", async () => {
		startTransport();

		for (let i = 0; i < 3; i++) {
			latestSocket().simulateClose(1000, "Live cap goAway");
			await vi.advanceTimersByTimeAsync(5_000);
		}

		// A normal close never fails fast; it just reconnects (well under the cap).
		expect(states).toContain("reconnecting");
		expect(states).not.toContain("failed");
		expect(FakeWebSocket.instances.length).toBeGreaterThan(1);
	});

	it("suspends mic capture while the socket is down and resumes it on the next setup", async () => {
		startTransport();
		const first = latestSocket();
		first.simulateOpen();
		first.simulateMessage(SETUP_COMPLETE_FRAME);
		await flushMicrotasks();

		// Connected: capture is live (resumed to the user's unmuted choice).
		expect(audioMocks.startMic).toHaveBeenCalledTimes(1);
		expect(audioMocks.micSetMuted).toHaveBeenLastCalledWith(false);

		// Socket drops (transient): capture is suspended so no audio streams to a dead socket.
		first.simulateClose(1006, "drop");
		expect(audioMocks.micSetMuted).toHaveBeenLastCalledWith(true);

		// The reconnect re-opens and the fresh setup resumes capture — without re-acquiring the mic.
		await vi.advanceTimersByTimeAsync(5_000);
		const second = latestSocket();
		expect(second).not.toBe(first);
		second.simulateOpen();
		second.simulateMessage(SETUP_COMPLETE_FRAME);
		await flushMicrotasks();
		expect(audioMocks.startMic).toHaveBeenCalledTimes(1);
		expect(audioMocks.micSetMuted).toHaveBeenLastCalledWith(false);
	});

	it("releases the microphone when the session goes terminal", async () => {
		startTransport();
		const socket = latestSocket();
		socket.simulateOpen();
		socket.simulateMessage(SETUP_COMPLETE_FRAME);
		await flushMicrotasks();
		expect(audioMocks.startMic).toHaveBeenCalledTimes(1);

		// Two fatal closes drive the terminal state, which must stop the mic device.
		latestSocket().simulateClose(1011, "boom");
		await vi.advanceTimersByTimeAsync(5_000);
		latestSocket().simulateClose(1011, "boom");
		await flushMicrotasks();

		expect(states.at(-1)).toBe("failed");
		expect(audioMocks.micStop).toHaveBeenCalled();
	});

	// ── Browser-only binary-frame paths (the classes the three shipped bugs hit) ──
	// These passed nothing in Node before because `ws` always hands back a Buffer
	// whose toString() decodes cleanly; only a real browser surfaced them.

	it("sets the socket binaryType to arraybuffer so Vertex binary frames decode instead of arriving as Blobs", () => {
		startTransport();
		// Without this, the browser yields a Blob and String(data) => "[object Blob]",
		// so every server frame (including setupComplete) fails to parse and the
		// session hangs forever on "connecting".
		expect(latestSocket().binaryType).toBe("arraybuffer");
	});

	it("sends the setup on open and reaches connected from an inbound ArrayBuffer setupComplete frame", async () => {
		startTransport();
		const socket = latestSocket();
		socket.simulateOpen();

		// Bug (a): the client must emit its setup the instant the socket opens — the
		// proxy used to drop this first frame, so it never reached Vertex.
		expect(socket.sent).toHaveLength(1);
		expect(JSON.parse(socket.sent[0] as string)).toHaveProperty("setup");

		// Bug (b): the setupComplete acknowledgement arrives as a BINARY frame and must
		// be TextDecoder-decoded (not stringified to "[object Blob]") to drive connect.
		socket.simulateBinaryMessage(encodeFrame(SETUP_COMPLETE_FRAME));
		await flushMicrotasks();

		expect(states).toContain("connected");
	});

	it("decodes a binary audio frame and enqueues it for playback", async () => {
		startTransport();
		const socket = latestSocket();
		socket.simulateOpen();
		socket.simulateBinaryMessage(encodeFrame(SETUP_COMPLETE_FRAME));
		await flushMicrotasks();

		// The audio frame is also binary; the same decode path must yield PCM the
		// playback sink can enqueue, rather than silently dropping every chunk.
		socket.simulateBinaryMessage(encodeFrame(AUDIO_FRAME));
		await flushMicrotasks();

		expect(audioMocks.playbackEnqueue).toHaveBeenCalledTimes(1);
		expect(audioMocks.playbackEnqueue).toHaveBeenCalledWith(expect.any(Int16Array));
	});
});
