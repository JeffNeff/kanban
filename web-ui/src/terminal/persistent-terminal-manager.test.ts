import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	disposeAllPersistentTerminalsForWorkspace,
	ensurePersistentTerminal,
} from "@/terminal/persistent-terminal-manager";

// Mirrors the (module-private) backoff constants in persistent-terminal-manager.ts.
// Kept local so the timing assertions read explicitly.
const RECONNECT_BASE_DELAY_MS = 250;

// xterm and its addons touch canvas/WebGL/DOM internals that jsdom does not
// implement, so stub them out — these tests only exercise the websocket
// reconnect lifecycle, not terminal rendering.
vi.mock("@xterm/xterm", () => {
	class Terminal {
		cols = 80;
		rows = 24;
		options: { theme?: unknown } = {};
		unicode = { activeVersion: "11" };
		loadAddon(): void {}
		open(): void {}
		onData(): void {}
		onBinary(): void {}
		attachCustomKeyEventHandler(): void {}
		write(_data: unknown, callback?: () => void): void {
			callback?.();
		}
		reset(): void {}
		resize(): void {}
		clear(): void {}
		focus(): void {}
		input(): void {}
		paste(): void {}
		hasSelection(): boolean {
			return false;
		}
		getSelection(): string {
			return "";
		}
		dispose(): void {}
	}
	return { Terminal };
});

vi.mock("@xterm/addon-fit", () => ({
	FitAddon: class {
		fit(): void {}
	},
}));
vi.mock("@xterm/addon-clipboard", () => ({ ClipboardAddon: class {} }));
vi.mock("@xterm/addon-web-links", () => ({ WebLinksAddon: class {} }));
vi.mock("@xterm/addon-unicode11", () => ({ Unicode11Addon: class {} }));
vi.mock("@xterm/addon-webgl", () => ({
	WebglAddon: class {
		onContextLoss(): void {}
		dispose(): void {}
	},
}));

vi.mock("@/hooks/use-theme", () => ({ getTerminalThemeColors: () => ({}) }));
vi.mock("@/runtime/task-session-geometry", () => ({
	estimateTaskSessionGeometry: () => ({ cols: 80, rows: 24 }),
}));
vi.mock("@/runtime/trpc-client", () => ({
	getRuntimeTrpcClient: () => ({ runtime: { stopTaskSession: { mutate: async () => {} } } }),
}));
vi.mock("@/terminal/terminal-geometry-registry", () => ({
	clearTerminalGeometry: () => {},
	reportTerminalGeometry: () => {},
}));
vi.mock("@/terminal/terminal-options", () => ({
	createKanbanTerminalOptions: () => ({ theme: {} }),
}));

interface MockCloseEvent {
	code: number;
	reason: string;
}

class MockWebSocket {
	static readonly CONNECTING = 0;
	static readonly OPEN = 1;
	static readonly CLOSING = 2;
	static readonly CLOSED = 3;
	static instances: MockWebSocket[] = [];

	readonly url: string;
	binaryType = "blob";
	readyState: number = MockWebSocket.CONNECTING;
	onopen: (() => void) | null = null;
	onmessage: ((event: { data: unknown }) => void) | null = null;
	onerror: (() => void) | null = null;
	onclose: ((event: MockCloseEvent) => void) | null = null;

	constructor(url: string) {
		this.url = url;
		MockWebSocket.instances.push(this);
	}

	addEventListener(): void {}
	removeEventListener(): void {}
	send(): void {}
	close(): void {
		this.readyState = MockWebSocket.CLOSED;
	}

	simulateError(): void {
		this.onerror?.();
	}

	simulateClose(code: number, reason = ""): void {
		this.readyState = MockWebSocket.CLOSED;
		this.onclose?.({ code, reason });
	}
}

const WORKSPACE_ID = "ws";

function ioSockets(): MockWebSocket[] {
	return MockWebSocket.instances.filter((socket) => socket.url.includes("/api/terminal/io"));
}

function controlSockets(): MockWebSocket[] {
	return MockWebSocket.instances.filter((socket) => socket.url.includes("/api/terminal/control"));
}

