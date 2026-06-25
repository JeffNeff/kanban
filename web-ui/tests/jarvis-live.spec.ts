// Browser-only regression for the Jarvis Gemini Live realtime round-trip.
//
// Three shipped bugs ALL passed the Node unit suite and only failed in a real
// browser against a real Vertex Live session:
//   (a) the backend proxy dropped the client's first `setup` frame, so Vertex
//       never acknowledged setup and the widget hung on "connecting";
//   (b) Vertex's binary WebSocket frames decoded as "[object Blob]", so the
//       `setupComplete` ack (and all audio) was lost;
//   (c) tool responses carried an `id` field that Vertex rejects, closing the
//       session with code 1007 right after every tool call.
//
// This drives the exact end-to-end path those bugs broke, in headless Chromium,
// over the live `wss /api/jarvis/live` proxy: open the socket with
// binaryType="arraybuffer", send a real Live `setup`, assert `setupComplete` is
// received AND decoded (a + b), send a board query, assert a `toolCall` arrives,
// then reply with a correctly-shaped (id-less) tool response and assert Vertex
// does NOT close with 1007 (c).
//
// It needs a running Kanban server AND a Vertex credential configured on that
// server (the SA JSON now lives in the server's credential store, not a host
// file the test can read), so it SKIPS cleanly unless the operator asserts the
// target is configured via JARVIS_E2E_VERTEX_CONFIGURED=1. It targets an external
// server by env (not the playwright `baseURL`/`webServer`); it launches its own
// Chromium with fake media + ignoreHTTPSErrors rather than the shared fixtures.
//
// To run it locally against the live server (mirrors the board agent's harness):
//   JARVIS_E2E_BASE_URL=https://127.0.0.1:3484 \
//   JARVIS_E2E_WORKSPACE_ID=<workspaceId> \
//   JARVIS_E2E_VERTEX_CONFIGURED=1 \
//   JARVIS_E2E_PASSCODE=<passcode-if-remote-mode> \
//   npm --prefix web-ui run e2e -- jarvis-live
// (the target server must have Jarvis enabled with the gemini-live provider and
// its Vertex service-account key pasted into Settings).
import { chromium, expect, test } from "@playwright/test";

const DEFAULT_LIVE_MODEL = "gemini-live-2.5-flash-native-audio";

interface E2eConfig {
	baseUrl: string;
	workspaceId: string;
	passcode: string | null;
	model: string;
}

type E2eGate = { ok: true; config: E2eConfig } | { ok: false; reason: string };

/**
 * True when the operator asserts the target server has its Vertex credential
 * configured. The SA JSON lives in the server's credential store now, so the
 * test process cannot introspect it from the filesystem.
 */
function serverVertexConfigured(): boolean {
	const flag = process.env.JARVIS_E2E_VERTEX_CONFIGURED?.trim().toLowerCase();
	return flag === "1" || flag === "true" || flag === "yes";
}

/** Resolve run-vs-skip from env + credential presence, with an actionable reason. */
function resolveGate(): E2eGate {
	const baseUrl = process.env.JARVIS_E2E_BASE_URL?.trim();
	const workspaceId = process.env.JARVIS_E2E_WORKSPACE_ID?.trim();
	if (!baseUrl || !workspaceId) {
		return {
			ok: false,
			reason:
				"Set JARVIS_E2E_BASE_URL and JARVIS_E2E_WORKSPACE_ID (and JARVIS_E2E_VERTEX_CONFIGURED=1) to run the Jarvis Live e2e.",
		};
	}
	if (!serverVertexConfigured()) {
		return {
			ok: false,
			reason:
				"Set JARVIS_E2E_VERTEX_CONFIGURED=1 once the target server has its Vertex service-account key configured; skipping Jarvis Live e2e.",
		};
	}
	return {
		ok: true,
		config: {
			baseUrl: baseUrl.replace(/\/+$/, ""),
			workspaceId,
			passcode: process.env.JARVIS_E2E_PASSCODE?.trim() || null,
			model: process.env.JARVIS_E2E_MODEL?.trim() || DEFAULT_LIVE_MODEL,
		},
	};
}

