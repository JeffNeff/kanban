import { describe, expect, it } from "vitest";

import type { RuntimeTaskHookActivity } from "@/runtime/types";
import { formatHookActivity } from "./hook-activity";

function activity(overrides: Partial<RuntimeTaskHookActivity>): RuntimeTaskHookActivity {
	return {
		activityText: null,
		toolName: null,
		toolInputSummary: null,
		finalMessage: null,
		hookEventName: null,
		notificationType: null,
		source: null,
		...overrides,
	};
}

describe("formatHookActivity", () => {
	it("returns null when there is no activity", () => {
		expect(formatHookActivity(null)).toBeNull();
		expect(formatHookActivity(undefined)).toBeNull();
		expect(formatHookActivity(activity({}))).toBeNull();
	});

	it("prefers the final message over everything else", () => {
		expect(formatHookActivity(activity({ finalMessage: "All done", activityText: "busy", toolName: "Edit" }))).toBe(
			"All done",
		);
	});

	it("falls back to the activity text, then the tool", () => {
		expect(formatHookActivity(activity({ activityText: "Editing files", toolName: "Edit" }))).toBe("Editing files");
		expect(formatHookActivity(activity({ toolName: "Bash", toolInputSummary: "npm test" }))).toBe("Bash: npm test");
		expect(formatHookActivity(activity({ toolName: "Read" }))).toBe("Read");
	});
});
