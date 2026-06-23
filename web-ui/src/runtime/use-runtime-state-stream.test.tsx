import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type UseRuntimeStateStreamResult, useRuntimeStateStream } from "./use-runtime-state-stream";

// The hook drives the task-chat store as a side effect; stub it so these tests
// stay focused on the websocket reconnect lifecycle.
vi.mock("@/stores/task-chat-store", () => ({
	applyTaskChatMessage: vi.fn(),
	clearTaskChatMessages: vi.fn(),
	resetTaskChatStore: vi.fn(),
}));

// Mirrors the (module-private) reconnect tuning in use-runtime-state-stream.ts.
const STREAM_RECONNECT_MAX_DELAY_MS = 5_000;
const STREAM_STALE_RECONNECT_MS = 30_000;
// Mirrors App.tsx's STREAM_HARD_FALLBACK_ATTEMPTS — the reconnect count at which
// the board swaps its non-blocking banner for the full-screen disconnected
// fallback. The hook owns the counter this threshold reads.
const STREAM_HARD_FALLBACK_ATTEMPTS = 8;

class MockWebSocket {
	static readonly CONNECTING = 0;
	static readonly OPEN = 1;
	static readonly CLOSING = 2;
	static readonly CLOSED = 3;
	static instances: MockWebSocket[] = [];

	readonly url: string;
	readyState: number = MockWebSocket.CONNECTING;
	onopen: (() => void) | null = null;
	onmessage: ((event: { data: unknown }) => void) | null = null;
	onerror: (() => void) | null = null;
	onclose: ((event?: { code?: number; reason?: string }) => void) | null = null;

	constructor(url: string) {
		this.url = url;
		MockWebSocket.instances.push(this);
	}

	close(): void {
		this.readyState = MockWebSocket.CLOSED;
	}

	open(): void {
		this.readyState = MockWebSocket.OPEN;
		this.onopen?.();
	}

	emitClose(): void {
		this.readyState = MockWebSocket.CLOSED;
		this.onclose?.({ code: 1006, reason: "" });
	}

	emitError(): void {
		this.onerror?.();
	}

	// Simulate the half-open death the staleness/visibility/online guards target:
	// the transport is gone but the browser never fired onclose/onerror.
	silentlyDie(): void {
		this.readyState = MockWebSocket.CLOSED;
	}
}

function runtimeSockets(): MockWebSocket[] {
	return MockWebSocket.instances.filter((socket) => socket.url.includes("/api/runtime/ws"));
}

function latestRuntimeSocket(): MockWebSocket {
	const socket = runtimeSockets().at(-1);
	if (!socket) {
		throw new Error("expected a runtime stream socket to exist");
	}
	return socket;
}

