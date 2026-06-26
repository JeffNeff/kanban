import type { VisualizerFrame } from "@/visualizer/types";

// Deterministic synthetic "audio" signal. There is no real audio, so we
// synthesize a spectrum + oscilloscope from layered sines and integer-hash value
// noise, scaled by an externally-supplied `energy` (0..1) derived from board
// activity. The core is intentionally free of `Math.random` so it is
// reproducible and unit-testable; randomness, if ever wanted, lives at the call
// site, not here.

const DEFAULT_BIN_COUNT = 48;
const DEFAULT_WAVE_COUNT = 128;

/** Rise/fall smoothing — fast attack, slow decay, like a real spectrum meter. */
const ATTACK = 0.45;
const DECAY = 0.08;

/** Beat period shrinks as energy rises (calmer when idle, busier when active). */
const BEAT_PERIOD_IDLE_MS = 900;
const BEAT_PERIOD_ACTIVE_MS = 400;

export interface SignalState {
	readonly binCount: number;
	readonly waveCount: number;
	/** Reused, mutated in place every frame. */
	readonly spectrum: Float32Array;
	readonly waveform: Float32Array;
	beatPhase: number;
	lastTMs: number | null;
}

export function createSignalState(
	binCount: number = DEFAULT_BIN_COUNT,
	waveCount: number = DEFAULT_WAVE_COUNT,
): SignalState {
	return {
		binCount,
		waveCount,
		spectrum: new Float32Array(binCount),
		waveform: new Float32Array(waveCount),
		beatPhase: 0,
		lastTMs: null,
	};
}

/** 32-bit integer hash → uint32. */
function hashU32(x: number): number {
	let h = x | 0;
	h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
	h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
	h = h ^ (h >>> 16);
	return h >>> 0;
}

/** Smooth 1D value noise in [0, 1) seeded by `seed`, sampled at continuous `t`. */
function valueNoise1D(seed: number, t: number): number {
	const i = Math.floor(t);
	const f = t - i;
	const a = hashU32((Math.imul(i, 2654435761) + seed) | 0) / 4294967296;
	const b = hashU32((Math.imul(i + 1, 2654435761) + seed) | 0) / 4294967296;
	const u = f * f * (3 - 2 * f); // smoothstep
	return a + (b - a) * u;
}

function clamp(value: number, min: number, max: number): number {
	return value < min ? min : value > max ? max : value;
}

/**
 * Advance the signal by one frame and return a view onto the state's reused
 * buffers. Mutates `state` in place. `energy` (0..1) scales the overall
 * amplitude; with `energy === 0` the output settles toward a flat line.
 */
export function sampleSignal(state: SignalState, tMs: number, energy: number): VisualizerFrame {
	const e = clamp(energy, 0, 1);
	const { spectrum, waveform, binCount, waveCount } = state;

	// --- Spectrum: per-bin loudness shaped by sines + noise, with a 1/f tilt so
	// low bins read louder, then attack/decay smoothed against the previous frame.
	for (let i = 0; i < binCount; i++) {
		const tilt = (1 - i / binCount) ** 1.4; // low bins louder, in [0, 1]
		const s1 = 0.5 + 0.5 * Math.sin(i * 0.35 + tMs * 0.0021);
		const s2 = 0.5 + 0.5 * Math.sin(i * 0.13 - tMs * 0.0013 + 1.7);
		const noise = valueNoise1D(i * 17 + 101, tMs * 0.004 + i * 0.5);
		const shape = (0.6 * s1 + 0.4 * s2) * (0.55 + 0.45 * noise); // [0, 1]
		const target = clamp(tilt * shape * e, 0, 1);
		const prev = spectrum[i] ?? 0;
		const rate = target > prev ? ATTACK : DECAY;
		spectrum[i] = prev + (target - prev) * rate;
	}

	// --- Waveform: a small sum of sines, normalized to [-1, 1] then scaled by
	// energy. The 0.15 floor keeps a faint idle wiggle so the scope never freezes.
	const waveGain = 0.15 + 0.85 * e;
	for (let k = 0; k < waveCount; k++) {
		const phase = (k / (waveCount - 1)) * Math.PI * 2;
		const v =
			Math.sin(phase * 3 + tMs * 0.006) +
			0.5 * Math.sin(phase * 7 - tMs * 0.009) +
			0.3 * Math.sin(phase * 13 + tMs * 0.013);
		waveform[k] = clamp((v / 1.8) * waveGain, -1, 1);
	}

	// --- Beat phase: a continuous accumulator so changing energy (and thus the
	// period) never snaps the phase.
	const beatPeriodMs = BEAT_PERIOD_IDLE_MS - (BEAT_PERIOD_IDLE_MS - BEAT_PERIOD_ACTIVE_MS) * e;
	const dt = state.lastTMs === null ? 0 : Math.max(0, tMs - state.lastTMs);
	state.beatPhase = (state.beatPhase + dt / beatPeriodMs) % 1;
	state.lastTMs = tMs;

	return { spectrum, waveform, energy: e, beatPhase: state.beatPhase };
}
