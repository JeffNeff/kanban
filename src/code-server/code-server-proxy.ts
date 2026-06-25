// Reverse-proxies the embedded code-server through the Kanban server so the
// browser reaches it same-origin at /api/code-server (inheriting Kanban's TLS,
// host allowlist, and passcode session). The prefix is stripped before forwarding
// because code-server expects to live at the root and uses relative asset URLs.
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import type { Socket } from "node:net";
import httpProxy from "http-proxy";
import { getKanbanRuntimeOrigin } from "../core/runtime-endpoint";
import { handleSocketUpgrade } from "../server/middleware";
import type { CodeServerManager } from "./code-server-manager";

export const CODE_SERVER_PROXY_PREFIX = "/api/code-server";

interface UpgradeRequest extends IncomingMessage {
	__kanbanUpgradeHandled?: boolean;
}

export interface CreateCodeServerProxyBridgeOptions {
	server: Server;
	manager: CodeServerManager;
	validateUpgradeSession?: (cookieHeader: string | undefined) => boolean;
	warn?: (message: string) => void;
}

export interface CodeServerProxyBridge {
	// Called from the runtime requestHandler once a request has been routed to the
	// /api/code-server prefix (and passcode-gated).
	handleHttpRequest(req: IncomingMessage, res: ServerResponse): void;
	close(): Promise<void>;
}

// Rewrites /api/code-server[/...] → /[...] (root), preserving the query string.
export function stripProxyPrefix(url: string | undefined): string {
	const raw = url ?? "/";
	if (raw === CODE_SERVER_PROXY_PREFIX) {
		return "/";
	}
	if (raw.startsWith(`${CODE_SERVER_PROXY_PREFIX}/`)) {
		return raw.slice(CODE_SERVER_PROXY_PREFIX.length);
	}
	if (raw.startsWith(`${CODE_SERVER_PROXY_PREFIX}?`)) {
		return `/${raw.slice(CODE_SERVER_PROXY_PREFIX.length)}`;
	}
	return raw;
}

function matchesProxyPath(pathname: string): boolean {
	return pathname === CODE_SERVER_PROXY_PREFIX || pathname.startsWith(`${CODE_SERVER_PROXY_PREFIX}/`);
}

export function createCodeServerProxyBridge(options: CreateCodeServerProxyBridgeOptions): CodeServerProxyBridge {
	const { server, manager } = options;
	const warn = options.warn ?? (() => {});
	const proxy = httpProxy.createProxyServer({ ws: true, changeOrigin: false, xfwd: true });

	proxy.on("error", (proxyError, _req, target) => {
		warn(`code-server proxy error: ${proxyError.message}`);
		if (target && "writeHead" in target) {
			const res = target as ServerResponse;
			if (!res.headersSent) {
				try {
					res.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
				} catch {
					// headers already flushed
				}
			}
			try {
				res.end('{"error":"code-server proxy error"}');
			} catch {
				// best effort
			}
			return;
		}
		if (target && "destroy" in target) {
			try {
				(target as Socket).destroy();
			} catch {
				// best effort
			}
		}
	});

	const handleHttpRequest = (req: IncomingMessage, res: ServerResponse): void => {
		const targetUrl = manager.getProxyTarget();
		if (!targetUrl) {
			res.writeHead(503, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
			res.end('{"error":"code-server is not running"}');
			return;
		}
		req.url = stripProxyPrefix(req.url);
		proxy.web(req, res, { target: targetUrl });
	};

	const handleUpgrade = (request: UpgradeRequest, socket: Socket, head: Buffer): void => {
		if (request.__kanbanUpgradeHandled) {
			return;
		}
		let requestUrl: URL;
		try {
			requestUrl = new URL(request.url ?? "/", getKanbanRuntimeOrigin());
		} catch {
			return;
		}
		if (!matchesProxyPath(requestUrl.pathname)) {
			return;
		}
		if (handleSocketUpgrade(request, socket).end) {
			return;
		}
		if (options.validateUpgradeSession !== undefined && !options.validateUpgradeSession(request.headers.cookie)) {
			socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
			socket.destroy();
			return;
		}
		const targetUrl = manager.getProxyTarget();
		if (!targetUrl) {
			socket.write("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
			socket.destroy();
			return;
		}
		request.__kanbanUpgradeHandled = true;
		request.url = stripProxyPrefix(request.url);
		proxy.ws(request, socket, head, { target: targetUrl });
	};

	server.on("upgrade", (request, socket, head) => {
		handleUpgrade(request as UpgradeRequest, socket as Socket, head);
	});

	return {
		handleHttpRequest,
		close: async () => {
			proxy.close();
		},
	};
}
