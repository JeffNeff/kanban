// Backend WebSocket proxy for the Jarvis voice mode (primary provider: Gemini
// Live on Vertex AI). The browser cannot open the Vertex Live socket directly —
// it requires an OAuth2 Bearer header that a browser `WebSocket` cannot set, and
// the service-account-derived token is broadly scoped and must never reach the
// client. So we terminate the browser socket here, mint the short-lived Vertex
// token server-side, open the upstream Live socket with the Bearer header, and
// relay frames both ways.
//
// The upgrade/auth gating mirrors `src/terminal/ws-server.ts`: same host/CORS
// gate (`handleSocketUpgrade`), the same remote-mode passcode validator, and the
// same per-workspace scoping via the `workspaceId` query param. The realtime
// session is additionally gated on `jarvisEnabled` and the `gemini-live`
// provider (the secondary `openai-realtime` path is browser-direct WebRTC and
// never touches this proxy).
import type { IncomingMessage, Server } from "node:http";
import type { Socket } from "node:net";

import type { RawData } from "ws";
import { WebSocket, WebSocketServer } from "ws";

import type { RuntimeConfigState } from "../config/runtime-config";
import { getKanbanRuntimeOrigin } from "../core/runtime-endpoint";
import { handleSocketUpgrade } from "../server/middleware";
import { startWebSocketHeartbeat } from "../server/ws-heartbeat";
import type { JarvisCredentialService } from "./jarvis-credential-service";
import type { JarvisRealtimeService } from "./jarvis-realtime-service";
import {
	buildVertexLiveWebSocketUrl,
	resolveVertexRegion,
	rewriteSetupModelToResourcePath,
} from "./jarvis-vertex-live";

/** Path the browser opens for a proxied Gemini Live session. */
export const JARVIS_LIVE_WS_PATH = "/api/jarvis/live";

/** Minimal workspace scope the proxy needs to load config and mint a token. */
export interface JarvisLiveWorkspaceScope {
	workspaceId: string;
	workspacePath: string;
}

interface UpgradeRequest extends IncomingMessage {
	__kanbanUpgradeHandled?: boolean;
}

export interface CreateJarvisLiveProxyBridgeRequest {
	server: Server;
	isJarvisLiveWebSocketPath: (pathname: string) => boolean;
	resolveWorkspaceScope: (workspaceId: string) => Promise<JarvisLiveWorkspaceScope | null>;
	loadRuntimeConfig: (scope: JarvisLiveWorkspaceScope) => Promise<RuntimeConfigState>;
	realtimeService: JarvisRealtimeService;
	credentialService: JarvisCredentialService;
	/** Remote-mode passcode validator (same shape as the terminal bridge). */
	validateUpgradeSession?: (cookieHeader: string | undefined) => boolean;
	/** Seam over the upstream Vertex Live socket so the relay is testable. */
	createUpstreamSocket?: (url: string, headers: Record<string, string>) => WebSocket;
	warn?: (message: string) => void;
}

export interface JarvisLiveProxyBridge {
	close: () => Promise<void>;
}

interface JarvisLiveConnectionContext {
	scope: JarvisLiveWorkspaceScope;
	config: RuntimeConfigState;
}

// A browser frame queued before the upstream socket is OPEN. Text frames carry
// the `setup` model rewrite when flushed; binary audio frames forward verbatim.
// Both kinds are retained so the original send order is preserved on flush.
type PendingClientFrame = { binary: false; text: string } | { binary: true; data: RawData };

// Guard against an unbounded relay buffer if one side stalls: once a socket's
// queued bytes cross this mark we tear the session down rather than grow memory
// without limit. Live audio is real-time, so a persistently backed-up peer is
// already a failed session.
const RELAY_BUFFER_HIGH_WATER_MARK_BYTES = 8 * 1024 * 1024;

