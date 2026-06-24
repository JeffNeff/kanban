import { describe, expect, it } from "vitest";

import {
	buildReviewMergePrompt,
	buildTaskGitActionPrompt,
	TASK_GIT_BASE_REF_PROMPT_VARIABLE,
	TASK_GIT_TASK_ID_PROMPT_VARIABLE,
} from "@/git-actions/build-task-git-action-prompt";

const WORKSPACE_INFO = {
	taskId: "task-123",
	path: "/tmp/task-123",
	exists: true,
	baseRef: "main",
	branch: null,
	isDetached: true,
	headCommit: "abc123",
} as const;

describe("buildTaskGitActionPrompt", () => {
	it("interpolates the shared base ref variable into custom templates", () => {
		expect(
			buildTaskGitActionPrompt({
				action: "commit",
				workspaceInfo: {
					taskId: "task-123",
					path: "/tmp/task-123",
					exists: true,
					baseRef: "main",
					branch: null,
					isDetached: true,
					headCommit: "abc123",
				},
				templates: {
					commitPromptTemplate: `Commit onto ${TASK_GIT_BASE_REF_PROMPT_VARIABLE.token}.`,
				},
			}),
		).toBe("Commit onto main.");
	});

	it("falls back to the default action prompt when no template is configured", () => {
		expect(
			buildTaskGitActionPrompt({
				action: "pr",
				workspaceInfo: {
					taskId: "task-123",
					path: "/tmp/task-123",
					exists: true,
					baseRef: "main",
					branch: null,
					isDetached: true,
					headCommit: "abc123",
				},
			}),
		).toBe("Handle this pull request action using the provided git context.");
	});
});

describe("buildReviewMergePrompt", () => {
	it("interpolates both base ref and task id into the review/merge template", () => {
		expect(
			buildReviewMergePrompt({
				taskId: "task-999",
				workspaceInfo: WORKSPACE_INFO,
				templates: {
					reviewMergePromptTemplate: `Review ${TASK_GIT_TASK_ID_PROMPT_VARIABLE.token} onto ${TASK_GIT_BASE_REF_PROMPT_VARIABLE.token}.`,
				},
			}),
		).toBe("Review task-999 onto main.");
	});

	it("falls back to the default review/merge template", () => {
		expect(
			buildReviewMergePrompt({
				taskId: "task-999",
				workspaceInfo: WORKSPACE_INFO,
				templates: { reviewMergePromptTemplateDefault: "Default review of {{task_id}} onto {{base_ref}}." },
			}),
		).toBe("Default review of task-999 onto main.");
	});
});
