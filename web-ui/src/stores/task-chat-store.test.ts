import { afterEach, describe, expect, it } from "vitest";

import type { RuntimeTaskChatMessage } from "@/runtime/types";
import {
	applyTaskChatMessage,
	clearTaskChatMessages,
	getLatestTaskChatMessage,
	getTaskChatMessages,
	MAX_STREAMED_TASK_CHAT_MESSAGES,
	resetTaskChatStore,
} from "@/stores/task-chat-store";

function createMessage(id: string, overrides: Partial<RuntimeTaskChatMessage> = {}): RuntimeTaskChatMessage {
	return {
		id,
		role: "assistant",
		content: `Message ${id}`,
		createdAt: 1,
		...overrides,
	};
}

describe("task-chat-store", () => {
	afterEach(() => {
		resetTaskChatStore();
	});

	it("tracks streamed messages and the latest message per task", () => {
		applyTaskChatMessage("task-1", createMessage("m-1"));
		applyTaskChatMessage("task-1", createMessage("m-2"));
		applyTaskChatMessage("task-2", createMessage("other-1"));

		expect(getTaskChatMessages("task-1")?.map((message) => message.id)).toEqual(["m-1", "m-2"]);
		expect(getLatestTaskChatMessage("task-1")?.id).toBe("m-2");
		expect(getTaskChatMessages("task-2")?.map((message) => message.id)).toEqual(["other-1"]);
		expect(getTaskChatMessages("task-3")).toBeNull();
	});

	it("updates the newest message in place during streaming", () => {
		applyTaskChatMessage("task-1", createMessage("m-1"));
		applyTaskChatMessage("task-1", createMessage("m-1", { content: "Message m-1 (continued)" }));

		const messages = getTaskChatMessages("task-1");
		expect(messages?.map((message) => message.id)).toEqual(["m-1"]);
		expect(messages?.[0]?.content).toBe("Message m-1 (continued)");
	});

	it("updates an earlier message by id when a late update arrives", () => {
		applyTaskChatMessage("task-1", createMessage("tool-1", { role: "tool" }));
		applyTaskChatMessage("task-1", createMessage("m-2"));
		applyTaskChatMessage("task-1", createMessage("tool-1", { role: "tool", content: "Tool finished" }));

		const messages = getTaskChatMessages("task-1");
		expect(messages?.map((message) => message.id)).toEqual(["tool-1", "m-2"]);
		expect(messages?.[0]?.content).toBe("Tool finished");
	});

	it("keeps array identity stable for content-equal duplicate events", () => {
		applyTaskChatMessage("task-1", createMessage("m-1"));
		const firstSnapshot = getTaskChatMessages("task-1");

		applyTaskChatMessage("task-1", createMessage("m-1"));

		expect(getTaskChatMessages("task-1")).toBe(firstSnapshot);
	});

	it("caps retained streamed messages per task", () => {
		for (let index = 0; index < MAX_STREAMED_TASK_CHAT_MESSAGES + 5; index += 1) {
			applyTaskChatMessage("task-1", createMessage(`m-${index}`));
		}

		const messages = getTaskChatMessages("task-1");
		expect(messages).toHaveLength(MAX_STREAMED_TASK_CHAT_MESSAGES);
		expect(messages?.[0]?.id).toBe("m-5");
		expect(messages?.at(-1)?.id).toBe(`m-${MAX_STREAMED_TASK_CHAT_MESSAGES + 4}`);
	});

	it("clears a task to an explicit empty list and drops its latest message", () => {
		applyTaskChatMessage("task-1", createMessage("m-1"));

		clearTaskChatMessages("task-1");

		expect(getTaskChatMessages("task-1")).toEqual([]);
		expect(getLatestTaskChatMessage("task-1")).toBeNull();
	});

	it("resets all tasks back to the untracked state", () => {
		applyTaskChatMessage("task-1", createMessage("m-1"));
		applyTaskChatMessage("task-2", createMessage("m-2"));

		resetTaskChatStore();

		expect(getTaskChatMessages("task-1")).toBeNull();
		expect(getTaskChatMessages("task-2")).toBeNull();
		expect(getLatestTaskChatMessage("task-1")).toBeNull();
	});
});