function latestIoSocket(): MockWebSocket {
	const socket = ioSockets().at(-1);
	if (!socket) {
		throw new Error("expected an io socket to exist");
	}
	return socket;
}

function createTerminal(taskId: string) {
	return ensurePersistentTerminal({
		taskId,
		workspaceId: WORKSPACE_ID,
		cursorColor: "cursor",
		terminalBackgroundColor: "background",
	});
}

describe("PersistentTerminal reconnect lifecycle", () => {
	beforeEach(() => {
		MockWebSocket.instances = [];
		vi.useFakeTimers();
		vi.stubGlobal("WebSocket", MockWebSocket);
	});

	afterEach(() => {
		disposeAllPersistentTerminalsForWorkspace(WORKSPACE_ID);
		vi.useRealTimers();
		vi.unstubAllGlobals();
		MockWebSocket.instances = [];
	});

	it("schedules an io reconnect when onerror fires without a following onclose", () => {
		createTerminal("task-io-error");
		expect(ioSockets()).toHaveLength(1);

		latestIoSocket().simulateError();
		// The dead socket is torn down immediately, but the new connection waits on
		// the backoff timer — nothing should reconnect synchronously.
		expect(ioSockets()).toHaveLength(1);

		vi.advanceTimersByTime(RECONNECT_BASE_DELAY_MS);
		expect(ioSockets()).toHaveLength(2);
	});

	it("schedules a control reconnect when onerror fires without a following onclose", () => {
		createTerminal("task-control-error");
		expect(controlSockets()).toHaveLength(1);

		const control = controlSockets().at(-1);
		control?.simulateError();
		expect(controlSockets()).toHaveLength(1);

		vi.advanceTimersByTime(RECONNECT_BASE_DELAY_MS);
		expect(controlSockets()).toHaveLength(2);
	});

	it.each([1000, 1011])("does not auto-reconnect the io socket on non-retryable close code %i", (code) => {
		createTerminal(`task-io-close-${code}`);
		expect(ioSockets()).toHaveLength(1);

		latestIoSocket().simulateClose(code, "server closed");
		vi.advanceTimersByTime(10_000);

		expect(ioSockets()).toHaveLength(1);
	});

	it.each([1000, 1011])("does not auto-reconnect the control socket on non-retryable close code %i", (code) => {
		createTerminal(`task-control-close-${code}`);
		expect(controlSockets()).toHaveLength(1);

		controlSockets().at(-1)?.simulateClose(code, "server closed");
		vi.advanceTimersByTime(10_000);

		expect(controlSockets()).toHaveLength(1);
	});

	it("still reconnects the io socket on a retryable close code", () => {
		createTerminal("task-io-retryable-close");
		expect(ioSockets()).toHaveLength(1);

		latestIoSocket().simulateClose(1006, "abnormal");
		vi.advanceTimersByTime(RECONNECT_BASE_DELAY_MS);

		expect(ioSockets()).toHaveLength(2);
	});

	it("resets the io backoff attempt counter on an explicit reconnect", () => {
		const terminal = createTerminal("task-io-reset");

		// Climb the backoff ladder: each onerror schedules a reconnect at an
		// exponentially larger delay (250ms, then 500ms, then 1000ms).
		latestIoSocket().simulateError();
		vi.advanceTimersByTime(250);
		latestIoSocket().simulateError();
		vi.advanceTimersByTime(500);
		latestIoSocket().simulateError();
		vi.advanceTimersByTime(1000);
		expect(ioSockets()).toHaveLength(4);

		// A forced reconnect must drop the attempt count back to zero and reconnect
		// immediately (no timer), otherwise the next failure would inherit the long
		// backoff delay accumulated above.
		terminal.reconnect();
		expect(ioSockets()).toHaveLength(5);

		// With the counter reset, the next failure reschedules at the base delay.
		// If it had NOT been reset, the delay would be 2000ms and this advance would
		// not produce a new socket.
		latestIoSocket().simulateError();
		vi.advanceTimersByTime(RECONNECT_BASE_DELAY_MS);
		expect(ioSockets()).toHaveLength(6);
	});
});
