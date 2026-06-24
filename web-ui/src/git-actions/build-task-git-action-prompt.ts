import type { RuntimeTaskAutoReviewMode, RuntimeTaskWorkspaceInfoResponse } from "@/runtime/types";

export type TaskGitAction = Extract<RuntimeTaskAutoReviewMode, "commit" | "pr">;

interface TaskGitPromptVariable {
	key: string;
	token: string;
	description: string;
}

export const TASK_GIT_BASE_REF_PROMPT_VARIABLE: TaskGitPromptVariable = {
	key: "base_ref",
	token: "{{base_ref}}",
	description: "the branch this task worktree was created from",
};

export const TASK_GIT_TASK_ID_PROMPT_VARIABLE: TaskGitPromptVariable = {
	key: "task_id",
	token: "{{task_id}}",
	description: "the id of the task under review",
};

export interface TaskGitPromptTemplates {
	commitPromptTemplate?: string | null;
	openPrPromptTemplate?: string | null;
	reviewMergePromptTemplate?: string | null;
	commitPromptTemplateDefault?: string | null;
	openPrPromptTemplateDefault?: string | null;
	reviewMergePromptTemplateDefault?: string | null;
}

interface BuildTaskGitActionPromptInput {
	action: TaskGitAction;
	workspaceInfo: RuntimeTaskWorkspaceInfoResponse;
	templates?: TaskGitPromptTemplates | null;
}

function resolveTemplate(action: TaskGitAction, templates?: TaskGitPromptTemplates | null): string {
	if (action === "commit") {
		const template = templates?.commitPromptTemplate?.trim();
		if (template) {
			return template;
		}
		const defaultTemplate = templates?.commitPromptTemplateDefault?.trim();
		if (defaultTemplate) {
			return defaultTemplate;
		}
		return "Handle this commit action using the provided git context.";
	}
	const template = templates?.openPrPromptTemplate?.trim();
	if (template) {
		return template;
	}
	const defaultTemplate = templates?.openPrPromptTemplateDefault?.trim();
	if (defaultTemplate) {
		return defaultTemplate;
	}
	return "Handle this pull request action using the provided git context.";
}

function interpolateTemplate(template: string, variables: Record<string, string>): string {
	let result = template;
	for (const [key, value] of Object.entries(variables)) {
		result = result.replaceAll(`{{${key}}}`, value);
	}
	return result;
}

export function buildTaskGitActionPrompt(input: BuildTaskGitActionPromptInput): string {
	const variables: Record<string, string> = {
		[TASK_GIT_BASE_REF_PROMPT_VARIABLE.key]: input.workspaceInfo.baseRef,
		[TASK_GIT_TASK_ID_PROMPT_VARIABLE.key]: input.workspaceInfo.taskId,
	};
	const template = resolveTemplate(input.action, input.templates);
	return interpolateTemplate(template, variables);
}

interface BuildReviewMergePromptInput {
	taskId: string;
	workspaceInfo: RuntimeTaskWorkspaceInfoResponse;
	templates?: TaskGitPromptTemplates | null;
}

function resolveReviewMergeTemplate(templates?: TaskGitPromptTemplates | null): string {
	const template = templates?.reviewMergePromptTemplate?.trim();
	if (template) {
		return template;
	}
	const defaultTemplate = templates?.reviewMergePromptTemplateDefault?.trim();
	if (defaultTemplate) {
		return defaultTemplate;
	}
	return "Review the task diff against {{base_ref}} and either merge it or escalate using the documented sentinel blocks.";
}

// Prompt for the global review/merge agent. Interpolates both {{base_ref}} and
// {{task_id}} so the agent can target the task under review and its base branch.
export function buildReviewMergePrompt(input: BuildReviewMergePromptInput): string {
	const variables: Record<string, string> = {
		[TASK_GIT_BASE_REF_PROMPT_VARIABLE.key]: input.workspaceInfo.baseRef,
		[TASK_GIT_TASK_ID_PROMPT_VARIABLE.key]: input.taskId,
	};
	return interpolateTemplate(resolveReviewMergeTemplate(input.templates), variables);
}
