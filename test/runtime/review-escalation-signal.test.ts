import { describe, expect, it } from "vitest";

import { parseReviewSignalFromText } from "../../src/core/review-escalation-signal";

describe("parseReviewSignalFromText", () => {
	it("parses a clean merge signal", () => {
		const text = [
			"All good, merging now.",
			"```kanban:review-merged",
			'{"taskId":"task-1","mergedCommit":"abc123"}',
			"```",
		].join("\n");
		expect(parseReviewSignalFromText(text)).toEqual({
			kind: "merged",
			signal: { taskId: "task-1", mergedCommit: "abc123" },
		});
	});

	it("parses an escalation signal with points", () => {
		const text = [
			"```kanban:review-escalation",
			JSON.stringify({
				taskId: "task-2",
				severity: "blocker",
				summary: "Deletes unrelated code.",
				points: [{ file: "src/app.ts", detail: "removes auth guard" }],
				suggestedAction: "rework",
			}),
			"```",
		].join("\n");
		const result = parseReviewSignalFromText(text);
		expect(result?.kind).toBe("escalation");
		if (result?.kind === "escalation") {
			expect(result.record.taskId).toBe("task-2");
			expect(result.record.severity).toBe("blocker");
			expect(result.record.points).toHaveLength(1);
			expect(result.record.suggestedAction).toBe("rework");
		}
	});

	it("defaults points to an empty array when omitted", () => {
		const text = [
			"```kanban:review-escalation",
			'{"taskId":"t","severity":"concern","summary":"meh","suggestedAction":"user_review"}',
			"```",
		].join("\n");
		const result = parseReviewSignalFromText(text);
		expect(result?.kind).toBe("escalation");
		if (result?.kind === "escalation") {
			expect(result.record.points).toEqual([]);
		}
	});

	it("returns null for malformed JSON inside the fence", () => {
		const text = "```kanban:review-merged\n{not json}\n```";
		expect(parseReviewSignalFromText(text)).toBeNull();
	});

	it("returns null when there is no signal block", () => {
		expect(parseReviewSignalFromText("just a normal reply with no fenced block")).toBeNull();
		expect(parseReviewSignalFromText("")).toBeNull();
	});

	it("returns null for an escalation with an invalid severity", () => {
		const text =
			'```kanban:review-escalation\n{"taskId":"t","severity":"nope","summary":"x","suggestedAction":"rework"}\n```';
		expect(parseReviewSignalFromText(text)).toBeNull();
	});

	it("uses the last signal block when several are present", () => {
		const text = [
			"```kanban:review-merged",
			'{"taskId":"old","mergedCommit":"111"}',
			"```",
			"actually wait",
			"```kanban:review-merged",
			'{"taskId":"new","mergedCommit":"222"}',
			"```",
		].join("\n");
		const result = parseReviewSignalFromText(text);
		expect(result).toEqual({ kind: "merged", signal: { taskId: "new", mergedCommit: "222" } });
	});
});