function rejectUpgrade(socket: Socket, statusCode: number, reason: string): void {
	try {
		socket.write(`HTTP/1.1 ${statusCode} ${reason}\r\nConnection: close\r\n\r\n`);
		socket.destroy();
	} catch {
		// The socket may already be gone; nothing to clean up.
	}
}

function isSocketOverHighWaterMark(ws: WebSocket): boolean {
	return ws.bufferedAmount >= RELAY_BUFFER_HIGH_WATER_MARK_BYTES;
}

// A WebSocket close reason must fit in 123 UTF-8 bytes (RFC 6455). `ws` throws a
// RangeError on an oversized reason — and closeBoth swallows that, which would
// leak an open socket — so every reason we compose is clamped to the limit.
const CLOSE_REASON_MAX_BYTES = 123;

function clampCloseReason(reason: string): string {
	if (Buffer.byteLength(reason, "utf8") <= CLOSE_REASON_MAX_BYTES) {
		return reason;
	}
	let truncated = reason;
	while (truncated.length > 0 && Buffer.byteLength(`${truncated}…`, "utf8") > CLOSE_REASON_MAX_BYTES) {
		truncated = truncated.slice(0, -1);
	}
	return `${truncated}…`;
}

// Vertex signals permission / model / region problems by closing the Live socket
// with code 1008 (policy violation) or a reason that names the model — the
// generic "Upstream connection error" hides that. Relay the upstream close
// reason plus a hint so the browser can show something actionable. The hint is
// only appended for the permission/model/region class of closes; ordinary closes
// just forward their reason.
function describeUpstreamClose(code: number, rawReason: string): string {
	const reason = rawReason.trim();
	const looksLikePermissionOrModel =
		code === 1008 || /permission|denied|not\s*found|unknown|unsupported|model|region|location|quota/i.test(reason);
	if (looksLikePermissionOrModel) {
		const detail = reason.length > 0 ? reason : `Vertex closed the session (code ${code})`;
		return clampCloseReason(`Vertex: ${detail} — the model may not be enabled in this project/region.`);
	}
	return clampCloseReason(reason.length > 0 ? `Vertex closed the session: ${reason}` : "Upstream closed");
}

