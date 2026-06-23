import { afterEach, describe, expect, it } from "vitest";

import {
	createClineMcpRuntimeService,
	handleClineMcpOauthCallback,
	startOauthCallbackListener,
} from "../../../src/cline-sdk/cline-mcp-runtime-service";
import type { ClineMcpSettingsService } from "../../../src/cline-sdk/cline-mcp-settings-service";
import type { SdkMcpManager, SdkMcpServerRegistration, SdkMcpTool } from "../../../src/cline-sdk/sdk-provider-boundary";
import type { RuntimeClineMcpServer } from "../../../src/core/api-contract";
import { setKanbanRuntimePort } from "../../../src/core/runtime-endpoint";

describe("cline-mcp-runtime-service OAuth callback handling", () => {
	const originalRuntimePort = process.env.KANBAN_RUNTIME_PORT;

	afterEach(() => {
		if (originalRuntimePort) {
			setKanbanRuntimePort(Number(originalRuntimePort));
		} else {
			setKanbanRuntimePort(3484);
			delete process.env.KANBAN_RUNTIME_PORT;
		}
	});

	it("resolves a pending callback session through the main runtime callback URL", async () => {
		setKanbanRuntimePort(4010);
		const session = await startOauthCallbackListener(1000);

		try {
			const callbackUrl = new URL(session.redirectUrl);
			callbackUrl.searchParams.set("code", "auth-code-123");

			const response = await handleClineMcpOauthCallback(callbackUrl);
			expect(response).toEqual({
				statusCode: 200,
				body: "<html><body><h1>Authorization complete</h1><p>You can close this tab and return to Cline.</p></body></html>",
			});
			await expect(session.awaitAuthorizationCode()).resolves.toBe("auth-code-123");
		} finally {
			await session.close();
		}
	});

	it("returns the same success response when the callback URL is loaded twice", async () => {
		const session = await startOauthCallbackListener(1000);

		try {
			const callbackUrl = new URL(session.redirectUrl);
			callbackUrl.searchParams.set("code", "auth-code-456");

			const firstResponse = await handleClineMcpOauthCallback(callbackUrl);
			const secondResponse = await handleClineMcpOauthCallback(callbackUrl);

			expect(firstResponse).toEqual({
				statusCode: 200,
				body: "<html><body><h1>Authorization complete</h1><p>You can close this tab and return to Cline.</p></body></html>",
			});
			expect(secondResponse).toEqual(firstResponse);
			await expect(session.awaitAuthorizationCode()).resolves.toBe("auth-code-456");
		} finally {
			await session.close();
		}
	});

	it("returns the same failure response when the callback URL is loaded twice without a code", async () => {
		const session = await startOauthCallbackListener(1000);

		try {
			const callbackUrl = new URL(session.redirectUrl);

			const firstResponse = await handleClineMcpOauthCallback(callbackUrl);
			const secondResponse = await handleClineMcpOauthCallback(callbackUrl);

			expect(firstResponse).toEqual({
				statusCode: 400,
				body: "<html><body><h1>Missing authorization code</h1><p>You can close this tab.</p></body></html>",
			});
			expect(secondResponse).toEqual(firstResponse);
			await expect(session.awaitAuthorizationCode()).rejects.toThrow(
				"OAuth callback did not include an authorization code.",
			);
		} finally {
			await session.close();
		}
	});
});

interface Deferred<T> {
	promise: Promise<T>;
	resolve: (value: T) => void;
	reject: (error: unknown) => void;
}

function createDeferred<T = void>(): Deferred<T> {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => {
		setTimeout(resolve, ms);
	});
}

// Drain pending microtasks without advancing the event loop's timers. One
// setTimeout(0) hop is enough to let an already-settled promise chain run to its
// next genuine async suspension point.
function flushMicrotasks(): Promise<void> {
	return delay(0);
}

interface FakeManagerOptions {
	registerServer?: (registration: SdkMcpServerRegistration) => Promise<void>;
	dispose?: () => Promise<void>;
}

interface FakeManagerHandle {
	manager: SdkMcpManager;
	state: { registerCount: number; disposeCount: number };
}

function createFakeManager(options: FakeManagerOptions = {}): FakeManagerHandle {
	const state = { registerCount: 0, disposeCount: 0 };
	const manager: SdkMcpManager = {
		async registerServer(registration) {
			state.registerCount += 1;
			if (options.registerServer) {
				await options.registerServer(registration);
			}
		},
		listServers: () => [],
		listTools: async () => [],
		callTool: async () => ({}),
		async dispose() {
			state.disposeCount += 1;
			if (options.dispose) {
				await options.dispose();
			}
		},
	};
	return { manager, state };
}

function createFakeSettingsService(servers: RuntimeClineMcpServer[]): ClineMcpSettingsService {
	const response = { path: "/tmp/fake-mcp-settings.json", servers };
	return {
		loadSettings: () => response,
		saveSettings: async () => response,
	};
}

function createStdioServer(name: string): RuntimeClineMcpServer {
	return { name, disabled: false, type: "stdio", command: "noop" };
}

