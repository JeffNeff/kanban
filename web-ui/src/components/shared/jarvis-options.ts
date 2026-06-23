// Static option lists for the Jarvis voice-mode settings tab.
//
// Gemini Live on Vertex AI is the primary, backend-proxied provider (no
// user-entered API key — the credential is a Google service account resolved
// server-side). OpenAI Realtime is the secondary provider behind the same
// seam and is the only branch that uses the masked, write-only API-key field.
//
// Model ids and voice names were verified against current Google Vertex AI /
// OpenAI Realtime docs at implementation time (see the plan note about not
// trusting hardcoded ids). The realtime connection layer is a separate task;
// these lists only drive the settings dropdowns.
import type { RuntimeJarvisRealtimeProvider } from "@/runtime/types";

export interface JarvisProviderOption {
	value: RuntimeJarvisRealtimeProvider;
	label: string;
	description: string;
}

export interface JarvisChoiceOption {
	value: string;
	label: string;
}

/** Display label for the Vertex service-account project shown in the credential status row. */
export const JARVIS_VERTEX_PROJECT_LABEL = "bermuda-office";

export const JARVIS_PROVIDER_OPTIONS: readonly JarvisProviderOption[] = [
	{
		value: "gemini-live",
		label: "Gemini Live (Vertex AI)",
		description: `Backend-proxied Gemini Live on Vertex AI (project ${JARVIS_VERTEX_PROJECT_LABEL}). No API key — the service-account credential is resolved server-side.`,
	},
	{
		value: "openai-realtime",
		label: "OpenAI Realtime",
		description: "Secondary speech-to-speech provider. Requires an OpenAI Realtime-capable API key.",
	},
];

// Gemini Live native-audio models on Vertex AI. `gemini-live-2.5-flash-native-audio`
// is the GA native-audio model; the half-cascade variant is offered as an alternative.
const JARVIS_GEMINI_MODEL_OPTIONS: readonly JarvisChoiceOption[] = [
	{ value: "gemini-live-2.5-flash-native-audio", label: "Gemini 2.5 Flash — Native Audio (GA)" },
	{ value: "gemini-live-2.5-flash", label: "Gemini 2.5 Flash Live (half-cascade)" },
];

// A curated subset of the 30 Gemini Live native-audio HD voices, with the
// documented character of each. Puck is the Vertex default.
const JARVIS_GEMINI_VOICE_OPTIONS: readonly JarvisChoiceOption[] = [
	{ value: "Puck", label: "Puck — conversational, friendly" },
	{ value: "Charon", label: "Charon — deep, authoritative" },
	{ value: "Kore", label: "Kore — neutral, professional" },
	{ value: "Fenrir", label: "Fenrir — warm, approachable" },
	{ value: "Aoede", label: "Aoede — breezy, expressive" },
	{ value: "Leda", label: "Leda — youthful, bright" },
	{ value: "Orus", label: "Orus — firm, grounded" },
	{ value: "Zephyr", label: "Zephyr — bright, upbeat" },
];

// OpenAI Realtime models (secondary provider). `gpt-realtime` is the GA model.
const JARVIS_OPENAI_MODEL_OPTIONS: readonly JarvisChoiceOption[] = [
	{ value: "gpt-realtime", label: "GPT Realtime (GA)" },
	{ value: "gpt-4o-realtime-preview", label: "GPT-4o Realtime (preview)" },
	{ value: "gpt-4o-mini-realtime-preview", label: "GPT-4o mini Realtime (preview)" },
];

const JARVIS_OPENAI_VOICE_OPTIONS: readonly JarvisChoiceOption[] = [
	{ value: "alloy", label: "Alloy" },
	{ value: "ash", label: "Ash" },
	{ value: "ballad", label: "Ballad" },
	{ value: "coral", label: "Coral" },
	{ value: "echo", label: "Echo" },
	{ value: "sage", label: "Sage" },
	{ value: "shimmer", label: "Shimmer" },
	{ value: "verse", label: "Verse" },
	{ value: "marin", label: "Marin (gpt-realtime)" },
	{ value: "cedar", label: "Cedar (gpt-realtime)" },
];

export const JARVIS_MODEL_OPTIONS_BY_PROVIDER: Record<RuntimeJarvisRealtimeProvider, readonly JarvisChoiceOption[]> = {
	"gemini-live": JARVIS_GEMINI_MODEL_OPTIONS,
	"openai-realtime": JARVIS_OPENAI_MODEL_OPTIONS,
};

export const JARVIS_VOICE_OPTIONS_BY_PROVIDER: Record<RuntimeJarvisRealtimeProvider, readonly JarvisChoiceOption[]> = {
	"gemini-live": JARVIS_GEMINI_VOICE_OPTIONS,
	"openai-realtime": JARVIS_OPENAI_VOICE_OPTIONS,
};

export const JARVIS_DEFAULT_MODEL_BY_PROVIDER: Record<RuntimeJarvisRealtimeProvider, string> = {
	"gemini-live": "gemini-live-2.5-flash-native-audio",
	"openai-realtime": "gpt-realtime",
};

export const JARVIS_DEFAULT_VOICE_BY_PROVIDER: Record<RuntimeJarvisRealtimeProvider, string> = {
	"gemini-live": "Puck",
	"openai-realtime": "alloy",
};

export function getJarvisModelOptions(provider: RuntimeJarvisRealtimeProvider): readonly JarvisChoiceOption[] {
	return JARVIS_MODEL_OPTIONS_BY_PROVIDER[provider];
}

export function getJarvisVoiceOptions(provider: RuntimeJarvisRealtimeProvider): readonly JarvisChoiceOption[] {
	return JARVIS_VOICE_OPTIONS_BY_PROVIDER[provider];
}

export function getJarvisDefaultModel(provider: RuntimeJarvisRealtimeProvider): string {
	return JARVIS_DEFAULT_MODEL_BY_PROVIDER[provider];
}

export function getJarvisDefaultVoice(provider: RuntimeJarvisRealtimeProvider): string {
	return JARVIS_DEFAULT_VOICE_BY_PROVIDER[provider];
}
