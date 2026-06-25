import { resolveThreadPersona } from "../prompts/lane-personas";
import type { RuntimeBoardData, RuntimeBoardThread, RuntimeBoardThreadRole } from "./api-contract";
import { parseHomeAgentSessionId } from "./home-agent-session";
import { DEFAULT_SPRINT_THREAD_ID, REVIEW_MERGE_THREAD_ID } from "./task-board-mutations";

// A peer sprint lane, as seen by another lane's agent: enough to address it and
// describe its specialty (so agents can consult the right specialist) without the
// full persona registry.
export interface HomeAgentScopeSibling {
	threadId: string;
	name: string;
	persona?: { key: string; title: string; tagline: string };
}

// The thread scope a home sidebar agent runs under. Sprint lanes are hard-scoped
// to their own cards; the single review/merge lane operates globally across every
// lane. `taskIds` lists the cards the agent is responsible for so the rendered
// prompt can spell out the lane's current contents. `personaKey` + `siblings` carry
// this lane's stored persona and the roster of peer sprint lanes (board-derived;
// absent when synthesized without a board).
export interface HomeAgentScope {
	role: RuntimeBoardThreadRole;
	threadId: string;
	name: string;
	taskIds: string[];
	personaKey?: string;
	siblings?: HomeAgentScopeSibling[];
}

// Environment variables the CLI scope wall (P3) reads to default `--thread-id`
// and to bypass the cross-lane reject for the review/merge agent.
export const KANBAN_THREAD_SCOPE_ENV = "KANBAN_THREAD_SCOPE";
export const KANBAN_THREAD_ROLE_ENV = "KANBAN_THREAD_ROLE";

function collectLaneTaskIds(board: RuntimeBoardData, threadId: string, role: RuntimeBoardThreadRole): string[] {
	// The global review/merge agent owns the review column across every lane, so
	// its "lane" is whatever is currently awaiting review board-wide.
	if (role === "review_merge") {
		const reviewColumn = board.columns.find((column) => column.id === "review");
		return reviewColumn?.cards.map((card) => card.id) ?? [];
	}
	return board.columns.flatMap((column) =>
		column.cards.filter((card) => (card.threadId ?? DEFAULT_SPRINT_THREAD_ID) === threadId).map((card) => card.id),
	);
}

// Compact roster entry for a peer sprint lane (resolves its persona personaKey-first).
function toScopeSibling(thread: RuntimeBoardThread): HomeAgentScopeSibling {
	const persona = resolveThreadPersona({ name: thread.name, personaKey: thread.personaKey });
	return {
		threadId: thread.id,
		name: thread.name,
		...(persona ? { persona: { key: persona.key, title: persona.title, tagline: persona.tagline } } : {}),
	};
}

// Resolve the lane scope for a home-agent session id against the current board.
// Returns null when the id is not a home-agent session id. Unknown thread ids
// fall back to a sprint lane named after the id (legacy/raced boards).
export function resolveHomeAgentScope(taskId: string, board: RuntimeBoardData): HomeAgentScope | null {
	const parsed = parseHomeAgentSessionId(taskId);
	if (!parsed) {
		return null;
	}
	const thread = board.threads.find((candidate) => candidate.id === parsed.threadId);
	const role: RuntimeBoardThreadRole = thread?.role ?? "sprint";
	const name = thread?.name ?? parsed.threadId;
	const personaKey = thread?.personaKey;
	// The roster of OTHER sprint lanes, so an agent can consult the right specialist
	// (rendered into the prompt in a later phase).
	const siblings = board.threads
		.filter((candidate) => candidate.role === "sprint" && candidate.id !== parsed.threadId)
		.map(toScopeSibling);
	return {
		role,
		threadId: parsed.threadId,
		name,
		taskIds: collectLaneTaskIds(board, parsed.threadId, role),
		...(personaKey ? { personaKey } : {}),
		siblings,
	};
}

// Build a lane scope for a thread id WITHOUT consulting the board. Used when the
// live board can't be read (e.g. a headless Jarvis query whose board load failed)
// so the agent is still hard-scoped to the requested lane. The review/merge lane
// is global; every other id is treated as a sprint lane. `taskIds` is empty since
// the lane contents are unknown without the board.
export function synthesizeHomeAgentScope(threadId: string): HomeAgentScope {
	const role: RuntimeBoardThreadRole = threadId === REVIEW_MERGE_THREAD_ID ? "review_merge" : "sprint";
	return { role, threadId, name: threadId, taskIds: [] };
}

// The env injected onto the home-agent session so any Kanban CLI commands it
// spawns inherit the lane scope as the `--thread-id` default.
export function resolveHomeAgentScopeEnv(scope: HomeAgentScope | null | undefined): Record<string, string> {
	if (!scope) {
		return {};
	}
	return {
		[KANBAN_THREAD_SCOPE_ENV]: scope.threadId,
		[KANBAN_THREAD_ROLE_ENV]: scope.role,
	};
}
