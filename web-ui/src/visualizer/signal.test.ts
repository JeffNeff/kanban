import { describe, expect, it } from "vitest";

import { createSignalState, sampleSignal } from "@/visualizer/signal";

function meanSpectrum(values: Float32Array): number {
	let sum = 0;
	for (const value of values) {
		sum += value;
	}
	return sum / values.length;
}

describe("visualizer signal", () => {
	it("is deterministic for the same time + energy from a fresh state", () => {
		const a = sampleSignal(createSignalState(48, 128), 1234, 0.5);
		const b = sampleSignal(createSignalState(48, 128), 1234, 0.5);
		expect(Array.from(a.spectrum)).toEqual(Array.from(b.spectrum));
		expect(Array.from(a.waveform)).toEqual(Array.from(b.waveform));
		expect(a.beatPhase).toBe(b.beatPhase);
	});

	it("keeps spectrum in [0,1] and waveform in [-1,1]", () => {
		const state = createSignalState();
		for (let t = 0; t < 5000; t += 137) {
			const frame = sampleSignal(state, t, 0.8);
			for (const v of frame.spectrum) {
				expect(v).toBeGreaterThanOrEqual(0);
				expect(v).toBeLessThanOrEqual(1);
			}
			for (const v of frame.waveform) {
				expect(v).toBeGreaterThanOrEqual(-1);
				expect(v).toBeLessThanOrEqual(1);
			}
		}
	});

	it("produces a louder spectrum at higher energy", () => {
		const low = sampleSignal(createSignalState(), 2000, 0.2);
		const high = sampleSignal(createSignalState(), 2000, 0.6);
		expect(meanSpectrum(high.spectrum)).toBeGreaterThan(meanSpectrum(low.spectrum));
	});

	it("settles toward flat when energy is zero", () => {
		const frame = sampleSignal(createSignalState(), 500, 0);
		expect(meanSpectrum(frame.spectrum)).toBe(0);
	});

	it("rises faster than it falls (fast attack, slow decay)", () => {
		// Bin 0 has the loudest 1/f tilt, so it always rises above 0 at energy 1.
		const state = createSignalState(8, 16);
		sampleSignal(state, 0, 1); // rise from 0
		const risen = state.spectrum[0] ?? 0;
		sampleSignal(state, 16, 0); // target now 0 → decay
		const fallen = state.spectrum[0] ?? 0;

		const riseDelta = risen; // moved up from 0
		const fallDelta = risen - fallen; // moved back down toward 0
		expect(riseDelta).toBeGreaterThan(0);
		expect(fallDelta).toBeGreaterThan(0);
		// Attack (0.45) ≫ decay (0.08): the single rise step covers a bigger
		// fraction of its target than the fall step covers of its drop.
		expect(fallDelta).toBeLessThan(riseDelta);
	});
});
