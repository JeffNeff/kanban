import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useJarvisSession } from "@/hooks/use-jarvis-session";
import type { JarvisRealtimeConnectionState } from "@/jarvis/realtime/jarvis-realtime-transport";
import type { JarvisToolContext } from "@/jarvis/tools/jarvis-tool-context";

const IDLE_DISCONNECT_MS = 5 * 60_000;
const COST_GUARD_TICK_MS = 15_000;

const mocks = vi.hoisted(() => {
	const stateHandlers: Array<(state: JarvisRealtimeConnectionState) => void> = [];
	const transport = {
		connect: vi.fn(async () => {}),
		disconnect: vi.fn(async () => {}),
		sendToolResult: vi.fn(),
		injectContextItem: vi.fn(),
		requestResponse: vi.fn(),
		speakProactive: vi.fn(),
		setMicrophoneMuted: vi.fn(),
		onToolCall: vi.fn(() => () => {}),
		onStateChange: vi.fn((handler: (state: JarvisRealtimeConnectionState) => void) => {
			stateHandlers.push(handler);
			return () => {};
		}),
		onLevels: vi.fn(() => () => {}),
		onTranscript: vi.fn(() => () => {}),
		onError: vi.fn(() => () => {}),
	};
	return {
		stateHandlers,
		transport,
		showAppToast: vi.fn(),
		createTransport: vi.fn(() => transport),
		mint: vi.fn(async () => ({
			ok: true as const,
			provider: "gemini-live" as const,
			model: "m",
			voice: "v",
			clientSecret: null,
			expiresAt: null,
		})),
		requestMic: vi.fn(async () => "granted" as const),
		hasOutput: vi.fn(async () => true),
		dispatcher: { dispatch: vi.fn(async () => {}), reset: vi.fn() },
	};
});

vi.mock("@/components/app-toaster", () => ({ showAppToast: mocks.showAppToast }));
vi.mock("@/jarvis/realtime/create-jarvis-transport", () => ({ createJarvisRealtimeTransport: mocks.createTransport }));
vi.mock("@/jarvis/tools/jarvis-tool-dispatcher", () => ({ createJarvisToolDispatcher: () => mocks.dispatcher }));
vi.mock("@/runtime/runtime-config-query", () => ({ mintJarvisRealtimeToken: mocks.mint }));
vi.mock("@/utils/microphone-permission", () => ({
	requestMicrophonePermission: mocks.requestMic,
	hasAudioOutputDevice: mocks.hasOutput,
}));

function Harness(): null {
	const toolContextRef = useRef({} as JarvisToolContext);
	useJarvisSession({
		active: true,
		workspaceId: "ws-1",
		tools: [],
		systemInstruction: "Be Jarvis.",
		getInitialContext: () => "",
		toolContextRef,
		onToolAction: () => {},
		onTranscriptDelta: () => {},
	});
	return null;
}

type ActEnv = typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };

describe("useJarvisSession cost guard", () => {
	let container: HTMLDivElement;
	let root: Root;
	let previousActEnvironment: boolean | undefined;

	beforeEach(() => {
		vi.useFakeTimers();
		previousActEnvironment = (globalThis as ActEnv).IS_REACT_ACT_ENVIRONMENT;
		(globalThis as ActEnv).IS_REACT_ACT_ENVIRONMENT = true;
		container = document.createElement("div");
		document.body.appendChild(container);
		root = createRoot(container);
		mocks.transport.disconnect.mockClear();
		mocks.showAppToast.mockClear();
		mocks.stateHandlers.length = 0;
	});

	afterEach(() => {
		act(() => {
			root.unmount();
		});
		container.remove();
		if (previousActEnvironment === undefined) {
			delete (globalThis as ActEnv).IS_REACT_ACT_ENVIRONMENT;
		} else {
			(globalThis as ActEnv).IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
		}
		vi.useRealTimers();
	});

	it("auto-disconnects an idle session and surfaces a paused toast", { timeout: 20_000 }, async () => {
		await act(async () => {
			root.render(<Harness />);
		});
		// Flush the async connect flow (permission → mint → build transport → connect).
		await act(async () => {
			for (let i = 0; i < 8; i++) {
				await Promise.resolve();
			}
		});
		expect(mocks.createTransport).toHaveBeenCalledTimes(1);
		expect(mocks.transport.connect).toHaveBeenCalledTimes(1);

		// Drive the transport to "connected" so the cost-guard timer starts.
		await act(async () => {
			for (const handler of mocks.stateHandlers) {
				handler("connected");
			}
		});

		// No speech for the whole idle window → the guard tears the session down.
		await act(async () => {
			await vi.advanceTimersByTimeAsync(IDLE_DISCONNECT_MS + COST_GUARD_TICK_MS);
		});

		expect(mocks.transport.disconnect).toHaveBeenCalled();
		expect(mocks.showAppToast).toHaveBeenCalledWith(
			expect.objectContaining({ message: "Jarvis paused due to inactivity." }),
			"jarvis-cost-paused",
		);
	});
});
