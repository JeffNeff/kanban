import { describe, expect, it } from "vitest";

import {
	classifyJarvisTool,
	isDestructiveJarvisTool,
	isJarvisToolName,
	JARVIS_TOOL_NAMES,
	listDestructiveJarvisTools,
	listSafeJarvisTools,
} from "../../../src/jarvis/jarvis-tool-policy";

describe("jarvis-tool-policy", () => {
	it("classifies the destructive board mutations (archive done, stop agent, delete) as destructive", () => {
		for (const tool of ["mark_task_done", "stop_task", "delete_task", "approve_merge"] as const) {
			expect(isDestructiveJarvisTool(tool)).toBe(true);
			expect(classifyJarvisTool(tool)).toBe("destructive");
		}
	});

	it("classifies read and non-destructive mutation tools as safe", () => {
		for (const tool of [
			"get_board_state",
			"list_tasks",
			"get_work_status",
			"get_task_activity",
			"create_task",
			"start_task",
			"move_task",
			"link_tasks",
			"unlink_tasks",
			"send_agent_message",
			"ask_kanban_agent",
			"list_threads",
			"ask_thread_agent",
			"review_merge_task",
		] as const) {
			expect(isDestructiveJarvisTool(tool)).toBe(false);
			expect(classifyJarvisTool(tool)).toBe("safe");
		}
	});

	it("partitions the full registry into safe and destructive with no overlap", () => {
		const safe = listSafeJarvisTools();
		const destructive = listDestructiveJarvisTools();
		expect(new Set([...safe, ...destructive])).toEqual(new Set(JARVIS_TOOL_NAMES));
		expect(safe.some((tool) => destructive.includes(tool))).toBe(false);
		expect(destructive.length).toBeGreaterThan(0);
	});

	it("recognizes known tool names and rejects unknown ones", () => {
		expect(isJarvisToolName("mark_task_done")).toBe(true);
		expect(isJarvisToolName("get_board_state")).toBe(true);
		expect(isJarvisToolName("rm_-rf")).toBe(false);
		expect(isJarvisToolName("")).toBe(false);
	});
});
