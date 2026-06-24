import { afterEach, describe, expect, it } from "vitest";
import { resolveTargetThreadId } from "../../src/commands/agent";
import type { RuntimeBoardThread } from "../../src/core/api-contract";
import { DEFAULT_SPRINT_THREAD_ID, REVIEW_MERGE_THREAD_ID } from "../../src/core/task-board-mutations";

function thread(
	overrides: Partial<RuntimeBoardThread> & Pick<RuntimeBoardThread, "id" | "name" | "role">,
): RuntimeBoardThread {
	return { color: "#fff", order: 0, ...overrides };
}

const THREADS: RuntimeBoardThread[] = [
	thread({ id: DEFAULT_SPRINT_THREAD_ID, name: "Sprint 1", role: "sprint", order: 0 }),
	thread({ id: "sprint-2", name: "Sprint 2", role: "sprint", order: 1 }),
	thread({ id: REVIEW_MERGE_THREAD_ID, name: "Review / Merge", role: "review_merge", order: 2 }),
];

describe("resolveTargetThreadId", () => {
	it("resolves an exact board-thread id", () => {
		expect(resolveTargetThreadId("sprint-2", THREADS)).toEqual({
			ok: true,
			threadId: "sprint-2",
			name: "Sprint 2",
		});
	});

	it("resolves a lane name case-insensitively", () => {
		expect(resolveTargetThreadId("sprint 2", THREADS)).toEqual({
			ok: true,
			threadId: "sprint-2",
			name: "Sprint 2",
		});
		expect(resolveTargetThreadId("  REVIEW / MERGE  ", THREADS)).toEqual({
			ok: true,
			threadId: REVIEW_MERGE_THREAD_ID,
			name: "Review / Merge",
		});
	});

	it("prefers an id match over a name match", () => {
		const collidingThreads: RuntimeBoardThread[] = [
			thread({ id: "alpha", name: "Beta", role: "sprint", order: 0 }),
			thread({ id: "beta", name: "Alpha", role: "sprint", order: 1 }),
		];
		// "beta" matches an id directly, so it must not be re-routed by the name "Beta".
		expect(resolveTargetThreadId("beta", collidingThreads)).toEqual({
			ok: true,
			threadId: "beta",
			name: "Alpha",
		});
	});

	it("accepts the well-known review/merge id even when the board lists no lanes", () => {
		expect(resolveTargetThreadId(REVIEW_MERGE_THREAD_ID, [])).toEqual({
			ok: true,
			threadId: REVIEW_MERGE_THREAD_ID,
			name: REVIEW_MERGE_THREAD_ID,
		});
		expect(resolveTargetThreadId(DEFAULT_SPRINT_THREAD_ID, [])).toEqual({
			ok: true,
			threadId: DEFAULT_SPRINT_THREAD_ID,
			name: DEFAULT_SPRINT_THREAD_ID,
		});
	});

	it("rejects an empty target", () => {
		const result = resolveTargetThreadId("   ", THREADS);
		expect(result.ok).toBe(false);
		expect(result.ok ? "" : result.error).toContain("target lane is required");
	});

	it("rejects an unknown lane and lists the available lanes", () => {
		const result = resolveTargetThreadId("sprint-9", THREADS);
		expect(result.ok).toBe(false);
		const error = result.ok ? "" : result.error;
		expect(error).toContain('No board lane matches "sprint-9"');
		expect(error).toContain("Sprint 2");
		expect(error).toContain(REVIEW_MERGE_THREAD_ID);
	});

	describe("is independent of the active lane scope (messaging is not card-walled)", () => {
		const originalScope = process.env.KANBAN_THREAD_SCOPE;
		afterEach(() => {
			if (originalScope === undefined) {
				delete process.env.KANBAN_THREAD_SCOPE;
			} else {
				process.env.KANBAN_THREAD_SCOPE = originalScope;
			}
		});

		it("resolves a different lane than KANBAN_THREAD_SCOPE without rejection", () => {
			// A sprint-1-scoped agent can still target Sprint 2 or the review/merge lane:
			// the resolver does not consult the lane scope wall at all.
			process.env.KANBAN_THREAD_SCOPE = DEFAULT_SPRINT_THREAD_ID;
			expect(resolveTargetThreadId("sprint-2", THREADS)).toEqual({
				ok: true,
				threadId: "sprint-2",
				name: "Sprint 2",
			});
			expect(resolveTargetThreadId("Review / Merge", THREADS)).toEqual({
				ok: true,
				threadId: REVIEW_MERGE_THREAD_ID,
				name: "Review / Merge",
			});
		});
	});
});
