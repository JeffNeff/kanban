// Static option lists for the Jarvis voice-mode settings tab.
//
// Gemini Live on Vertex AI is the primary, backend-proxied provider (no
// user-entered API key — the credential is a Google service account resolved
// server-side). OpenAI Realtime is the secondary provider behind the same
// seam and is the only branch that uses the masked, write-only API-key field.
//
// FRESHNESS: the model ids, voice names, and Vertex region list below are a
// point-in-time snapshot, last verified 2026-06-23. They are NOT fetched from
// the providers, so they drift as Google/OpenAI add and retire models, voices,
// and Live-capable regions. Before trusting them, re-check against current docs:
//   - Gemini Live models / voices (Vertex AI):
//     https://cloud.google.com/vertex-ai/generative-ai/docs/live-api
//   - Vertex AI generative-AI locations (Live-capable regions):
//     https://cloud.google.com/vertex-ai/generative-ai/docs/learn/locations
//   - OpenAI Realtime models / voices:
//     https://platform.openai.com/docs/guides/realtime
// `gemini-live-2.5-flash-native-audio` remains the verified default (see
// JARVIS_DEFAULT_MODEL_BY_PROVIDER). These lists only drive the settings
// dropdowns; the realtime connection layer lives elsewhere.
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
		label: "OpenAI Realtime (experimental)",
		description:
			"Experimental, untested against the live OpenAI Realtime API. Secondary browser-direct WebRTC provider; requires an OpenAI Realtime-capable API key. Prefer Gemini Live until this path is verified.",
	},
];

// Sentinel for the "use the server default" region choice. Radix Select forbids
// an empty-string item value, so the select shows this and the controller maps
// it back to "" — which makes the backend fall through to JARVIS_VERTEX_REGION
// env, then the us-central1 default (see resolveVertexRegion).
export const JARVIS_VERTEX_REGION_DEFAULT_SENTINEL = "__default__";

// Common Vertex AI regions where Gemini Live is available. `global` is NOT
// supported for Live, so only concrete regions are offered. This list is a
// point-in-time snapshot (see the FRESHNESS note above) — the backend accepts
// any region string, so a power user can also set JARVIS_VERTEX_REGION directly.
export const JARVIS_VERTEX_REGION_OPTIONS: readonly JarvisChoiceOption[] = [
	{ value: JARVIS_VERTEX_REGION_DEFAULT_SENTINEL, label: "Default (us-central1)" },
	{ value: "us-central1", label: "us-central1 — Iowa" },
	{ value: "us-east1", label: "us-east1 — South Carolina" },
	{ value: "us-east4", label: "us-east4 — N. Virginia" },
	{ value: "us-west1", label: "us-west1 — Oregon" },
	{ value: "europe-west1", label: "europe-west1 — Belgium" },
	{ value: "europe-west4", label: "europe-west4 — Netherlands" },
	{ value: "asia-northeast1", label: "asia-northeast1 — Tokyo" },
	{ value: "asia-southeast1", label: "asia-southeast1 — Singapore" },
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