describe("cline-mcp-runtime-service pooled manager lifecycle", () => {
	function createPooledService(input: {
		managerConfigs: FakeManagerOptions[];
		createTools?: () => Promise<SdkMcpTool[]>;
		poolIdleTtlMs: number;
	}) {
		const created: FakeManagerHandle[] = [];
		const queue = [...input.managerConfigs];
		const service = createClineMcpRuntimeService({
			settingsService: createFakeSettingsService([createStdioServer("alpha")]),
			createManager: () => {
				const handle = createFakeManager(queue.shift() ?? {});
				created.push(handle);
				return handle.manager;
			},
			createTools: input.createTools ?? (async () => []),
			poolIdleTtlMs: input.poolIdleTtlMs,
		});
		return { service, created };
	}

	it("disposes the failed manager and clears the pool so a retry builds a fresh one", async () => {
		const { service, created } = createPooledService({
			managerConfigs: [
				{
					registerServer: async () => {
						throw new Error("register failed");
					},
				},
				{},
			],
			poolIdleTtlMs: 20,
		});

		await expect(service.createToolBundle()).rejects.toThrow("register failed");
		expect(created).toHaveLength(1);
		// The failed build must not leave its manager (and subprocesses) orphaned.
		expect(created[0]?.state.disposeCount).toBe(1);

		// The poisoned entry was evicted, so the next acquire builds a new manager.
		const bundle = await service.createToolBundle();
		expect(created).toHaveLength(2);
		expect(bundle.tools).toEqual([]);

		await bundle.dispose();
		await service.dispose();
	});

	it("does not dispose a replacement pool entry when a failed bundle's concurrent leaseholders release", async () => {
		const registerFailure = createDeferred();
		const disposeGate = createDeferred();
		const { service, created } = createPooledService({
			managerConfigs: [
				{
					registerServer: async () => {
						await registerFailure.promise;
					},
					// Hold the failed manager's disposal open so the bundle rejection is
					// delayed until after the replacement entry is installed below.
					dispose: async () => {
						await disposeGate.promise;
					},
				},
				{},
			],
			poolIdleTtlMs: 10,
		});

		// Two leaseholders share the first manager's still-pending build (refCount 2).
		const bundleA = service.createToolBundle();
		const bundleB = service.createToolBundle();
		bundleA.catch(() => undefined);
		bundleB.catch(() => undefined);
		expect(created).toHaveLength(1);

		// Fail the build: the catch handler deletes the entry from the pool, then
		// suspends on the (gated) dispose, so A and B have not yet released.
		registerFailure.reject(new Error("register failed"));
		await flushMicrotasks();

		// A fresh acquire installs a *different* manager under the same key.
		const bundleC = await service.createToolBundle();
		expect(created).toHaveLength(2);

		// Releasing the failed entry's dispose finally rejects A and B and fires
		// their releases — which must not touch the live replacement entry.
		disposeGate.resolve();
		await expect(bundleA).rejects.toThrow("register failed");
		await expect(bundleB).rejects.toThrow("register failed");

		// Past the idle TTL the replacement manager is still leased by C, so the
		// stale releases must not have scheduled its disposal.
		await delay(40);
		expect(created[1]?.state.disposeCount).toBe(0);

		// C's own release still idle-disposes it normally.
		await bundleC.dispose();
		await delay(40);
		expect(created[1]?.state.disposeCount).toBe(1);

		await service.dispose();
	});

	it("idle-reaps a pooled manager only after the last lease is released and the TTL elapses", async () => {
		const { service, created } = createPooledService({
			managerConfigs: [{}],
			poolIdleTtlMs: 30,
		});

		const bundle1 = await service.createToolBundle();
		const bundle2 = await service.createToolBundle();
		// Identical configs share a single refcounted manager.
		expect(created).toHaveLength(1);

		await bundle1.dispose();
		await delay(60);
		// Still leased by bundle2 — no idle timer should have been armed.
		expect(created[0]?.state.disposeCount).toBe(0);

		await bundle2.dispose();
		// Released, but the idle grace period has not elapsed yet.
		expect(created[0]?.state.disposeCount).toBe(0);
		await delay(60);
		expect(created[0]?.state.disposeCount).toBe(1);

		// After eviction the next acquire spins up a fresh manager.
		const bundle3 = await service.createToolBundle();
		expect(created).toHaveLength(2);
		await bundle3.dispose();
		await service.dispose();
	});

	it("keeps a per-server tool-load failure as a warning without failing or disposing the pool", async () => {
		const { service, created } = createPooledService({
			managerConfigs: [{}],
			createTools: async () => {
				throw new Error("listTools exploded");
			},
			poolIdleTtlMs: 30,
		});

		const bundle = await service.createToolBundle();
		expect(bundle.tools).toEqual([]);
		expect(bundle.warnings).toHaveLength(1);
		expect(bundle.warnings[0]).toContain("listTools exploded");
		// A recoverable per-server failure must not tear down the shared manager.
		expect(created[0]?.state.disposeCount).toBe(0);

		await bundle.dispose();
		await service.dispose();
	});
});
