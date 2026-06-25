// Owns the Jarvis voice-mode settings state machine inside the settings dialog.
// Mirrors use-runtime-settings-cline-controller.ts: it seeds drafts from the
// runtime config, tracks unsaved changes, and persists via the shared
// runtime.saveConfig mutation so the settings section can stay presentation-only.
//
// Jarvis settings are non-secret except the two realtime credentials, which are
// write-only: they are sent to the backend credential service and blanked
// locally after save. The primary gemini-live provider takes a pasted Vertex
// service-account JSON; the secondary openai-realtime provider takes an API key.
// Neither is ever echoed back — only the `jarvisCredentialConfigured` boolean
// reflects whether the active provider's credential is stored.
import { type Dispatch, type SetStateAction, useCallback, useEffect, useMemo, useState } from "react";
import {
	getJarvisDefaultModel,
	getJarvisDefaultVoice,
	getJarvisModelOptions,
	getJarvisVoiceOptions,
	type JarvisChoiceOption,
} from "@/components/shared/jarvis-options";
import { saveRuntimeConfig } from "@/runtime/runtime-config-query";
import type { RuntimeConfigResponse, RuntimeJarvisRealtimeProvider } from "@/runtime/types";

interface UseRuntimeSettingsJarvisControllerOptions {
	open: boolean;
	workspaceId: string | null;
	config: RuntimeConfigResponse | null;
}

interface SaveResult {
	ok: boolean;
	message?: string;
}

export interface UseRuntimeSettingsJarvisControllerResult {
	enabled: boolean;
	setEnabled: Dispatch<SetStateAction<boolean>>;
	provider: RuntimeJarvisRealtimeProvider;
	setProvider: (provider: RuntimeJarvisRealtimeProvider) => void;
	model: string;
	setModel: Dispatch<SetStateAction<string>>;
	/** Vertex region for the primary gemini-live provider; "" means the server default. */
	region: string;
	setRegion: Dispatch<SetStateAction<string>>;
	voice: string;
	setVoice: Dispatch<SetStateAction<string>>;
	apiKey: string;
	setApiKey: Dispatch<SetStateAction<string>>;
	/** Write-only Vertex service-account JSON draft for the primary gemini-live provider. */
	vertexServiceAccountKey: string;
	setVertexServiceAccountKey: Dispatch<SetStateAction<string>>;
	proactiveEnabled: boolean;
	setProactiveEnabled: Dispatch<SetStateAction<boolean>>;
	allowDestructiveActions: boolean;
	setAllowDestructiveActions: Dispatch<SetStateAction<boolean>>;
	modelOptions: readonly JarvisChoiceOption[];
	voiceOptions: readonly JarvisChoiceOption[];
	/** Whether the active provider's credential is available server-side. */
	credentialConfigured: boolean;
	/** Provider the credential boolean was computed for, or null when no config is loaded. */
	credentialStatusProvider: RuntimeJarvisRealtimeProvider | null;
	hasUnsavedChanges: boolean;
	saveJarvisSettings: () => Promise<SaveResult>;
}

function resolveModel(config: RuntimeConfigResponse | null, provider: RuntimeJarvisRealtimeProvider): string {
	return config?.jarvisRealtimeModel?.trim() || getJarvisDefaultModel(provider);
}

function resolveVoice(config: RuntimeConfigResponse | null, provider: RuntimeJarvisRealtimeProvider): string {
	return config?.jarvisVoice?.trim() || getJarvisDefaultVoice(provider);
}

