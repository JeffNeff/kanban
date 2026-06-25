import { describe, expect, it } from "vitest";

import type { RuntimeBoardData } from "../../src/core/api-contract";
import { resolveHomeAgentScope, resolveHomeAgentScopeEnv } from "../../src/core/home-agent-scope";
import { createHomeAgentSessionId } from "../../src/core/home-agent-session";

function buildBoard(): RuntimeBoardData {
	const now = 0;
	const card = (id: string, threadId: string | undefined) => ({
		id,
		title: id,
		prompt: id,
		startInPlanMode: false,
		baseRef: "main",
		threadId,
		createdAt: now,
		updatedAt: now,
	});
	return {
		columns: [
			{ id: "backlog", title: "Backlog", cards: [card("task-a", "sprint-alpha"), card("task-b", "sprint-beta")] },
			{ id: "in_progress", title: "In Progress", cards: [card("task-c", "sprint-alpha")] },
			{ id: "review", title: "Review", cards: [card("task-d", "sprint-beta"), card("task-e", "sprint-alpha")] },
			{ id: "trash", title: "Done", cards: [] },
		],
		dependencies: [],
		threads: [
			{ id: "review-merge", name: "Review / Merge", role: "review_merge", color: "#D4A72C", order: 0 },
			{ id: "sprint-alpha", name: "Alpha Sprint", role: "sprint", color: "#4C9AFF", order: 1 },
			{ id: "sprint-beta", name: "Beta Sprint", role: "sprint", color: "#3FB950", order: 2 },
		],
	};
}

describe("resolveHomeAgentScope", () => {
	it("returns null for non-home task sessions", () => {
		expect(resolveHomeAgentScope("task-1", buildBoard())).toBeNull();
	});

	it("scopes a sprint lane to its own cards across columns", () => {
		const scope = resolveHomeAgentScope(
			createHomeAgentSessionId("workspace-1", "sprint-alpha", "cline"),
			buildBoard(),
		);
		expect(scope).not.toBeNull();
		expect(scope?.role).toBe("sprint");
		expect(scope?.threadId).toBe("sprint-alpha");
		expect(scope?.name).toBe("Alpha Sprint");
		expect(scope?.taskIds).toEqual(["task-a", "task-c", "task-e"]);
	});

	it("scopes the review/merge lane to the whole review column", () => {
		const scope = resolveHomeAgentScope(
			createHomeAgentSessionId("workspace-1", "review-merge", "claude"),
			buildBoard(),
		);
		expect(scope?.role).toBe("review_merge");
		expect(scope?.taskIds).toEqual(["task-d", "task-e"]);
	});

	it("falls back to a sprint scope for unknown thread ids", () => {
		const scope = resolveHomeAgentScope(
			createHomeAgentSessionId("workspace-1", "ghost-thread", "cline"),
			buildBoard(),
		);
		expect(scope?.role).toBe("sprint");
		expect(scope?.name).toBe("ghost-thread");
		expect(scope?.taskIds).toEqual([]);
	});

	it("carries the lane's stored personaKey and a persona-resolved sibling roster", () => {
		// A board whose lanes are bound to personas by key (one renamed away from its
		// persona name, to prove the roster resolves by key not name).
		const board: RuntimeBoardData = {
			columns: [
				{ id: "backlog", title: "Backlog", cards: [] },
				{ id: "in_progress", title: "In Progress", cards: [] },
				{ id: "review", title: "Review", cards: [] },
				{ id: "trash", title: "Done", cards: [] },
			],
			dependencies: [],
			threads: [
				{ id: "review-merge", name: "Review / Merge", role: "review_merge", color: "#D4A72C", order: 0 },
				{ id: "sprint-default", name: "Devops", role: "sprint", color: "#4C9AFF", order: 1, personaKey: "devops" },
				{ id: "sprint-qa", name: "Hardening Crew", role: "sprint", color: "#3FB950", order: 2, personaKey: "qa" },
			],
		};
		const scope = resolveHomeAgentScope(createHomeAgentSessionId("workspace-1", "sprint-default", "cline"), board);
		expect(scope?.personaKey).toBe("devops");
		// Siblings exclude self + the review/merge lane, and resolve persona by key.
		expect(scope?.siblings).toEqual([
			{
				threadId: "sprint-qa",
				name: "Hardening Crew",
				persona: {
					key: "qa",
					title: "QA & Test Engineering",
					tagline: "Verification-first: repro, cover, regress.",
				},
			},
		]);
	});
});

describe("resolveHomeAgentScopeEnv", () => {
	it("returns an empty record for no scope", () => {
		expect(resolveHomeAgentScopeEnv(null)).toEqual({});
	});

	it("maps the scope onto the KANBAN_THREAD_* env defaults", () => {
		expect(
			resolveHomeAgentScopeEnv({ role: "sprint", threadId: "sprint-alpha", name: "Alpha", taskIds: [] }),
		).toEqual({
			KANBAN_THREAD_SCOPE: "sprint-alpha",
			KANBAN_THREAD_ROLE: "sprint",
		});
	});
});
