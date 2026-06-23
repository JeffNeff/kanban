// Microphone-permission helpers for Jarvis voice mode. Mirrors
// `utils/notification-permission.ts`: a small wrapper around the Permissions API
// plus a persisted "have we prompted yet" flag, with a getUserMedia-based request
// path (the Permissions API can only read state, not trigger the OS prompt).
import { LocalStorageKey, readLocalStorageItem, writeLocalStorageItem } from "@/storage/local-storage-store";

export type MicrophonePermissionState = "granted" | "denied" | "prompt" | "unsupported";

function isMediaCaptureSupported(): boolean {
	return typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getUserMedia === "function";
}

export async function getMicrophonePermission(): Promise<MicrophonePermissionState> {
	if (!isMediaCaptureSupported()) {
		return "unsupported";
	}
	// The Permissions API exposes the current state without prompting; it is not
	// available for "microphone" in every browser, so treat absence as "prompt".
	if (typeof navigator.permissions?.query === "function") {
		try {
			const status = await navigator.permissions.query({ name: "microphone" as PermissionName });
			if (status.state === "granted" || status.state === "denied" || status.state === "prompt") {
				return status.state;
			}
		} catch {
			// Querying "microphone" is unsupported here; fall through to "prompt".
		}
	}
	return "prompt";
}

function readPromptedFlag(): boolean {
	return readLocalStorageItem(LocalStorageKey.MicrophonePermissionPrompted) === "true";
}

function writePromptedFlag(value: boolean): void {
	writeLocalStorageItem(LocalStorageKey.MicrophonePermissionPrompted, String(value));
}

export async function hasPromptedForMicrophonePermission(): Promise<boolean> {
	const permission = await getMicrophonePermission();
	if (permission === "granted" || permission === "denied") {
		return true;
	}
	return readPromptedFlag();
}

export function markMicrophonePermissionPrompted(): void {
	writePromptedFlag(true);
}

/**
 * Probe microphone access by opening (then immediately releasing) a capture
 * stream. This is the only cross-browser way to trigger the OS permission
 * prompt; the released stream means the real capture path can re-open cleanly.
 * Returns the resulting permission state instead of throwing so callers can
 * branch the UX (denied → retry affordance) without inspecting DOMException
 * shapes themselves.
 */
export async function requestMicrophonePermission(): Promise<MicrophonePermissionState> {
	if (!isMediaCaptureSupported()) {
		return "unsupported";
	}
	markMicrophonePermissionPrompted();
	try {
		const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
		for (const track of stream.getTracks()) {
			track.stop();
		}
		return "granted";
	} catch (error) {
		if (error instanceof DOMException && (error.name === "NotAllowedError" || error.name === "SecurityError")) {
			return "denied";
		}
		// NotFoundError (no mic) and other failures are surfaced as unsupported so
		// the caller can warn rather than imply the user actively declined.
		return "unsupported";
	}
}

/** Whether the device exposes at least one audio-output sink (best effort). */
export async function hasAudioOutputDevice(): Promise<boolean> {
	if (typeof navigator === "undefined" || typeof navigator.mediaDevices?.enumerateDevices !== "function") {
		// Can't tell — assume output exists rather than blocking playback.
		return true;
	}
	try {
		const devices = await navigator.mediaDevices.enumerateDevices();
		// Treat the device list as authoritative only if it reports kinds at all;
		// an all-empty-kind list means labels are gated behind permission, not that
		// output is missing.
		const reportsKinds = devices.some((device) => device.kind.length > 0);
		if (!reportsKinds) {
			return true;
		}
		return devices.some((device) => device.kind === "audiooutput");
	} catch {
		return true;
	}
}