export function useRuntimeSettingsJarvisController(
	options: UseRuntimeSettingsJarvisControllerOptions,
): UseRuntimeSettingsJarvisControllerResult {
	const { open, workspaceId, config } = options;
	// After a successful save we hold the returned config so the baseline (and
	// the credential status) reflects the persisted values without waiting for
	// the parent query to refetch — mirrors the Cline controller's override.
	const [configOverride, setConfigOverride] = useState<RuntimeConfigResponse | null>(null);
	const effectiveConfig = configOverride ?? config;

	const [enabled, setEnabled] = useState(false);
	const [provider, setProviderState] = useState<RuntimeJarvisRealtimeProvider>("gemini-live");
	const [model, setModel] = useState("");
	const [region, setRegion] = useState("");
	const [voice, setVoice] = useState("");
	const [apiKey, setApiKey] = useState("");
	const [vertexServiceAccountKey, setVertexServiceAccountKey] = useState("");
	const [proactiveEnabled, setProactiveEnabled] = useState(false);
	// Destructive voice actions default ON (kill switch); see runtime-config defaults.
	const [allowDestructiveActions, setAllowDestructiveActions] = useState(true);

	const initialEnabled = effectiveConfig?.jarvisEnabled ?? false;
	const initialProvider = effectiveConfig?.jarvisRealtimeProvider ?? "gemini-live";
	const initialModel = resolveModel(effectiveConfig, initialProvider);
	const initialRegion = effectiveConfig?.jarvisVertexRegion ?? "";
	const initialVoice = resolveVoice(effectiveConfig, initialProvider);
	const initialProactiveEnabled = effectiveConfig?.jarvisProactiveEnabled ?? false;
	const initialAllowDestructiveActions = effectiveConfig?.jarvisAllowDestructiveActions ?? true;

	// Re-seed drafts from the fresh parent config whenever the dialog opens, and
	// drop any post-save override so a reopened dialog never shows stale values.
	useEffect(() => {
		if (!open) {
			return;
		}
		const nextProvider = config?.jarvisRealtimeProvider ?? "gemini-live";
		setEnabled(config?.jarvisEnabled ?? false);
		setProviderState(nextProvider);
		setModel(resolveModel(config, nextProvider));
		setRegion(config?.jarvisVertexRegion ?? "");
		setVoice(resolveVoice(config, nextProvider));
		setApiKey("");
		setVertexServiceAccountKey("");
		setProactiveEnabled(config?.jarvisProactiveEnabled ?? false);
		setAllowDestructiveActions(config?.jarvisAllowDestructiveActions ?? true);
		setConfigOverride(null);
	}, [
		open,
		config?.jarvisEnabled,
		config?.jarvisRealtimeProvider,
		config?.jarvisRealtimeModel,
		config?.jarvisVertexRegion,
		config?.jarvisVoice,
		config?.jarvisProactiveEnabled,
		config?.jarvisAllowDestructiveActions,
	]);

	// Switching provider resets model/voice (and the now-irrelevant write-only
	// credential drafts) to that provider's defaults, mirroring the Cline resets.
	const setProvider = useCallback((nextProvider: RuntimeJarvisRealtimeProvider) => {
		setProviderState((current) => {
			if (current === nextProvider) {
				return current;
			}
			setModel(getJarvisDefaultModel(nextProvider));
			setVoice(getJarvisDefaultVoice(nextProvider));
			setApiKey("");
			setVertexServiceAccountKey("");
			return nextProvider;
		});
	}, []);

	const modelOptions = useMemo(() => getJarvisModelOptions(provider), [provider]);
	const voiceOptions = useMemo(() => getJarvisVoiceOptions(provider), [provider]);

	const hasUnsavedChanges = useMemo(() => {
		if (!config) {
			return false;
		}
		if (enabled !== initialEnabled) {
			return true;
		}
		if (provider !== initialProvider) {
			return true;
		}
		if (model.trim() !== initialModel.trim()) {
			return true;
		}
		if (region.trim() !== initialRegion.trim()) {
			return true;
		}
		if (voice.trim() !== initialVoice.trim()) {
			return true;
		}
		if (proactiveEnabled !== initialProactiveEnabled) {
			return true;
		}
		if (allowDestructiveActions !== initialAllowDestructiveActions) {
			return true;
		}
		if (vertexServiceAccountKey.trim().length > 0) {
			return true;
		}
		return apiKey.trim().length > 0;
	}, [
		allowDestructiveActions,
		apiKey,
		vertexServiceAccountKey,
		config,
		enabled,
		initialAllowDestructiveActions,
		initialEnabled,
		initialModel,
		initialProactiveEnabled,
		initialProvider,
		initialRegion,
		initialVoice,
		model,
		proactiveEnabled,
		provider,
		region,
		voice,
	]);

	const saveJarvisSettings = useCallback(async (): Promise<SaveResult> => {
		const trimmedModel = model.trim() || getJarvisDefaultModel(provider);
		const trimmedVoice = voice.trim() || getJarvisDefaultVoice(provider);
		// Region is Vertex-only and optional; "" means "use the server default".
		const trimmedRegion = region.trim();
		// The write-only credentials are provider-scoped; only send a value when the
		// user actually entered one. API key → openai-realtime; SA JSON → gemini-live.
		const trimmedApiKey = provider === "openai-realtime" ? apiKey.trim() : "";
		const trimmedVertexKey = provider === "gemini-live" ? vertexServiceAccountKey.trim() : "";
		try {
			const saved = await saveRuntimeConfig(workspaceId, {
				jarvisEnabled: enabled,
				jarvisRealtimeProvider: provider,
				jarvisRealtimeModel: trimmedModel,
				jarvisVertexRegion: trimmedRegion,
				jarvisVoice: trimmedVoice,
				jarvisProactiveEnabled: proactiveEnabled,
				jarvisAllowDestructiveActions: allowDestructiveActions,
				...(trimmedApiKey.length > 0 ? { jarvisApiKey: trimmedApiKey } : {}),
				...(trimmedVertexKey.length > 0 ? { jarvisVertexServiceAccountKey: trimmedVertexKey } : {}),
			});
			setConfigOverride(saved);
			setModel(resolveModel(saved, saved.jarvisRealtimeProvider));
			setRegion(saved.jarvisVertexRegion ?? "");
			setVoice(resolveVoice(saved, saved.jarvisRealtimeProvider));
			setApiKey("");
			setVertexServiceAccountKey("");
			return { ok: true };
		} catch (error) {
			return { ok: false, message: error instanceof Error ? error.message : String(error) };
		}
	}, [
		allowDestructiveActions,
		apiKey,
		vertexServiceAccountKey,
		enabled,
		model,
		proactiveEnabled,
		provider,
		region,
		voice,
		workspaceId,
	]);

	return {
		enabled,
		setEnabled,
		provider,
		setProvider,
		model,
		setModel,
		region,
		setRegion,
		voice,
		setVoice,
		apiKey,
		setApiKey,
		vertexServiceAccountKey,
		setVertexServiceAccountKey,
		proactiveEnabled,
		setProactiveEnabled,
		allowDestructiveActions,
		setAllowDestructiveActions,
		modelOptions,
		voiceOptions,
		credentialConfigured: effectiveConfig?.jarvisCredentialConfigured ?? false,
		credentialStatusProvider: effectiveConfig?.jarvisRealtimeProvider ?? null,
		hasUnsavedChanges,
		saveJarvisSettings,
	};
}
