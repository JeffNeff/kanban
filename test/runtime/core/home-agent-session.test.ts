import { describe, expect, it } from "vitest";

import {
	createHomeAgentSessionId,
	getHomeAgentThreadId,
	HOME_AGENT_SESSION_PREFIX,
	isHomeAgentSessionId,
	isHomeAgentSessionIdForWorkspace,
	parseHomeAgentSessionId,
} from "../../../src/core/home-agent-session";

describe("home agent session id", () => {
	it("composes a thread-scoped id from workspace, thread, and agent", () => {
		const id = createHomeAgentSessionId("workspace-1", "sprint-alpha", "cline");
		expect(id).toBe(`${HOME_AGENT_SESSION_PREFIX}workspace-1:sprint-alpha:cline`);
	});

	it("round-trips a 3-segment id through parse", () => {
		const id = createHomeAgentSessionId("workspace-1", "sprint-alpha", "claude");
		expect(parseHomeAgentSessionId(id)).toEqual({
			workspaceId: "workspace-1",
			threadId: "sprint-alpha",
			agentId: "claude",
		});
	});

	it("maps a legacy 2-segment id onto the default sprint thread", () => {
		const legacyId = `${HOME_AGENT_SESSION_PREFIX}workspace-1:cline`;
		expect(parseHomeAgentSessionId(legacyId)).toEqual({
			workspaceId: "workspace-1",
			threadId: "sprint-default",
			agentId: "cline",
		});
	});

	it("rejects ids that are not home agent sessions", () => {
		expect(parseHomeAgentSessionId("task-123")).toBeNull();
		expect(parseHomeAgentSessionId("workspace-1:sprint-alpha:cline")).toBeNull();
	});

	it("rejects malformed home agent ids", () => {
		// Too few / too many segments.
		expect(parseHomeAgentSessionId(`${HOME_AGENT_SESSION_PREFIX}workspace-1`)).toBeNull();
		expect(parseHomeAgentSessionId(`${HOME_AGENT_SESSION_PREFIX}ws:thread:claude:extra`)).toBeNull();
		// Empty segments.
		expect(parseHomeAgentSessionId(`${HOME_AGENT_SESSION_PREFIX}ws::claude`)).toBeNull();
		expect(parseHomeAgentSessionId(`${HOME_AGENT_SESSION_PREFIX}:sprint:claude`)).toBeNull();
		// Unknown agent id.
		expect(parseHomeAgentSessionId(`${HOME_AGENT_SESSION_PREFIX}ws:sprint:nope`)).toBeNull();
		expect(parseHomeAgentSessionId(`${HOME_AGENT_SESSION_PREFIX}ws:nope`)).toBeNull();
	});

	it("exposes the thread id of a parsed session, null otherwise", () => {
		expect(getHomeAgentThreadId(createHomeAgentSessionId("ws", "sprint-beta", "codex"))).toBe("sprint-beta");
		expect(getHomeAgentThreadId(`${HOME_AGENT_SESSION_PREFIX}ws:codex`)).toBe("sprint-default");
		expect(getHomeAgentThreadId("not-a-home-agent")).toBeNull();
		expect(getHomeAgentThreadId(`${HOME_AGENT_SESSION_PREFIX}ws:bad-agent`)).toBeNull();
	});

	it("keeps prefix guards behavior-stable across the new segment", () => {
		const id = createHomeAgentSessionId("workspace-1", "sprint-alpha", "cline");
		expect(isHomeAgentSessionId(id)).toBe(true);
		expect(isHomeAgentSessionIdForWorkspace(id, "workspace-1")).toBe(true);
		expect(isHomeAgentSessionIdForWorkspace(id, "workspace-2")).toBe(false);
	});
});