export function createJarvisLiveProxyBridge({
	server,
	isJarvisLiveWebSocketPath,
	resolveWorkspaceScope,
	loadRuntimeConfig,
	realtimeService,
	credentialService,
	validateUpgradeSession,
	createUpstreamSocket,
	warn,
}: CreateJarvisLiveProxyBridgeRequest): JarvisLiveProxyBridge {
	const jarvisServer = new WebSocketServer({ noServer: true });
	const stopHeartbeat = startWebSocketHeartbeat([jarvisServer]);
	const openUpstreamSocket = createUpstreamSocket ?? ((url, headers) => new WebSocket(url, { headers }));

	const handleUpgrade = async (request: IncomingMessage, socket: Socket, head: Buffer): Promise<void> => {
		try {
			socket.setNoDelay(true);
			const upgradeRequest = request as UpgradeRequest;
			const url = new URL(request.url ?? "/", getKanbanRuntimeOrigin());
			if (!isJarvisLiveWebSocketPath(url.pathname)) {
				return;
			}
			if (handleSocketUpgrade(request, socket).end) {
				return;
			}
			if (validateUpgradeSession !== undefined && !validateUpgradeSession(request.headers.cookie)) {
				rejectUpgrade(socket, 401, "Unauthorized");
				return;
			}
			upgradeRequest.__kanbanUpgradeHandled = true;

			const workspaceId = url.searchParams.get("workspaceId")?.trim();
			if (!workspaceId) {
				rejectUpgrade(socket, 400, "Missing workspaceId");
				return;
			}
			const scope = await resolveWorkspaceScope(workspaceId);
			if (!scope) {
				rejectUpgrade(socket, 404, "Unknown workspace");
				return;
			}
			const config = await loadRuntimeConfig(scope);
			if (!config.jarvisEnabled) {
				rejectUpgrade(socket, 403, "Jarvis voice mode is disabled");
				return;
			}
			if (config.jarvisRealtimeProvider !== "gemini-live") {
				rejectUpgrade(socket, 409, "Live proxy serves the gemini-live provider only");
				return;
			}
			jarvisServer.handleUpgrade(request, socket, head, (ws) => {
				jarvisServer.emit("connection", ws, { scope, config } satisfies JarvisLiveConnectionContext);
			});
		} catch (error) {
			warn?.(`Jarvis live upgrade failed: ${error instanceof Error ? error.message : String(error)}`);
			try {
				socket.destroy();
			} catch {
				// Ignore destroy errors during a failed upgrade.
			}
		}
	};

	server.on("upgrade", (request, socket, head) => {
		void handleUpgrade(request, socket as Socket, head);
	});

	const bridgeBrowserToVertex = async (
		browserSocket: WebSocket,
		scope: JarvisLiveWorkspaceScope,
		config: RuntimeConfigState,
	): Promise<void> => {
		// Frames the browser sends before the upstream socket is OPEN are queued and
		// flushed on upstream open. The client emits its `setup` frame the instant
		// the socket opens — which lands while we are still awaiting the project id
		// and token mint below — and the `ws` library does NOT buffer messages
		// received before a "message" listener exists. So the browser listeners are
		// attached SYNCHRONOUSLY at the top of this function, before the first
		// await; only the mint/upstream-open work is async.
		const pendingClientFrames: PendingClientFrame[] = [];
		let upstream: WebSocket | null = null;
		let closed = false;
		let setupForwarded = false;

		const closeBoth = (code: number, reason: string) => {
			if (closed) {
				return;
			}
			closed = true;
			try {
				browserSocket.close(code, reason);
			} catch {
				// Already closing.
			}
			try {
				upstream?.close(code, reason);
			} catch {
				// Already closing.
			}
		};

		// Region precedence: the per-install jarvisVertexRegion config value first,
		// then JARVIS_VERTEX_REGION env, then the us-central1 default.
		const region = resolveVertexRegion(config.jarvisVertexRegion);
		let projectId: string;

		// The browser sends the bare configured model id in `setup.model`; rewrite
		// it to the Vertex resource path (project + region stay server-side) before
		// the first frame reaches upstream. Later frames forward untouched. This is
		// only ever invoked while forwarding to an OPEN upstream, by which point the
		// project id has been resolved.
		const toUpstreamFrame = (text: string): string => {
			if (setupForwarded) {
				return text;
			}
			setupForwarded = true;
			return rewriteSetupModelToResourcePath(text, { projectId, region });
		};

		const forwardOrQueueClientFrame = (data: RawData, isBinary: boolean) => {
			// Live frames are JSON text (audio is base64 inside JSON). A binary frame
			// is unexpected; forward it verbatim to stay transparent. Until upstream
			// is OPEN, both kinds are queued so the first frames are never dropped.
			if (isBinary) {
				if (!upstream || upstream.readyState === upstream.CONNECTING) {
					pendingClientFrames.push({ binary: true, data });
					return;
				}
				if (upstream.readyState === upstream.OPEN && !isSocketOverHighWaterMark(upstream)) {
					upstream.send(data, { binary: true });
				}
				return;
			}
			const text = Array.isArray(data) ? Buffer.concat(data).toString("utf8") : data.toString("utf8");
			if (!upstream || upstream.readyState === upstream.CONNECTING) {
				pendingClientFrames.push({ binary: false, text });
				return;
			}
			if (upstream.readyState === upstream.OPEN && !isSocketOverHighWaterMark(upstream)) {
				upstream.send(toUpstreamFrame(text));
			}
		};

		// Attach the browser listeners before any await: early frames must reach the
		// pending queue (flushed on upstream open) rather than be dropped.
		browserSocket.on("message", forwardOrQueueClientFrame);

		browserSocket.on("close", (code, reason) => {
			closeBoth(code && code >= 1000 && code <= 4999 ? code : 1000, reason.toString() || "Browser closed");
		});

		browserSocket.on("error", (error) => {
			warn?.(`Jarvis live client error: ${error instanceof Error ? error.message : String(error)}`);
			closeBoth(1011, "Client connection error");
		});

		try {
			const resolvedProjectId = await credentialService.getProjectId();
			if (!resolvedProjectId) {
				closeBoth(1011, "Vertex project id is not configured");
				return;
			}
			projectId = resolvedProjectId;
		} catch (error) {
			warn?.(`Jarvis live project resolution failed: ${error instanceof Error ? error.message : String(error)}`);
			closeBoth(1011, "Vertex project id is unavailable");
			return;
		}

		// Mint the short-lived Vertex OAuth token server-side. This reuses the
		// realtime service (rate limit + ADC token mint); the token is consumed
		// only here and never serialized back to the browser.
		const mintResult = await realtimeService.mintRealtimeToken({
			workspaceId: scope.workspaceId,
			config: {
				jarvisEnabled: config.jarvisEnabled,
				provider: config.jarvisRealtimeProvider,
				model: config.jarvisRealtimeModel,
				voice: config.jarvisVoice,
			},
		});
		if (!mintResult.ok) {
			closeBoth(1011, mintResult.error);
			return;
		}

		// If the browser already gave up while we were minting, abort.
		if (browserSocket.readyState === browserSocket.CLOSING || browserSocket.readyState === browserSocket.CLOSED) {
			closeBoth(1000, "Browser closed before upstream connected");
			return;
		}

		upstream = openUpstreamSocket(buildVertexLiveWebSocketUrl(region), {
			Authorization: `Bearer ${mintResult.token}`,
		});

		upstream.on("open", () => {
			if (!upstream) {
				return;
			}
			for (const frame of pendingClientFrames) {
				if (upstream.readyState !== upstream.OPEN) {
					break;
				}
				if (frame.binary) {
					upstream.send(frame.data, { binary: true });
				} else {
					upstream.send(toUpstreamFrame(frame.text));
				}
			}
			pendingClientFrames.length = 0;
		});

		upstream.on("message", (data: RawData, isBinary: boolean) => {
			if (browserSocket.readyState !== browserSocket.OPEN) {
				return;
			}
			if (isSocketOverHighWaterMark(browserSocket)) {
				closeBoth(1011, "Client fell too far behind the model audio stream");
				return;
			}
			browserSocket.send(data, { binary: isBinary });
		});

		upstream.on("close", (code, reason) => {
			// Forward the upstream close reason (with a permission/model/region hint
			// when the close looks like one) so the browser sees more than a generic
			// "upstream closed". The relayed code is clamped to a valid range.
			closeBoth(code && code >= 1000 && code <= 4999 ? code : 1011, describeUpstreamClose(code, reason.toString()));
		});

		upstream.on("error", (error) => {
			const message = error instanceof Error ? error.message : String(error);
			warn?.(`Jarvis live upstream error: ${message}`);
			closeBoth(
				1011,
				clampCloseReason(
					`Vertex connection failed: ${message} — the model may not be enabled in this project/region.`,
				),
			);
		});
	};

	jarvisServer.on("connection", (browserSocket: WebSocket, rawContext: unknown) => {
		const { scope, config } = rawContext as JarvisLiveConnectionContext;
		void bridgeBrowserToVertex(browserSocket, scope, config);
	});

	return {
		close: async () => {
			stopHeartbeat();
			for (const client of jarvisServer.clients) {
				try {
					client.terminate();
				} catch {
					// Ignore termination errors during shutdown.
				}
			}
			await new Promise<void>((resolveClose) => {
				jarvisServer.close(() => {
					resolveClose();
				});
			});
		},
	};
}
