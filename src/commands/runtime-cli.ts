// Shared plumbing for CLI commands that talk to the Kanban runtime over tRPC.
//
// Every `kanban` CLI sub-command that mutates or reads board/session state goes
// through the local runtime server: it resolves the workspace, builds a
// workspace-scoped tRPC client (whose fetch automatically attaches the internal
// CLI auth bearer token via `getRuntimeFetch`), and prints a JSON result. These
// helpers are extracted here so command files (`task.ts`, `agent.ts`, …) share
// one implementation instead of each re-deriving the client + workspace wiring.

import { createTRPCProxyClient, httpBatchLink } from "@trpc/client";

import { buildKanbanRuntimeUrl, getKanbanRuntimeOrigin, getRuntimeFetch } from "../core/runtime-endpoint";
import { resolveProjectInputPath } from "../projects/project-path";
import { loadWorkspaceContext } from "../state/workspace-state";
import type { RuntimeAppRouter } from "../trpc/app-router";

export type JsonRecord = Record<string, unknown>;

export function toErrorMessage(error: unknown): string {
	if (error instanceof Error && error.message.trim().length > 0) {
		return error.message;
	}
	return String(error);
}

export function printJson(payload: unknown): void {
	process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
}

// Run a CLI handler that resolves to a JSON record, printing the result or a
// uniform `{ ok: false, error }` payload (with a non-zero exit) on failure.
export async function runJsonCommand(handler: () => Promise<JsonRecord>): Promise<void> {
	try {
		printJson(await handler());
	} catch (error) {
		printJson({
			ok: false,
			error: `Kanban command failed at ${getKanbanRuntimeOrigin()}: ${toErrorMessage(error)}`,
		});
		process.exitCode = 1;
	}
}

export type RuntimeTrpcClient = ReturnType<typeof createRuntimeTrpcClient>;

export function createRuntimeTrpcClient(workspaceId: string | null) {
	return createTRPCProxyClient<RuntimeAppRouter>({
		links: [
			httpBatchLink({
				url: buildKanbanRuntimeUrl("/api/trpc"),
				headers: () => (workspaceId ? { "x-kanban-workspace-id": workspaceId } : {}),
				fetch: async (url, options) => {
					const runtimeFetch = await getRuntimeFetch();
					return runtimeFetch(url, options);
				},
			}),
		],
	});
}

export async function resolveRuntimeWorkspace(
	projectPath: string | undefined,
	cwd: string,
	options: { autoCreateIfMissing?: boolean } = {},
) {
	const normalizedProjectPath = (projectPath ?? "").trim();
	const resolvedPath = normalizedProjectPath ? resolveProjectInputPath(normalizedProjectPath, cwd) : cwd;
	return await loadWorkspaceContext(resolvedPath, {
		autoCreateIfMissing: options.autoCreateIfMissing ?? true,
	});
}