/** http(s)://host -> ws(s)://host/api/jarvis/live?workspaceId=… */
function buildLiveWsUrl(baseUrl: string, workspaceId: string): string {
	const url = new URL("/api/jarvis/live", baseUrl);
	url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
	url.searchParams.set("workspaceId", workspaceId);
	return url.toString();
}

// A faithful (minimal) Live `setup` matching gemini-live-protocol.buildSetupMessage:
// AUDIO modality, a voice, transcription, and the two board-read tools so the model
// has something to call. Function-declaration parameter types are UPPERCASE on Vertex.
function buildSetupPayload(model: string): Record<string, unknown> {
	return {
		setup: {
			model,
			generationConfig: {
				responseModalities: ["AUDIO"],
				speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Puck" } } },
			},
			systemInstruction: {
				parts: [
					{
						text:
							"You are Jarvis, a voice assistant for a Kanban board. You have tools to read the " +
							"board. When the user asks anything about their board, you MUST call a tool " +
							"(get_board_state or list_tasks) to find out — never guess or answer from memory.",
					},
				],
			},
			tools: [
				{
					functionDeclarations: [
						{
							name: "get_board_state",
							description:
								"Get a compact snapshot of every column and its tasks. Use this for 'what's on my board' questions.",
							parameters: { type: "OBJECT", properties: {} },
						},
						{
							name: "list_tasks",
							description: "List tasks across the board, returning their id, title, column, and status.",
							parameters: { type: "OBJECT", properties: {} },
						},
					],
				},
			],
			inputAudioTranscription: {},
			outputAudioTranscription: {},
			realtimeInputConfig: { automaticActivityDetection: {} },
		},
	};
}

const BOARD_QUERY = "How many tasks are on my board right now? Use your tools to check, then tell me.";

interface RoundTripResult {
	opened: boolean;
	setupCompleteDecoded: boolean;
	toolCalls: string[];
	toolResponseSent: boolean;
	sawBlobArtifact: boolean;
	closeCode: number | null;
	closeReason: string;
	error: string | null;
}

