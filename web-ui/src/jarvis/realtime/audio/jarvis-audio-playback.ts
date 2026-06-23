// Playback for Jarvis model audio: a gap-free queue of 24 kHz PCM16 chunks
// scheduled on an AudioContext. The realtime model streams a turn as many small
// chunks; we schedule each AudioBufferSourceNode back-to-back so speech plays
// continuously, and expose an `interrupt()` that drops everything queued (used
// when the model reports a barge-in so it stops talking immediately).
import { computePcm16Level, pcm16ToFloat32 } from "./pcm-encoding";

/** Sample rate Gemini Live uses for output audio. */
export const JARVIS_OUTPUT_SAMPLE_RATE = 24_000;

export interface JarvisAudioPlaybackCallbacks {
	onLevel: (level: number) => void;
}

export interface JarvisAudioPlayback {
	enqueue: (pcm16: Int16Array) => void;
	/** Stop and discard all queued/playing audio (barge-in). */
	interrupt: () => void;
	stop: () => Promise<void>;
}

export function createJarvisAudioPlayback(callbacks: JarvisAudioPlaybackCallbacks): JarvisAudioPlayback {
	const audioContext = new AudioContext({ sampleRate: JARVIS_OUTPUT_SAMPLE_RATE });
	const activeSources = new Set<AudioBufferSourceNode>();
	// Absolute AudioContext time the next chunk should start at, so consecutive
	// chunks abut instead of overlapping or leaving gaps.
	let nextStartTime = 0;
	let levelDecayTimer: ReturnType<typeof setInterval> | null = null;

	const ensureLevelDecay = () => {
		if (levelDecayTimer !== null) {
			return;
		}
		// Ease the visualized output level back to zero between chunks so the orb
		// doesn't freeze at the last chunk's loudness when the model pauses.
		levelDecayTimer = setInterval(() => {
			if (activeSources.size === 0) {
				callbacks.onLevel(0);
				if (levelDecayTimer !== null) {
					clearInterval(levelDecayTimer);
					levelDecayTimer = null;
				}
			}
		}, 120);
	};

	return {
		enqueue: (pcm16: Int16Array) => {
			if (pcm16.length === 0) {
				return;
			}
			void audioContext.resume().catch(() => undefined);
			const samples = pcm16ToFloat32(pcm16);
			const audioBuffer = audioContext.createBuffer(1, samples.length, JARVIS_OUTPUT_SAMPLE_RATE);
			audioBuffer.copyToChannel(samples, 0);

			const source = audioContext.createBufferSource();
			source.buffer = audioBuffer;
			source.connect(audioContext.destination);

			const now = audioContext.currentTime;
			const startTime = Math.max(now, nextStartTime);
			source.start(startTime);
			nextStartTime = startTime + audioBuffer.duration;

			activeSources.add(source);
			callbacks.onLevel(computePcm16Level(pcm16));
			ensureLevelDecay();
			source.onended = () => {
				activeSources.delete(source);
			};
		},
		interrupt: () => {
			for (const source of activeSources) {
				try {
					source.onended = null;
					source.stop();
					source.disconnect();
				} catch {
					// Source may have already finished.
				}
			}
			activeSources.clear();
			nextStartTime = 0;
			callbacks.onLevel(0);
		},
		stop: async () => {
			if (levelDecayTimer !== null) {
				clearInterval(levelDecayTimer);
				levelDecayTimer = null;
			}
			for (const source of activeSources) {
				try {
					source.onended = null;
					source.stop();
					source.disconnect();
				} catch {
					// Source may have already finished.
				}
			}
			activeSources.clear();
			await audioContext.close().catch(() => undefined);
		},
	};
}