describe("useRuntimeStateStream reconnect lifecycle", () => {
	let container: HTMLDivElement;
	let root: Root;
	let previousActEnvironment: boolean | undefined;
	let visibilityState: DocumentVisibilityState;

	function setVisibility(state: DocumentVisibilityState): void {
		visibilityState = state;
	}

	beforeEach(() => {
		MockWebSocket.instances = [];
		vi.useFakeTimers();
		vi.stubGlobal("WebSocket", MockWebSocket);
		visibilityState = "visible";
		Object.defineProperty(document, "visibilityState", {
			configurable: true,
			get: () => visibilityState,
		});

		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		previousActEnvironment = (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean })
			.IS_REACT_ACT_ENVIRONMENT;
		(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
	});

	afterEach(() => {
		act(() => {
			root.unmount();
		});
		container.remove();
		vi.useRealTimers();
		vi.unstubAllGlobals();
		MockWebSocket.instances = [];
		Reflect.deleteProperty(document, "visibilityState");
		if (previousActEnvironment === undefined) {
			delete (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
			return;
		}
		(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
			previousActEnvironment;
	});

	async function renderStream(workspaceId: string | null): Promise<{ getState: () => UseRuntimeStateStreamResult }> {
		let hookResult: UseRuntimeStateStreamResult | null = null;

		function HookHarness(): null {
			hookResult = useRuntimeStateStream(workspaceId);
			return null;
		}

		await act(async () => {
			root.render(<HookHarness />);
			await Promise.resolve();
		});

		return {
			getState: () => {
				if (!hookResult) {
					throw new Error("Hook state not available");
				}
				return hookResult;
			},
		};
	}

	it("climbs the reconnect counter to the hard-fallback threshold across repeated drops", async () => {
		const { getState } = await renderStream("workspace-1");
		expect(runtimeSockets()).toHaveLength(1);

		// Each drop schedules a backoff reconnect; firing it spawns the next socket.
		const failOnce = async () => {
			await act(async () => {
				latestRuntimeSocket().emitClose();
				await vi.advanceTimersByTimeAsync(STREAM_RECONNECT_MAX_DELAY_MS);
			});
		};

		for (let attempt = 1; attempt < STREAM_HARD_FALLBACK_ATTEMPTS; attempt += 1) {
			await failOnce();
			expect(getState().isRuntimeDisconnected).toBe(true);
			expect(getState().reconnectAttempts).toBe(attempt);
		}

		// One more failure crosses the threshold App.tsx uses to show the dead-end.
		await failOnce();
		expect(getState().reconnectAttempts).toBe(STREAM_HARD_FALLBACK_ATTEMPTS);
		expect(getState().reconnectAttempts).toBeGreaterThanOrEqual(STREAM_HARD_FALLBACK_ATTEMPTS);
		expect(getState().isRuntimeDisconnected).toBe(true);
	});

	it("clears the disconnected state and resets the counter once a reconnect opens", async () => {
		const { getState } = await renderStream("workspace-1");

		await act(async () => {
			latestRuntimeSocket().emitClose();
			await vi.advanceTimersByTimeAsync(STREAM_RECONNECT_MAX_DELAY_MS);
		});
		expect(getState().reconnectAttempts).toBe(1);
		expect(getState().isRuntimeDisconnected).toBe(true);

		await act(async () => {
			latestRuntimeSocket().open();
		});
		expect(getState().isRuntimeDisconnected).toBe(false);
		expect(getState().reconnectAttempts).toBe(0);
	});

	it("force-reconnects an open socket that has gone silent past the staleness window", async () => {
		await renderStream("workspace-1");
		await act(async () => {
			latestRuntimeSocket().open();
		});
		expect(runtimeSockets()).toHaveLength(1);

		// Within the staleness window the healthy-looking socket is left alone.
		await act(async () => {
			await vi.advanceTimersByTimeAsync(STREAM_STALE_RECONNECT_MS - 5_000);
		});
		expect(runtimeSockets()).toHaveLength(1);

		// Once no frame has arrived past the window, the stale-check forces a fresh
		// connection even though no onclose/onerror ever fired.
		await act(async () => {
			await vi.advanceTimersByTimeAsync(10_000);
		});
		expect(runtimeSockets()).toHaveLength(2);
	});

	it("does not force-reconnect a stale socket while the tab is hidden", async () => {
		await renderStream("workspace-1");
		await act(async () => {
			latestRuntimeSocket().open();
		});
		setVisibility("hidden");

		await act(async () => {
			await vi.advanceTimersByTimeAsync(STREAM_STALE_RECONNECT_MS + 10_000);
		});
		// A backgrounded tab intentionally lets frames lapse; reconnect waits for it
		// to return to the foreground instead of fighting the throttled timers.
		expect(runtimeSockets()).toHaveLength(1);
	});

	it("reconnects when the tab returns to the foreground and the socket has died", async () => {
		await renderStream("workspace-1");
		await act(async () => {
			latestRuntimeSocket().open();
		});
		// Socket dies silently while the tab is backgrounded.
		setVisibility("hidden");
		latestRuntimeSocket().silentlyDie();

		await act(() => {
			setVisibility("visible");
			document.dispatchEvent(new Event("visibilitychange"));
		});
		expect(runtimeSockets()).toHaveLength(2);
	});

	it("reconnects on the online event when the socket is no longer open", async () => {
		await renderStream("workspace-1");
		await act(async () => {
			latestRuntimeSocket().open();
		});
		latestRuntimeSocket().silentlyDie();

		await act(() => {
			window.dispatchEvent(new Event("online"));
		});
		expect(runtimeSockets()).toHaveLength(2);
	});

	it("leaves a healthy open socket untouched on visibility and online signals", async () => {
		await renderStream("workspace-1");
		await act(async () => {
			latestRuntimeSocket().open();
		});

		await act(() => {
			document.dispatchEvent(new Event("visibilitychange"));
			window.dispatchEvent(new Event("online"));
		});
		expect(runtimeSockets()).toHaveLength(1);
	});
});