test("jarvis live round-trip: setup → setupComplete → toolCall (the three browser-only bugs)", async () => {
	const gate = resolveGate();
	test.skip(!gate.ok, gate.ok ? "" : gate.reason);
	if (!gate.ok) {
		return;
	}
	const { baseUrl, workspaceId, passcode, model } = gate.config;
	test.setTimeout(90_000);

	const browser = await chromium.launch({
		headless: true,
		// --no-sandbox equivalent (root/CI hosts) + fake media so getUserMedia and a
		// real WebRTC-less Live session work without a device or user gesture.
		chromiumSandbox: false,
		args: [
			"--use-fake-ui-for-media-stream",
			"--use-fake-device-for-media-stream",
			"--autoplay-policy=no-user-gesture-required",
		],
	});

	try {
		const context = await browser.newContext({ ignoreHTTPSErrors: true });

		// Authenticate when the server runs in remote (passcode) mode. context.request
		// shares the cookie jar with the browser context, so the kanban_session cookie
		// set here is sent on the same-origin WebSocket handshake below.
		if (passcode) {
			const verify = await context.request.post(`${baseUrl}/api/passcode/verify`, {
				headers: { "content-type": "application/json" },
				data: { passcode },
			});
			// 401 is a real failure (wrong passcode). A non-200/401 (e.g. 404) just means
			// the server isn't in remote mode, where the WS needs no cookie — proceed.
			expect(verify.status(), "passcode was rejected by /api/passcode/verify").not.toBe(401);
		}

		const page = await context.newPage();
		await page.goto(baseUrl, { waitUntil: "domcontentloaded" });

		const wsUrl = buildLiveWsUrl(baseUrl, workspaceId);
		const result = await page.evaluate(
			({ wsUrl, setup, query }): Promise<RoundTripResult> =>
				new Promise<RoundTripResult>((resolve) => {
					const result: RoundTripResult = {
						opened: false,
						setupCompleteDecoded: false,
						toolCalls: [],
						toolResponseSent: false,
						sawBlobArtifact: false,
						closeCode: null,
						closeReason: "",
						error: null,
					};
					let done = false;
					let settleTimer: ReturnType<typeof setTimeout> | null = null;
					const ws = new WebSocket(wsUrl);
					// The fix under test: without this, Vertex's binary frames arrive as
					// Blobs and String(data) becomes "[object Blob]" — losing setupComplete.
					ws.binaryType = "arraybuffer";

					const finish = () => {
						if (done) {
							return;
						}
						done = true;
						if (settleTimer) {
							clearTimeout(settleTimer);
						}
						try {
							ws.close();
						} catch {
							// already closing
						}
						resolve(result);
					};

					const overall = setTimeout(finish, 70_000);

					const handleText = (text: string) => {
						let msg: Record<string, unknown>;
						try {
							msg = JSON.parse(text) as Record<string, unknown>;
						} catch {
							return;
						}
						if ("setupComplete" in msg) {
							result.setupCompleteDecoded = true;
							ws.send(
								JSON.stringify({
									clientContent: { turns: [{ role: "user", parts: [{ text: query }] }], turnComplete: true },
								}),
							);
						}
						const toolCall = msg.toolCall as { functionCalls?: Array<{ name?: string }> } | undefined;
						if (toolCall?.functionCalls && Array.isArray(toolCall.functionCalls)) {
							const names = toolCall.functionCalls
								.map((call) => call.name)
								.filter((n): n is string => Boolean(n));
							result.toolCalls.push(...names);
							// Bug (c): reply WITHOUT an `id`. Vertex's FunctionResponse has no id
							// field and rejects the frame with close 1007. Correlation is by name.
							ws.send(
								JSON.stringify({
									toolResponse: {
										functionResponses: names.map((name) => ({
											name,
											response: { ok: true, count: 0, tasks: [] },
										})),
									},
								}),
							);
							result.toolResponseSent = true;
							// If the socket is still open after a settle window, Vertex accepted the
							// id-less response. A 1007 close inside the window is captured below.
							if (!settleTimer) {
								settleTimer = setTimeout(finish, 5_000);
							}
						}
					};

					ws.onopen = () => {
						result.opened = true;
						ws.send(JSON.stringify(setup));
					};
					ws.onmessage = (event: MessageEvent) => {
						const data = event.data;
						if (data instanceof Blob) {
							// Should never happen with binaryType="arraybuffer"; record it as the
							// exact symptom of bug (b) if it ever regresses.
							result.sawBlobArtifact = true;
							void data.text().then(handleText);
							return;
						}
						handleText(typeof data === "string" ? data : new TextDecoder().decode(data as ArrayBuffer));
					};
					ws.onerror = () => {
						result.error = result.error ?? "websocket error";
					};
					ws.onclose = (event: CloseEvent) => {
						result.closeCode = event.code;
						result.closeReason = event.reason;
						clearTimeout(overall);
						finish();
					};
				}),
			{ wsUrl, setup: buildSetupPayload(model), query: BOARD_QUERY },
		);

		// Bugs (a) + (b): the setup round-tripped and the binary setupComplete decoded.
		expect(result.opened, "the proxied Live socket should upgrade/open").toBe(true);
		expect(result.sawBlobArtifact, "binary frames must not surface as Blobs").toBe(false);
		expect(result.setupCompleteDecoded, "setupComplete must be received and decoded").toBe(true);
		// The full round-trip the bugs broke: the model emitted a tool call for the query.
		expect(result.toolCalls.length, "the board query should produce a toolCall").toBeGreaterThan(0);
		// Bug (c): an id-less tool response must NOT make Vertex close the session with 1007.
		expect(result.closeCode, "an id-less tool response must not be rejected with close 1007").not.toBe(1007);
	} finally {
		await browser.close();
	}
});
