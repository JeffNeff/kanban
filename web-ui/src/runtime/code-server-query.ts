// Browser-side TRPC helpers for the embedded code-server editor. These procedures
// are global (not workspace-scoped), so they use the unscoped client.

import type {
	RuntimeCodeServerOpenFileInput,
	RuntimeCodeServerOpenFileResult,
	RuntimeCodeServerSettings,
	RuntimeCodeServerSettingsUpdate,
	RuntimeCodeServerStatus,
} from "@runtime-trpc";
import { getRuntimeTrpcClient } from "@/runtime/trpc-client";

const client = () => getRuntimeTrpcClient(null);

export async function fetchCodeServerStatus(): Promise<RuntimeCodeServerStatus> {
	return await client().codeServer.getStatus.query();
}

export async function ensureCodeServer(): Promise<RuntimeCodeServerStatus> {
	return await client().codeServer.ensure.mutate();
}

export async function stopCodeServer(): Promise<void> {
	await client().codeServer.stop.mutate();
}

export async function openFileInCodeServer(
	input: RuntimeCodeServerOpenFileInput,
): Promise<RuntimeCodeServerOpenFileResult> {
	return await client().codeServer.openFile.mutate(input);
}

export async function fetchCodeServerSettings(): Promise<RuntimeCodeServerSettings> {
	return await client().codeServer.getSettings.query();
}

export async function saveCodeServerSettings(
	updates: RuntimeCodeServerSettingsUpdate,
): Promise<RuntimeCodeServerSettings> {
	return await client().codeServer.saveSettings.mutate(updates);
}
