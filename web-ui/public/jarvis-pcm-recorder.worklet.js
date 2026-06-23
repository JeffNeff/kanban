// AudioWorklet processor for Jarvis mic capture. It runs in the audio rendering
// thread and forwards mono Float32 frames to the main thread, which converts
// them to PCM16 and streams them to the realtime model.
//
// The owning AudioContext is created at a 16 kHz sample rate, so the frames this
// emits are already at the rate Gemini Live expects — no resampling here. We
// coalesce the 128-sample render quanta into ~64 ms buffers to keep postMessage
// traffic (and downstream WebSocket frames) reasonable while staying low-latency.
//
// This file is intentionally plain JS served from /public: AudioWorklet modules
// execute in AudioWorkletGlobalScope and cannot be bundled like normal modules.
const TARGET_FRAME_SAMPLES = 1024;

class JarvisPcmRecorderProcessor extends AudioWorkletProcessor {
	constructor() {
		super();
		this._buffer = new Float32Array(TARGET_FRAME_SAMPLES);
		this._offset = 0;
		this._muted = false;
		this.port.onmessage = (event) => {
			if (event.data && typeof event.data.muted === "boolean") {
				this._muted = event.data.muted;
			}
		};
	}

	process(inputs) {
		const input = inputs[0];
		if (!input || input.length === 0) {
			return true;
		}
		const channel = input[0];
		if (!channel) {
			return true;
		}
		// While muted we still consume the input (so capture stays live and resumes
		// instantly) but emit silence so the model never hears the muted audio.
		for (let i = 0; i < channel.length; i += 1) {
			this._buffer[this._offset] = this._muted ? 0 : channel[i];
			this._offset += 1;
			if (this._offset >= this._buffer.length) {
				const frame = this._buffer.slice(0, this._offset);
				this.port.postMessage(frame, [frame.buffer]);
				this._buffer = new Float32Array(TARGET_FRAME_SAMPLES);
				this._offset = 0;
			}
		}
		return true;
	}
}

registerProcessor("jarvis-pcm-recorder", JarvisPcmRecorderProcessor);
