// Hard sprint-scope enforcement for the kanban CLI.
//
// A sprint-scoped invocation is walled to a single board thread (lane): it may
// only read and mutate cards on that lane. This is enforced here in code — not
// merely in the agent prompt — so a scoped orchestrator agent cannot reach into
// another lane even if it tries. The one exception is the global review/merge
// role, which sees and touches every lane.
//
// The scope is normally injected via environment at agent launch (Phase 4):
//   - KANBAN_THREAD_SCOPE: the lane id this invocation is confined to.
//   - KANBAN_THREAD_ROLE:  "review_merge" to bypass scoping entirely.
// An explicit `--thread-id` flag overrides KANBAN_THREAD_SCOPE for ad-hoc or
// manual invocations.

import { DEFAULT_SPRINT_THREAD_ID } from "../core/task-board-mutations";

export const THREAD_SCOPE_ENV_VAR = "KANBAN_THREAD_SCOPE";
export const THREAD_ROLE_ENV_VAR = "KANBAN_THREAD_ROLE";
export const REVIEW_MERGE_THREAD_ROLE = "review_merge";

// A read-only environment bag. Typed as an index signature so `process.env`
// (NodeJS.ProcessEnv) is structurally assignable, while plain object literals
// still work in tests.
export type ThreadScopeEnv = Readonly<Record<string, string | undefined>>;

export interface ThreadScope {
	// The lane this invocation is confined to, or null when unconfined.
	threadId: string | null;
	// True when the invocation carries the global review/merge role and bypasses
	// all lane scoping.
	isReviewMergeRole: boolean;
}

// Resolve the active scope from the optional `--thread-id` flag and the
// environment. The flag takes precedence over KANBAN_THREAD_SCOPE.
export function resolveThreadScope(flagThreadId: string | undefined, env: ThreadScopeEnv): ThreadScope {
	const isReviewMergeRole = (env[THREAD_ROLE_ENV_VAR] ?? "").trim() === REVIEW_MERGE_THREAD_ROLE;
	const explicit = flagThreadId?.trim();
	const fromEnv = env[THREAD_SCOPE_ENV_VAR]?.trim();
	const threadId = explicit && explicit.length > 0 ? explicit : fromEnv && fromEnv.length > 0 ? fromEnv : null;
	return { threadId, isReviewMergeRole };
}

// Normalize a card's stored thread id. Cards predating the thread model (or whose
// lane was never set) are treated as living on the default sprint lane.
export function resolveCardThreadId(threadId: string | null | undefined): string {
	const normalized = threadId?.trim();
	return normalized && normalized.length > 0 ? normalized : DEFAULT_SPRINT_THREAD_ID;
}

// A scope actively constrains access only when it names a lane AND is not the
// global review/merge role.
export function isThreadScoped(scope: ThreadScope): boolean {
	return !scope.isReviewMergeRole && scope.threadId !== null;
}

// Does the active scope permit reading/mutating a card on `cardThreadId`?
export function isCardInScope(scope: ThreadScope, cardThreadId: string | null | undefined): boolean {
	if (!isThreadScoped(scope)) {
		return true;
	}
	return resolveCardThreadId(cardThreadId) === scope.threadId;
}

// Reject (throw) when a mutating command targets a card outside the active scope.
// The CLI's command runner turns the throw into `{ ok: false }` + a non-zero exit.
export function assertCardInScope(scope: ThreadScope, taskId: string, cardThreadId: string | null | undefined): void {
	if (isCardInScope(scope, cardThreadId)) {
		return;
	}
	throw new Error(
		`Task "${taskId}" is on thread "${resolveCardThreadId(cardThreadId)}", outside the active thread scope "${scope.threadId}". This invocation may only act on its own lane.`,
	);
}

// The lane a newly-created card should be placed on. A scoped invocation pins new
// cards to its lane; an unscoped/global one falls back to the board default
// (handled downstream by addTaskToColumn).
export function resolveCreateThreadId(scope: ThreadScope): string | undefined {
	return scope.threadId ?? undefined;
}
