import { describe, expect, it } from "vitest";

import {
	parseHookIngestRequest,
	parseJarvisHomeAgentAskRequest,
	parseTaskSessionStartRequest,
	parseThreadAgentMessageRequest,
	parseWorkspaceFileSearchRequest,
} from "../../src/core/api-validation";

describe("parseWorkspaceFileSearchRequest", () => {
	it("parses q and limit", () => {
		const parsed = parseWorkspaceFileSearchRequest(new URLSearchParams({ q: "  src/runtime ", limit: "25" }));
		expect(parsed).toEqual({
			query: "src/runtime",
			limit: 25,
		});
	});

	it("treats missing q as empty query", () => {
		const parsed = parseWorkspaceFileSearchRequest(new URLSearchParams({ limit: "10" }));
		expect(parsed).toEqual({
			query: "",
		});
	});

	it("does not accept legacy query alias", () => {
		const parsed = parseWorkspaceFileSearchRequest(new URLSearchParams({ query: "legacy" }));
		expect(parsed).toEqual({
			query: "",
		});
	});

	it("throws when limit is invalid", () => {
		expect(() => {
			parseWorkspaceFileSearchRequest(new URLSearchParams({ q: "board", limit: "0" }));
		}).toThrow("Invalid file search limit parameter.");
	});
});

describe("parseHookIngestRequest", () => {
	it("parses and trims task and workspace identifiers", () => {
		const parsed = parseHookIngestRequest({
			taskId: "  task-123  ",
			workspaceId: "  workspace-456  ",
			event: "to_review",
			metadata: {
				source: " claude ",
				activityText: " Using Read ",
			},
		});
		expect(parsed).toEqual({
			taskId: "task-123",
			workspaceId: "workspace-456",
			event: "to_review",
			metadata: {
				source: "claude",
				activityText: "Using Read",
				hookEventName: undefined,
				toolName: undefined,
				finalMessage: undefined,
				notificationType: undefined,
			},
		});
	});

	it("throws when workspaceId is missing", () => {
		expect(() => {
			parseHookIngestRequest({
				taskId: "task-1",
				workspaceId: "   ",
				event: "to_review",
			});
		}).toThrow("Missing workspaceId");
	});
});

describe("parseTaskSessionStartRequest", () => {
	it("parses resumeFromTrash and trims task identifiers", () => {
		const parsed = parseTaskSessionStartRequest({
			taskId: "  task-1  ",
			prompt: "",
			baseRef: "  main  ",
			resumeFromTrash: true,
		});
		expect(parsed).toEqual({
			taskId: "task-1",
			prompt: "",
			baseRef: "main",
			resumeFromTrash: true,
		});
	});
});

describe("parseJarvisHomeAgentAskRequest", () => {
	it("trims the message and forwards bypassVoiceModeGate when set", () => {
		expect(
			parseJarvisHomeAgentAskRequest({
				message: "  status?  ",
				threadId: "  sprint-2  ",
				bypassVoiceModeGate: true,
			}),
		).toEqual({ message: "status?", threadId: "sprint-2", bypassVoiceModeGate: true });
	});

	it("omits bypassVoiceModeGate for ordinary (Jarvis voice) asks", () => {
		expect(parseJarvisHomeAgentAskRequest({ message: "hi" })).toEqual({ message: "hi" });
	});

	it("rejects an empty message", () => {
		expect(() => parseJarvisHomeAgentAskRequest({ message: "   " })).toThrow();
	});
});

describe("parseThreadAgentMessageRequest", () => {
	it("trims the target thread id and message", () => {
		expect(parseThreadAgentMessageRequest({ threadId: "  review-merge  ", message: "  rework: x  " })).toEqual({
			threadId: "review-merge",
			message: "rework: x",
		});
	});

	it("rejects an empty thread id or message", () => {
		expect(() => parseThreadAgentMessageRequest({ threadId: "  ", message: "hi" })).toThrow();
		expect(() => parseThreadAgentMessageRequest({ threadId: "sprint-2", message: "   " })).toThrow();
	});
});
