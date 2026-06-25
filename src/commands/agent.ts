// `kanban agent message`: agent-to-agent messaging across board lanes.
//
// Home agents (sprint-lane orchestrators and the global review/merge agent) can
// talk to each other through this command. It is deliberately COMMUNICATION, not
// card mutation, so it is NOT gated by the sprint-lane card scope wall
// (`task-thread-scope.ts`): any home agent may message any lane, bidirectionally
// (sprint↔sprint, sprint↔review/merge, review/merge↔sprint).
//
// Two modes:
//   • --await-reply (CONSULT): run a fast read-only one-shot against the target
//     lane's agent and return its reply as JSON. Use to ask another lane a
//     question ("is Sprint 2 done with the API client?").
//   • default (DELEGATE): deliver the message into the target lane's live
//     home-agent session — booting it if it is not running — so the real lane
//     agent (its worktree + context) acts on it. Fire-and-forget; prints an ack.
//     Use to hand work to another lane ("rework: …").
//
// Auth: the workspace-scoped tRPC client authenticates to the runtime with the
// internal CLI token (KANBAN_INTERNAL_AUTH_TOKEN), injected automatically by
// `getRuntimeFetch`, exactly like `kanban task …` and `kanban hooks ingest`.

import type { Command } from "commander";

import type { RuntimeBoardThread } from "../core/api-contract";
import { DEFAULT_SPRINT_THREAD_ID, REVIEW_MERGE_THREAD_ID } from "../core/task-board-mutations";
import { resolveThreadPersona } from "../prompts/lane-personas";
import { createRuntimeTrpcClient, type JsonRecord, resolveRuntimeWorkspace, runJsonCommand } from "./runtime-cli";

export type ResolveTargetThreadResult = { ok: true; threadId: string; name: string } | { ok: false; error: string };

// Resolve the `--thread-id` value against the board's lanes. Precedence:
//   1. exact board-thread id,
//   2. exact lane name (case-insensitive),
//   3. persona key / specialty alias (sprint lanes only) — "qa", "devops",
//      "docs", "compliance", "security", … route to the sprint lane bound to that
//      persona, resolved by its STORED personaKey first so a lane renamed away
//      from its persona name still matches,
//   4. the well-known fixed lane ids (review/merge, default sprint), accepted even
//      when the board read could not enumerate them so messaging the review/merge
//      agent always works,
//   5. otherwise an error.
// A persona keyword that two or more sprint lanes share is AMBIGUOUS — it returns
// a disambiguation error listing each candidate rather than silently picking one.
export function resolveTargetThreadId(
	target: string,
	threads: readonly RuntimeBoardThread[],
): ResolveTargetThreadResult {
	const trimmed = target.trim();
	if (!trimmed) {
		return { ok: false, error: "A target lane is required (--thread-id <id-or-name>)." };
	}
	const byId = threads.find((thread) => thread.id === trimmed);
	if (byId) {
		return { ok: true, threadId: byId.id, name: byId.name };
	}
	const lowered = trimmed.toLowerCase();
	const byName = threads.find((thread) => thread.name.trim().toLowerCase() === lowered);
	if (byName) {
		return { ok: true, threadId: byName.id, name: byName.name };
	}
	// Persona key/alias fallback (sprint lanes only). Personas never apply to the
	// review/merge lane, so it is excluded from the candidate set.
	const targetPersona = resolveThreadPersona({ name: trimmed });
	if (targetPersona) {
		const personaMatches = threads.filter(
			(thread) =>
				thread.role === "sprint" &&
				resolveThreadPersona({ name: thread.name, personaKey: thread.personaKey })?.key === targetPersona.key,
		);
		if (personaMatches.length === 1) {
			const [match] = personaMatches;
			return { ok: true, threadId: match.id, name: match.name };
		}
		if (personaMatches.length > 1) {
			const candidates = personaMatches.map((thread) => `"${thread.name}" (${thread.id})`).join(", ");
			return {
				ok: false,
				error: `Multiple lanes share the "${targetPersona.title}" persona: ${candidates}. Pass an exact lane id or name to disambiguate.`,
			};
		}
	}
	if (trimmed === REVIEW_MERGE_THREAD_ID || trimmed === DEFAULT_SPRINT_THREAD_ID) {
		return { ok: true, threadId: trimmed, name: trimmed };
	}
	const available = threads
		.map((thread) => {
			const persona = resolveThreadPersona({ name: thread.name, personaKey: thread.personaKey });
			return `"${thread.name}" (${thread.id}) — ${persona ? persona.title : "no persona"}`;
		})
		.join(", ");
	return {
		ok: false,
		error: `No board lane matches "${target}". Available lanes: ${available || "none"}.`,
	};
}

