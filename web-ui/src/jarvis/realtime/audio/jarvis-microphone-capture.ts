// Mic capture for Jarvis: getUserMedia → an AudioContext pinned to 16 kHz → the
// PCM recorder AudioWorklet → PCM16 chunks for the realtime model. Output levels
// are computed per chunk for the orb visualizer. The worklet path (vs. the
// deprecated ScriptProcessorNode) keeps capture off the main thread.
import { computePcm16Level, float32ToPcm16 } from "./pcm-encoding";

/** Sample rate Gemini Live expects for input audio. */
export const JARVIS_INPUT_SAMPLE_RATE = 16_000;

const RECORDER_WORKLET_URL = "/jarvis-pcm-recorder.worklet.js";
const RECORDER_PROCESSOR_NAME = "jarvis-pcm-recorder";

export interface JarvisMicrophoneCaptureCallbacks {
	onChunk: (pcm16: Int16Array) => void;
	onLevel: (level: number) => void;
}

export interface JarvisMicrophoneCapture {
	setMuted: (muted: boolean) => void;
	stop: () => Promise<void>;
}

/**
 * Start mic capture. Rejects if mic permission is denied or Web Audio is
 * unavailable; the caller surfaces that as the mic-denied flow.
 */
export async function startJarvisMicrophoneCapture(
	callbacks: JarvisMicrophoneCaptureCallbacks,
): Promise<JarvisMicrophoneCapture> {
	const mediaStream = await navigator.mediaDevices.getUserMedia({
		audio: {
			channelCount: 1,
			echoCancellation: true,
			noiseSuppression: true,
			autoGainControl: true,
		},
		video: false,
	});

	const audioContext = new AudioContext({ sampleRate: JARVIS_INPUT_SAMPLE_RATE });
	try {
		await audioContext.audioWorklet.addModule(RECORDER_WORKLET_URL);
	} catch (error) {
		stopMediaStream(mediaStream);
		await audioContext.close().catch(() => undefined);
		throw error;
	}

	const sourceNode = audioContext.createMediaStreamSource(mediaStream);
	const recorderNode = new AudioWorkletNode(audioContext, RECORDER_PROCESSOR_NAME, {
		numberOfInputs: 1,
		numberOfOutputs: 0,
		channelCount: 1,
	});

	recorderNode.port.onmessage = (event: MessageEvent<Float32Array>) => {
		const frame = event.data;
		if (!frame || frame.length === 0) {
			return;
		}
		const pcm = float32ToPcm16(frame);
		callbacks.onLevel(computePcm16Level(pcm));
		callbacks.onChunk(pcm);
	};

	sourceNode.connect(recorderNode);
	// The recorder has no outputs, so nothing reaches the speakers (no echo).
	await audioContext.resume().catch(() => undefined);

	return {
		setMuted: (muted: boolean) => {
			recorderNode.port.postMessage({ muted });
		},
		stop: async () => {
			recorderNode.port.onmessage = null;
			try {
				sourceNode.disconnect();
				recorderNode.disconnect();
			} catch {
				// Nodes may already be detached.
			}
			stopMediaStream(mediaStream);
			await audioContext.close().catch(() => undefined);
		},
	};
}

function stopMediaStream(mediaStream: MediaStream): void {
	for (const track of mediaStream.getTracks()) {
		track.stop();
	}
}
