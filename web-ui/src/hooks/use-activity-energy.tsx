import { createContext, type ReactNode, type RefObject, useContext, useEffect, useRef } from "react";

import type { RuntimeTaskSessionSummary } from "@/runtime/types";
import type { LaneStatusMap } from "@/state/lane-health";
import { useInterval } from "@/utils/react-use";

// Derives a 0..1 "energy" scalar from live board activity — running agents, lane
// health, and recent state churn — that drives the visualizer's amplitude. The
// value lives in a ref (never React state) so the canvas RAF loop can read it
// every frame without re-rendering. A small idle floor keeps it from freezing.

/** Baseline energy when the board is completely idle (near-flat, not frozen). */
export const IDLE_FLOOR = 0.05;

/** How much each in-flight transition adds to the decaying boost. */
const TRANSITION_GAIN = 0.18;
/** Per-tick multiplicative decay of the transition boost. */
const BOOST_DECAY = 0.85;
const BOOST_TICK_MS = 250;

function clamp01(value: number): number {
	return value < 0 ? 0 : value > 1 ? 1 : value;
}

/**
 * Pure energy derivation. `transitionBoost` (0..1) is the decaying contribution
 * from recent session state changes, tracked by the provider below.
 */
export function deriveActivityEnergy(input: { laneStatuses: LaneStatusMap; transitionBoost: number }): number {
	let running = 0;
	let attention = 0;
	for (const lane of Object.values(input.laneStatuses)) {
		running += lane.running;
		attention += lane.unhealthy + lane.escalated;
	}
	const base = 1 - Math.exp(-running / 3); // saturating 0..1
	const attentionBump = Math.min(0.3, attention * 0.1);
	const boost = clamp01(input.transitionBoost) * 0.3;
	return clamp01(IDLE_FLOOR + 0.7 * base + attentionBump + boost);
}

const EnergyContext = createContext<RefObject<number>>({ current: IDLE_FLOOR });

interface VisualizerActivityProviderProps {
	readonly sessions: Record<string, RuntimeTaskSessionSummary>;
	readonly laneStatuses: LaneStatusMap;
	readonly children: ReactNode;
}

export function VisualizerActivityProvider({
	sessions,
	laneStatuses,
	children,
}: VisualizerActivityProviderProps): React.ReactElement {
	const energyRef = useRef<number>(IDLE_FLOOR);
	const boostRef = useRef<number>(0);
	const prevStatesRef = useRef<Record<string, string>>({});

	// Detect session state churn and bump the decaying boost, then recompute.
	useEffect(() => {
		const prev = prevStatesRef.current;
		const next: Record<string, string> = {};
		let changed = 0;
		for (const [taskId, summary] of Object.entries(sessions)) {
			next[taskId] = summary.state;
			if (prev[taskId] === undefined || prev[taskId] !== summary.state) {
				changed += 1;
			}
		}
		prevStatesRef.current = next;
		if (changed > 0) {
			boostRef.current = Math.min(1, boostRef.current + changed * TRANSITION_GAIN);
		}
		energyRef.current = deriveActivityEnergy({ laneStatuses, transitionBoost: boostRef.current });
	}, [sessions, laneStatuses]);

	// Decay the boost and refresh energy on a steady tick.
	useInterval(() => {
		boostRef.current = Math.max(0, boostRef.current * BOOST_DECAY - 0.01);
		energyRef.current = deriveActivityEnergy({ laneStatuses, transitionBoost: boostRef.current });
	}, BOOST_TICK_MS);

	return <EnergyContext.Provider value={energyRef}>{children}</EnergyContext.Provider>;
}

/** Read the shared activity-energy ref. Returns an idle ref outside a provider. */
export function useVisualizerEnergyRef(): RefObject<number> {
	return useContext(EnergyContext);
}
