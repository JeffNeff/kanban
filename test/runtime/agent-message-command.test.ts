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

	describe("persona / specialty keyword addressing (sprint lanes only)", () => {
		const PERSONA_THREADS: RuntimeBoardThread[] = [
			thread({ id: REVIEW_MERGE_THREAD_ID, name: "Review / Merge", role: "review_merge", order: 0 }),
			thread({ id: "sprint-qa", name: "Hardening Crew", role: "sprint", order: 1, personaKey: "qa" }),
			thread({
				id: "sprint-ca",
				name: "Compliance Audit",
				role: "sprint",
				order: 2,
				personaKey: "compliance-audit",
			}),
			thread({ id: "sprint-misc", name: "Sprint 5", role: "sprint", order: 3 }),
		];

		it("resolves a persona key to its sprint lane", () => {
			expect(resolveTargetThreadId("qa", PERSONA_THREADS)).toEqual({
				ok: true,
				threadId: "sprint-qa",
				name: "Hardening Crew",
			});
		});

		it("resolves a specialty alias (e.g. 'security') to the matching lane", () => {
			expect(resolveTargetThreadId("security", PERSONA_THREADS)).toEqual({
				ok: true,
				threadId: "sprint-ca",
				name: "Compliance Audit",
			});
		});

		it("resolves by stored personaKey, not the lane name's would-be persona", () => {
			// "Docs" would alias to the documentation persona, but the lane's STORED
			// personaKey is qa — so addressing "qa" matches it, and "documentation" does not.
			const renamed: RuntimeBoardThread[] = [
				thread({ id: "lane-x", name: "Docs", role: "sprint", order: 0, personaKey: "qa" }),
			];
			expect(resolveTargetThreadId("qa", renamed)).toEqual({ ok: true, threadId: "lane-x", name: "Docs" });
			expect(resolveTargetThreadId("documentation", renamed).ok).toBe(false);
		});

		it("never matches the review/merge lane by persona keyword", () => {
			// "security" is a compliance-audit alias; with no sprint lane bound to that
			// persona it must miss rather than routing to the review/merge lane.
			const noComplianceLane: RuntimeBoardThread[] = [
				thread({ id: REVIEW_MERGE_THREAD_ID, name: "Review / Merge", role: "review_merge", order: 0 }),
				thread({ id: "sprint-qa", name: "Hardening Crew", role: "sprint", order: 1, personaKey: "qa" }),
			];
			expect(resolveTargetThreadId("security", noComplianceLane).ok).toBe(false);
		});

		it("returns a deterministic disambiguation error when two sprint lanes share a persona", () => {
			const ambiguous: RuntimeBoardThread[] = [
				thread({ id: "sprint-qa-1", name: "Hardening Crew", role: "sprint", order: 0, personaKey: "qa" }),
				thread({ id: "sprint-qa-2", name: "Test Squad", role: "sprint", order: 1, personaKey: "qa" }),
			];
			const result = resolveTargetThreadId("qa", ambiguous);
			expect(result.ok).toBe(false);
			const error = result.ok ? "" : result.error;
			expect(error).toContain("QA & Test Engineering");
			expect(error).toContain('"Hardening Crew" (sprint-qa-1)');
			expect(error).toContain('"Test Squad" (sprint-qa-2)');
		});

		it("enriches the miss error with each lane's persona title", () => {
			const result = resolveTargetThreadId("ghost", PERSONA_THREADS);
			expect(result.ok).toBe(false);
			const error = result.ok ? "" : result.error;
			expect(error).toContain('No board lane matches "ghost"');
			expect(error).toContain("QA & Test Engineering");
			expect(error).toContain("Compliance & Security Audit");
			expect(error).toContain("no persona");
		});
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
