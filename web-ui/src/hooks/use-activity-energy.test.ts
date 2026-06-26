import { describe, expect, it } from "vitest";

import { deriveActivityEnergy, IDLE_FLOOR } from "@/hooks/use-activity-energy";
import type { LaneStatus, LaneStatusMap } from "@/state/lane-health";

function lane(partial: Partial<LaneStatus>): LaneStatus {
	return {
		threadId: "thread",
		running: 0,
		inProgress: 0,
		apiError: 0,
		stuck: 0,
		rateLimited: 0,
		unhealthy: 0,
		escalated: 0,
		readyForReview: 0,
		attention: false,
		...partial,
	};
}

function map(...lanes: LaneStatus[]): LaneStatusMap {
	return Object.fromEntries(lanes.map((status, index) => [`lane-${index}`, status]));
}

describe("deriveActivityEnergy", () => {
	it("returns the idle floor when there is no activity", () => {
		expect(deriveActivityEnergy({ laneStatuses: {}, transitionBoost: 0 })).toBeCloseTo(IDLE_FLOOR, 5);
	});

	it("increases monotonically with the running count", () => {
		const e0 = deriveActivityEnergy({ laneStatuses: {}, transitionBoost: 0 });
		const e1 = deriveActivityEnergy({ laneStatuses: map(lane({ running: 1 })), transitionBoost: 0 });
		const e3 = deriveActivityEnergy({ laneStatuses: map(lane({ running: 3 })), transitionBoost: 0 });
		const e8 = deriveActivityEnergy({ laneStatuses: map(lane({ running: 8 })), transitionBoost: 0 });
		expect(e1).toBeGreaterThan(e0);
		expect(e3).toBeGreaterThan(e1);
		expect(e8).toBeGreaterThan(e3);
	});

	it("never exceeds 1 even with extreme activity", () => {
		const energy = deriveActivityEnergy({
			laneStatuses: map(lane({ running: 1000, unhealthy: 100, escalated: 100 })),
			transitionBoost: 1,
		});
		expect(energy).toBeLessThanOrEqual(1);
	});

	it("adds an attention bump for unhealthy / escalated lanes", () => {
		const calm = deriveActivityEnergy({ laneStatuses: map(lane({ running: 1 })), transitionBoost: 0 });
		const alarmed = deriveActivityEnergy({
			laneStatuses: map(lane({ running: 1, unhealthy: 2, escalated: 1 })),
			transitionBoost: 0,
		});
		expect(alarmed).toBeGreaterThan(calm);
	});

	it("increases with the transition boost", () => {
		const none = deriveActivityEnergy({ laneStatuses: map(lane({ running: 1 })), transitionBoost: 0 });
		const boosted = deriveActivityEnergy({ laneStatuses: map(lane({ running: 1 })), transitionBoost: 1 });
		expect(boosted).toBeGreaterThan(none);
	});
});
