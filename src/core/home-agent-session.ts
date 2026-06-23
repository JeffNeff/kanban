import { type RuntimeAgentId, runtimeAgentIdSchema } from "./api-contract";
import { DEFAULT_SPRINT_THREAD_ID } from "./task-board-mutations";

// The home sidebar agent panel is not backed by a real task card.
// We mint a synthetic home agent session id so the existing task-scoped
// runtime APIs can manage its chat and terminal lifecycle without creating
// a worktree-backed task. Home sidebar sessions should use a stable synthetic
// task id so refreshes and session reloads can reconnect to the same chat.
const HOME_AGENT_SESSION_NAMESPACE = "__home_agent__";

export const HOME_AGENT_SESSION_PREFIX = `${HOME_AGENT_SESSION_NAMESPACE}:`;

// The home agent session id carries a board-thread discriminator so a single
// workspace can run one sidebar agent per sprint lane. Layout after the
// namespace prefix is `WORKSPACE:THREAD:AGENT`. The thread id charset excludes
// the `:` separator (and the workspace id never contains one), so the segments
// split unambiguously.
export interface ParsedHomeAgentSessionId {
	workspaceId: string;
	threadId: string;
	agentId: RuntimeAgentId;
}

export function createHomeAgentSessionId(workspaceId: string, threadId: string, agentId: RuntimeAgentId): string {
	return `${HOME_AGENT_SESSION_PREFIX}${workspaceId}:${threadId}:${agentId}`;
}

export function parseHomeAgentSessionId(sessionId: string): ParsedHomeAgentSessionId | null {
	if (!isHomeAgentSessionId(sessionId)) {
		return null;
	}
	const segments = sessionId.slice(HOME_AGENT_SESSION_PREFIX.length).split(":");

	let workspaceId: string | undefined;
	let threadId: string | undefined;
	let rawAgentId: string | undefined;
	if (segments.length === 3) {
		[workspaceId, threadId, rawAgentId] = segments;
	} else if (segments.length === 2) {
		// Legacy 2-segment ids (`WORKSPACE:AGENT`) predate board threads. Map them
		// onto the default sprint lane so persisted Cline sidebar sessions and chat
		// history minted before this change stay reachable.
		[workspaceId, rawAgentId] = segments;
		threadId = DEFAULT_SPRINT_THREAD_ID;
	} else {
		return null;
	}

	if (!workspaceId || !threadId || !rawAgentId) {
		return null;
	}
	const parsedAgentId = runtimeAgentIdSchema.safeParse(rawAgentId);
	if (!parsedAgentId.success) {
		return null;
	}
	return { workspaceId, threadId, agentId: parsedAgentId.data };
}

export function getHomeAgentThreadId(sessionId: string): string | null {
	return parseHomeAgentSessionId(sessionId)?.threadId ?? null;
}

export function isHomeAgentSessionId(sessionId: string): boolean {
	return sessionId.startsWith(HOME_AGENT_SESSION_PREFIX);
}

export function isHomeAgentSessionIdForWorkspace(sessionId: string, workspaceId: string): boolean {
	return sessionId.startsWith(`${HOME_AGENT_SESSION_PREFIX}${workspaceId}:`);
}
