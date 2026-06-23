// Pure PCM/base64 conversion helpers shared by the mic capture and audio
// playback paths. Gemini Live sends/receives raw little-endian 16-bit PCM as
// base64 inside JSON frames, so these conversions sit on the hot audio path and
// are kept allocation-light and dependency-free.

/** Convert mono Float32 samples in [-1, 1] to little-endian Int16 PCM. */
export function float32ToPcm16(samples: Float32Array): Int16Array {
	const pcm = new Int16Array(samples.length);
	for (let i = 0; i < samples.length; i += 1) {
		const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
		// Asymmetric scaling matches the standard 16-bit signed range.
		pcm[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
	}
	return pcm;
}

/** Convert little-endian Int16 PCM back to Float32 samples in [-1, 1]. */
export function pcm16ToFloat32(pcm: Int16Array): Float32Array<ArrayBuffer> {
	const samples = new Float32Array(pcm.length);
	for (let i = 0; i < pcm.length; i += 1) {
		const value = pcm[i] ?? 0;
		samples[i] = value < 0 ? value / 0x8000 : value / 0x7fff;
	}
	return samples;
}

/** Base64-encode raw bytes (e.g. an Int16Array's buffer) for a Live audio chunk. */
export function encodeBase64(bytes: Uint8Array): string {
	let binary = "";
	const chunkSize = 0x8000;
	for (let offset = 0; offset < bytes.length; offset += chunkSize) {
		const slice = bytes.subarray(offset, offset + chunkSize);
		binary += String.fromCharCode(...slice);
	}
	return btoa(binary);
}

/** Decode a base64 Live audio chunk into raw bytes. */
export function decodeBase64(base64: string): Uint8Array {
	const binary = atob(base64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i += 1) {
		bytes[i] = binary.charCodeAt(i);
	}
	return bytes;
}

/** Decode a base64 PCM16 chunk directly to an Int16Array (copying onto an aligned buffer). */
export function decodeBase64Pcm16(base64: string): Int16Array {
	const bytes = decodeBase64(base64);
	// The decoded byte length is always even for PCM16, but copy onto a fresh
	// aligned buffer so the Int16Array view is valid regardless of byte offset.
	const aligned = new Uint8Array(bytes.length);
	aligned.set(bytes);
	return new Int16Array(aligned.buffer);
}

/** Root-mean-square loudness of Int16 PCM, normalized to roughly [0, 1]. */
export function computePcm16Level(pcm: Int16Array): number {
	if (pcm.length === 0) {
		return 0;
	}
	let sumSquares = 0;
	for (let i = 0; i < pcm.length; i += 1) {
		const normalized = (pcm[i] ?? 0) / 0x8000;
		sumSquares += normalized * normalized;
	}
	const rms = Math.sqrt(sumSquares / pcm.length);
	// Light gain so normal speech reads as a lively level without clipping to 1.
	return Math.min(1, rms * 3);
}
