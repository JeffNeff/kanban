// `kanban feedback submit`: file feedback as a GitHub issue on the fork.
//
// This is the AGENT-facing surface for feedback (the human surface is the web-UI
// dialog). Any terminal/home agent — or a script — can run it to report a bug,
// an idea, or general feedback. It is COMMUNICATION, not card mutation, so it is
// not gated by the sprint-lane card scope wall.
//
// Like every other `kanban` sub-command it talks to the runtime over tRPC (auth
// via the internal CLI token injected by `getRuntimeFetch`); the runtime-side
// feedback service owns repo resolution and the gh/REST posting (see
// src/feedback/feedback-service.ts).

import type { Command } from "commander";

import type { RuntimeFeedbackType } from "../core/api-contract";
import { createRuntimeTrpcClient, type JsonRecord, resolveRuntimeWorkspace, runJsonCommand } from "./runtime-cli";

const FEEDBACK_TYPES: readonly RuntimeFeedbackType[] = ["bug", "idea", "other"];

function normalizeFeedbackType(value: string | undefined): RuntimeFeedbackType {
	const lowered = (value ?? "other").trim().toLowerCase();
	return (FEEDBACK_TYPES as readonly string[]).includes(lowered) ? (lowered as RuntimeFeedbackType) : "other";
}

async function runSubmitFeedback(input: {
	cwd: string;
	message: string;
	type: string | undefined;
	title?: string;
	taskId?: string;
	projectPath?: string;
}): Promise<JsonRecord> {
	const message = input.message.trim();
	if (!message) {
		throw new Error("feedback submit requires a non-empty --message.");
	}
	// The runtime must already know this workspace (an agent is running in it), so
	// do not auto-create it.
	const workspace = await resolveRuntimeWorkspace(input.projectPath, input.cwd, {
		autoCreateIfMissing: false,
	});
	const runtimeClient = createRuntimeTrpcClient(workspace.workspaceId);
	const title = input.title?.trim();
	const taskId = input.taskId?.trim();
	const result = await runtimeClient.runtime.submitFeedback.mutate({
		source: "agent",
		type: normalizeFeedbackType(input.type),
		body: message,
		...(title ? { title } : {}),
		...(taskId ? { taskId } : {}),
	});
	return {
		ok: result.ok,
		...(result.issueUrl ? { issueUrl: result.issueUrl } : {}),
		...(result.repo ? { repo: result.repo } : {}),
		...(result.via ? { via: result.via } : {}),
		workspacePath: workspace.repoPath,
		...(result.error ? { error: result.error } : {}),
	};
}

export function registerFeedbackCommand(program: Command): void {
	const feedback = program
		.command("feedback")
		.description("Submit feedback about Kanban (filed as a GitHub issue on the fork).");

	feedback
		.command("submit")
		.description("File feedback as a GitHub issue: a bug, an idea, or general feedback.")
		.requiredOption("--message <text>", "Feedback text (becomes the issue body).")
		.option("--type <bug|idea|other>", "Feedback type. Maps to a GitHub label and title prefix.", "other")
		.option("--title <text>", "Explicit issue title. Defaults to the first line of --message.")
		.option("--task-id <id>", "Associate the feedback with a board task for extra context.")
		.option("--project-path <path>", "Workspace path. Defaults to current directory workspace.")
		.action(
			async (options: { message: string; type?: string; title?: string; taskId?: string; projectPath?: string }) => {
				await runJsonCommand(
					async () =>
						await runSubmitFeedback({
							cwd: process.cwd(),
							message: options.message,
							type: options.type,
							title: options.title,
							taskId: options.taskId,
							projectPath: options.projectPath,
						}),
				);
			},
		);
}
