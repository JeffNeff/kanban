import { describe, expect, it } from "vitest";

import {
	assertCardInScope,
	isCardInScope,
	isThreadScoped,
	resolveCardThreadId,
	resolveCreateThreadId,
	resolveThreadScope,
	type ThreadScope,
} from "../../src/commands/task-thread-scope";
import { DEFAULT_SPRINT_THREAD_ID } from "../../src/core/task-board-mutations";

describe("resolveThreadScope", () => {
	it("defaults the scope from KANBAN_THREAD_SCOPE when the flag is absent", () => {
		const scope = resolveThreadScope(undefined, { KANBAN_THREAD_SCOPE: "sprint-a" });
		expect(scope).toEqual({ threadId: "sprint-a", isReviewMergeRole: false });
	});

	it("prefers the explicit --thread-id flag over the env scope", () => {
		const scope = resolveThreadScope("sprint-b", { KANBAN_THREAD_SCOPE: "sprint-a" });
		expect(scope.threadId).toBe("sprint-b");
	});

	it("is unscoped when neither the flag nor the env are set", () => {
		const scope = resolveThreadScope(undefined, {});
		expect(scope).toEqual({ threadId: null, isReviewMergeRole: false });
		expect(isThreadScoped(scope)).toBe(false);
	});

	it("treats blank values as absent", () => {
		const scope = resolveThreadScope("   ", { KANBAN_THREAD_SCOPE: "  " });
		expect(scope.threadId).toBeNull();
	});

	it("flags the global review/merge role from KANBAN_THREAD_ROLE", () => {
		const scope = resolveThreadScope(undefined, {
			KANBAN_THREAD_SCOPE: "sprint-a",
			KANBAN_THREAD_ROLE: "review_merge",
		});
		expect(scope.isReviewMergeRole).toBe(true);
		// A review/merge role is never treated as lane-confined even with a scope set.
		expect(isThreadScoped(scope)).toBe(false);
	});
});

describe("resolveCardThreadId", () => {
	it("treats a missing card threadId as the default sprint lane", () => {
		expect(resolveCardThreadId(undefined)).toBe(DEFAULT_SPRINT_THREAD_ID);
		expect(resolveCardThreadId("")).toBe(DEFAULT_SPRINT_THREAD_ID);
		expect(resolveCardThreadId("   ")).toBe(DEFAULT_SPRINT_THREAD_ID);
	});

	it("keeps an explicit card threadId", () => {
		expect(resolveCardThreadId("sprint-a")).toBe("sprint-a");
	});
});

describe("isCardInScope / assertCardInScope — the hard wall", () => {
	const sprintA: ThreadScope = { threadId: "sprint-a", isReviewMergeRole: false };

	it("permits a card on the active lane", () => {
		expect(isCardInScope(sprintA, "sprint-a")).toBe(true);
		expect(() => assertCardInScope(sprintA, "task-1", "sprint-a")).not.toThrow();
	});

	it("rejects a sprint-b card from a sprint-a-scoped invocation (start/update/delete)", () => {
		expect(isCardInScope(sprintA, "sprint-b")).toBe(false);
		expect(() => assertCardInScope(sprintA, "task-2", "sprint-b")).toThrow(/outside the active thread scope/i);
	});

	it("matches a card with no threadId against a sprint-default scope", () => {
		const sprintDefault: ThreadScope = { threadId: DEFAULT_SPRINT_THREAD_ID, isReviewMergeRole: false };
		expect(isCardInScope(sprintDefault, undefined)).toBe(true);
		expect(() => assertCardInScope(sprintDefault, "legacy", undefined)).not.toThrow();
		// ...but a non-default scope rejects the legacy (sprint-default) card.
		expect(isCardInScope(sprintA, undefined)).toBe(false);
	});

	it("never constrains an unscoped invocation", () => {
		const unscoped: ThreadScope = { threadId: null, isReviewMergeRole: false };
		expect(isCardInScope(unscoped, "sprint-a")).toBe(true);
		expect(isCardInScope(unscoped, "sprint-b")).toBe(true);
	});

	it("lets the review/merge role see and touch every lane", () => {
		const reviewMerge: ThreadScope = { threadId: "sprint-a", isReviewMergeRole: true };
		expect(isCardInScope(reviewMerge, "sprint-a")).toBe(true);
		expect(isCardInScope(reviewMerge, "sprint-b")).toBe(true);
		expect(isCardInScope(reviewMerge, undefined)).toBe(true);
		expect(() => assertCardInScope(reviewMerge, "task-3", "sprint-b")).not.toThrow();
	});
});

describe("resolveCreateThreadId", () => {
	it("pins new cards to the scoped lane", () => {
		expect(resolveCreateThreadId({ threadId: "sprint-a", isReviewMergeRole: false })).toBe("sprint-a");
	});

	it("falls back to the board default when unscoped", () => {
		expect(resolveCreateThreadId({ threadId: null, isReviewMergeRole: false })).toBeUndefined();
	});
});