async function runAgentMessage(input: {
	cwd: string;
	target: string;
	message: string;
	awaitReply: boolean;
	projectPath?: string;
}): Promise<JsonRecord> {
	const message = input.message.trim();
	if (!message) {
		throw new Error("agent message requires a non-empty --message.");
	}
	// The runtime must already know this workspace (a home agent is running in it),
	// so do not auto-create it.
	const workspace = await resolveRuntimeWorkspace(input.projectPath, input.cwd, {
		autoCreateIfMissing: false,
	});
	const runtimeClient = createRuntimeTrpcClient(workspace.workspaceId);
	const state = await runtimeClient.workspace.getState.query();
	const resolved = resolveTargetThreadId(input.target, state.board.threads);
	if (!resolved.ok) {
		throw new Error(resolved.error);
	}

	if (input.awaitReply) {
		// CONSULT: read-only one-shot against the target lane's agent. bypass the
		// Jarvis voice-mode gate — voice mode is irrelevant to an agent consult.
		const reply = await runtimeClient.runtime.askJarvisHomeAgent.mutate({
			message,
			threadId: resolved.threadId,
			bypassVoiceModeGate: true,
		});
		return {
			ok: reply.ok,
			mode: "consult",
			threadId: resolved.threadId,
			lane: resolved.name,
			reply: reply.reply,
			workspacePath: workspace.repoPath,
			...(reply.timedOut ? { timedOut: true } : {}),
			...(reply.error ? { error: reply.error } : {}),
		};
	}

	// DELEGATE: deliver the message into the target lane's live home-agent session
	// (booting it if needed). Fire-and-forget ack.
	const delivered = await runtimeClient.runtime.deliverThreadAgentMessage.mutate({
		threadId: resolved.threadId,
		message,
	});
	return {
		ok: delivered.ok,
		mode: "delegate",
		threadId: resolved.threadId,
		lane: resolved.name,
		sessionId: delivered.sessionId,
		booted: delivered.booted,
		workspacePath: workspace.repoPath,
		...(delivered.error ? { error: delivered.error } : {}),
	};
}

export function registerAgentCommand(program: Command): void {
	const agent = program
		.command("agent")
		.description("Agent-to-agent messaging between Kanban board lanes (home agents).");

	agent
		.command("message")
		.description(
			"Message another lane's home agent: consult it with --await-reply (get a reply), or delegate work to it (default, fire-and-forget).",
		)
		.requiredOption("--thread-id <idOrName>", "Target lane: a board thread id OR a lane name (review/merge allowed).")
		.requiredOption("--message <text>", "Message text to send.")
		.option("--await-reply", "Consult mode: run a read-only one-shot and return the lane agent's reply.", false)
		.option("--project-path <path>", "Workspace path. Defaults to current directory workspace.")
		.action(async (options: { threadId: string; message: string; awaitReply?: boolean; projectPath?: string }) => {
			await runJsonCommand(
				async () =>
					await runAgentMessage({
						cwd: process.cwd(),
						target: options.threadId,
						message: options.message,
						awaitReply: options.awaitReply === true,
						projectPath: options.projectPath,
					}),
			);
		});
}
