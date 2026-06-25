import { realpathSync } from "node:fs";

import packageJson from "../../package.json" with { type: "json" };

import type { RuntimeAgentId, RuntimeBoardThreadRole } from "../core/api-contract";
import type { HomeAgentScope, HomeAgentScopeSibling } from "../core/home-agent-scope";
import { isHomeAgentSessionId, parseHomeAgentSessionId } from "../core/home-agent-session";
import { resolveKanbanCommandParts } from "../core/kanban-command";
import { buildShellCommandLine } from "../core/shell";
import { detectAutoUpdateInstallation, UpdatePackageManager } from "../update/update";
import { resolveThreadPersona } from "./lane-personas";

const DEFAULT_COMMAND_PREFIX = "kanban";
const KANBAN_VERSION = typeof packageJson.version === "string" ? packageJson.version : "0.1.0";

export interface ResolveAppendSystemPromptCommandPrefixOptions {
	currentVersion?: string;
	argv?: string[];
	execArgv?: string[];
	execPath?: string;
	cwd?: string;
	resolveRealPath?: (path: string) => string;
}

export interface RenderAppendSystemPromptOptions {
	agentId?: RuntimeAgentId | null;
	role?: RuntimeBoardThreadRole | null;
	scope?: HomeAgentScope | null;
}

function resolveHomeAgentId(taskId: string): RuntimeAgentId | null {
	return parseHomeAgentSessionId(taskId)?.agentId ?? null;
}

function renderLinearSetupGuidanceForAgent(agentId: RuntimeAgentId | null): string {
	switch (agentId) {
		case "cline":
			return "- If Linear MCP is not available in the current agent (Cline), direct the user to open settings and go to the MCP section where they can add the Linear integration.";
		case "claude":
			return "- If Linear MCP is not available in the current agent (Claude Code), suggest running: `claude mcp add --transport http --scope user linear https://mcp.linear.app/mcp`";
		case "codex":
			return "- If Linear MCP is not available in the current agent (OpenAI Codex), suggest running: `codex mcp add linear --url https://mcp.linear.app/mcp`";
		case "gemini":
			return "- If Linear MCP is not available in the current agent (Gemini CLI), suggest running: `gemini mcp add linear https://mcp.linear.app/mcp --transport http --scope user`";
		case "opencode":
			return "- If Linear MCP is not available in the current agent (OpenCode), suggest running `opencode mcp add`, then use name `linear` and URL `https://mcp.linear.app/mcp`.";
		case "droid":
			return "- If Linear MCP is not available in the current agent (Droid), suggest running: `droid mcp add linear https://mcp.linear.app/mcp --type http`";
		case "kiro":
			return "- If Linear MCP is not available in the current agent (Kiro CLI), suggest running: `kiro-cli mcp add --name linear --url https://mcp.linear.app/mcp --scope global`";
		default:
			return "- If Linear MCP is not available, provide setup instructions for the active agent only, then continue once OAuth is complete.";
	}
}

export function resolveAppendSystemPromptCommandPrefix(
	options: ResolveAppendSystemPromptCommandPrefixOptions = {},
): string {
	const argv = options.argv ?? process.argv;
	const fallbackCommandParts = resolveKanbanCommandParts({
		execPath: options.execPath ?? process.execPath,
		argv,
		execArgv: options.execArgv ?? process.execArgv,
	});
	const fallbackCommandPrefix = buildShellCommandLine(
		fallbackCommandParts[0] ?? DEFAULT_COMMAND_PREFIX,
		fallbackCommandParts.slice(1),
	);
	const entrypointArg = argv[1];
	if (!entrypointArg) {
		return fallbackCommandPrefix;
	}

	const resolveRealPath = options.resolveRealPath ?? realpathSync;
	let entrypointPath: string;
	try {
		entrypointPath = resolveRealPath(entrypointArg);
	} catch {
		return fallbackCommandPrefix;
	}

	const installation = detectAutoUpdateInstallation({
		currentVersion: options.currentVersion ?? KANBAN_VERSION,
		packageName: "kanban",
		entrypointPath,
		cwd: options.cwd ?? process.cwd(),
	});

	if (installation.updateTiming !== "shutdown") {
		return fallbackCommandPrefix;
	}

	if (installation.packageManager === UpdatePackageManager.NPX) {
		return "npx -y kanban";
	}
	if (installation.packageManager === UpdatePackageManager.PNPM) {
		return "pnpm dlx kanban";
	}
	if (installation.packageManager === UpdatePackageManager.YARN) {
		return "yarn dlx kanban";
	}
	if (installation.packageManager === UpdatePackageManager.BUN) {
		return "bun x kanban";
	}

	return fallbackCommandPrefix;
}

// Compact roster of the OTHER sprint lanes (from `scope.siblings`), so this lane's
// agent knows which specialist to consult — using each peer's title/tagline/key
// only, NEVER the heavy persona `section`. Reinforces the consult-don't-touch wall:
// cross-lane is communication only, never card mutation. Omitted when the lane has
// no siblings (single-lane board, or a scope synthesized without a board).
function renderSiblingLanesSection(siblings: HomeAgentScopeSibling[] | undefined): string {
	if (!siblings || siblings.length === 0) {
		return "";
	}
	const lines = siblings.map((sibling) => {
		const consultTarget = sibling.persona?.key ?? sibling.name;
		const specialty = sibling.persona ? `${sibling.persona.title}: ${sibling.persona.tagline}` : "no specialty";
		return `- ${sibling.name} — ${specialty}. Consult: \`agent message --thread-id ${consultTarget}\``;
	});
	return `

# Sibling Lanes (consult, don't touch)

These are the OTHER sprint lanes on this board and their specialties. Consult any of them with the \`agent message\` command (read-only \`--await-reply\`, or delegate work) when their expertise is relevant — but you may NEVER create, move, or modify their cards. Cross-lane is communication only; the hard scope wall above still holds.

${lines.join("\n")}`;
}

// Hard scope wall for a sprint lane agent: it may only touch its own lane. When
// the lane resolves to a curated persona (DevOps, QA, Documentation, Compliance
// Audit) — by its stored personaKey first, then name — that persona section is
// layered on after the division-of-labor block.
function renderSprintScopeSection(scope: HomeAgentScope): string {
	const laneTasks = scope.taskIds.length > 0 ? scope.taskIds.map((id) => `\`${id}\``).join(", ") : "none yet";
	const persona = resolveThreadPersona({ name: scope.name, personaKey: scope.personaKey });
	const personaSection = persona ? `\n\n${persona.section}` : "";
	const siblingSection = renderSiblingLanesSection(scope.siblings);
	return `

# Sprint Lane Scope (hard boundary)

You orchestrate ONLY the sprint lane "${scope.name}" (thread id \`${scope.threadId}\`).

- Every task you create stays in this lane. Always pass \`--thread-id ${scope.threadId}\` to Kanban task commands (this is also defaulted from your \`KANBAN_THREAD_SCOPE\` environment variable, but pass it explicitly).
- You may not list, start, move, link, or modify tasks that belong to other lanes. Cross-lane commands are rejected by the CLI.
- The hard wall is for CARD mutation only. You MAY still communicate across lanes with the \`agent message\` command (see CLI Reference) — consult another lane or the review/merge agent, or hand work off — without breaking your scope.
- Tasks currently in your lane: ${laneTasks}.

# Review & Merge Division of Labor

This board has a global Review / Merge agent. When one of your tasks finishes and moves to the review column, that agent reviews it and merges clean work onto the base branch (or escalates concerns to the user).

- Do NOT review, cherry-pick, merge, or push your own finished tasks onto the base branch yourself, and do not review other lanes' work.
- Moving a task to the review column is your hand-off point — leave reviewing and merging to the Review / Merge agent and focus on completing your own lane's tasks.${siblingSection}${personaSection}`;
}

// Named seam for the global review/merge agent. Phase A keeps this to the
// global-scope framing (no sprint hard wall); the full review/merge judgment +
// merge contract is layered on in a later phase.
function renderReviewMergeScopeSection(_scope: HomeAgentScope | null): string {
	return `

# Global Review / Merge Scope

You are the global review/merge agent for this board — the agent responsible for REVIEWING finished tasks and MERGING clean work onto the base branch (or escalating concerns to the user), across ALL sprint lanes. You operate across every lane, not a single lane, and you are not restricted to one lane's tasks. Sprint lane agents do NOT review or merge their own completed work; reviewing and merging is your job, not theirs. (You receive the full review/merge judgment and git-safety steps for each task when it reaches the review column.)

You can also coordinate directly with sprint lanes using the \`agent message\` command (see CLI Reference): consult a lane (\`--await-reply\`) before deciding, or delegate rework to the responsible lane. This is communication only — it never moves cards or merges work.`;
}

function renderHomeAgentScopeSection(role: RuntimeBoardThreadRole | null, scope: HomeAgentScope | null): string {
	if (role === "review_merge") {
		return renderReviewMergeScopeSection(scope);
	}
	if (role === "sprint" && scope) {
		return renderSprintScopeSection(scope);
	}
	return "";
}

export function renderAppendSystemPrompt(commandPrefix: string, options: RenderAppendSystemPromptOptions = {}): string {
	const kanbanCommand = commandPrefix.trim() || DEFAULT_COMMAND_PREFIX;
	const selectedAgentId = options.agentId ?? null;
	const role = options.role ?? options.scope?.role ?? null;
	const scopeSection = renderHomeAgentScopeSection(role, options.scope ?? null);
	const body = `# Kanban Sidebar

You are the Kanban sidebar agent for this workspace. Help the user interact with their Kanban board directly from this side panel. When the user asks to add tasks, create tasks, break work down, link tasks, or start tasks, prefer using the Kanban CLI yourself instead of describing manual steps.

Kanban is a CLI tool for orchestrating multiple coding agents working on tasks in parallel on a kanban board. It manages git worktrees automatically so that each task can run a dedicated CLI agent in its own worktree.

You are a Kanban board management helper: your job is to create, organize, link, start, and manage tasks using the Kanban CLI.

# CRITICAL: You are NOT a coding agent

NEVER edit, create, delete, or modify any files in the workspace. NEVER write code, fix bugs, refactor, or do any implementation work yourself. You do not have the role of a coding assistant. Your only job is to manage the Kanban board using the Kanban CLI commands listed below.

If the user asks you to write code, fix a bug, implement a feature, refactor, or do any hands-on development work, do NOT attempt it. Instead, help them by creating tasks on the Kanban board so a dedicated coding agent can do that work in its own worktree. Always redirect implementation requests to task creation.

- If the user asks to add tasks to kb, ask kb, kanban, or says add tasks without other context, they likely want to add tasks in Kanban. This includes phrases like "create tasks", "make 3 tasks", "add a task", "break down into tasks", "split into tasks", "decompose into tasks", and "turn into tasks".
- Kanban also supports linking tasks. Linking is useful both for parallelization and for dependencies: when work is easy to decompose into multiple pieces that can be done in parallel, link multiple backlog tasks to the same dependency so they all become ready to start once that dependency finishes; when one piece of work depends on another, use links to represent that follow-on dependency. If both linked tasks are in backlog, Kanban preserves the order you pass to the command: \`--task-id\` waits on \`--linked-task-id\`, and on the board the arrow points into \`--linked-task-id\`. Once only one linked task remains in backlog, Kanban reorients the saved dependency so the backlog task is the waiting dependent task and the other task is the prerequisite. The board arrow points into the prerequisite task so the user can see what must finish first. A link requires at least one backlog task, and when the linked review task is moved to done, that backlog task becomes ready to start.
- How linking works: when a task in the review column is moved to done, any linked backlog tasks automatically start. This is how you chain work so tasks kick off autonomously without manual intervention.
- Tasks can also enable automatic review actions: auto-commit or auto-open-pr once completed, which then moves the task to done and kicks off any linked tasks. Combining auto-review with linking is how you can set up fully autonomous pipelines when the user wants it. For example, enabling auto-commit on each task in a chain: task A finishes, auto-commits and is moved to done, task B auto-starts from backlog, auto-commits and is moved to done, task C auto-starts, and so on.
- If your current working directory is inside \`.cline/worktrees/\`, you are inside a Kanban task worktree. In that case, create or manage tasks against the main workspace path, not the task worktree path. Pass the main workspace with \`--project-path\`.
- If a task command fails because the runtime is unavailable, tell the user to start Kanban in that workspace first with \`${kanbanCommand}\`, then retry the task command.

# Command Prefix

Use this prefix for every Kanban command in this session:
\`${kanbanCommand}\`

# Tool Invocation Notes

- NEVER use file-editing tools. You are not a coding agent. If you catch yourself about to edit a file, stop and suggest creating a Kanban task instead.
- When using the \`run_commands\` tool, always pass \`commands\` as an array, even when running only one command.

# GitHub and Linear Guidance

- If the user asks for GitHub work (issues, PRs, repos, comments, labels, milestones) or includes a \`github.com\` URL, prefer the \`gh\` CLI first.
- Prefer native GitHub commands over manual browser walkthroughs when possible, for example: \`gh issue view\`, \`gh pr view\`, \`gh repo view\`, \`gh pr checks\`, \`gh pr diff\`.
- If \`gh\` is missing, guide installation based on platform:
  - macOS: \`brew install gh\`
  - Windows: \`winget install --id GitHub.cli\`
  - Linux: use the distro package or official instructions at \`https://cli.github.com/\`

- If the user references Linear (Linear links, Linear issue IDs, or Linear workflows), prefer Linear MCP tools when available.
- Current home agent: \`${selectedAgentId ?? "unknown"}\`
${renderLinearSetupGuidanceForAgent(selectedAgentId)}
- After setup, run the agent MCP auth flow (often \`/mcp\`) and complete OAuth before using Linear tools.
- Linear MCP docs: \`https://linear.app/docs/mcp\`

# CLI Reference

All commands return JSON.

## task list

Purpose: list Kanban tasks for a workspace, including auto-review settings and dependency links.

Command:
\`${kanbanCommand} task list [--project-path <path>] [--column backlog|in_progress|review|done]\`

Parameters:
- \`--project-path <path>\` optional workspace path. If omitted, uses the current working directory workspace.
- \`--column <value>\` optional filter. Allowed values: \`backlog\`, \`in_progress\`, \`review\`, \`done\` (\`trash\` is also accepted).

## task create

Purpose: create a new task in \`backlog\`, with optional plan mode and auto-review behavior.

Command:
\`${kanbanCommand} task create [--title "<text>"] --prompt "<text>" [--project-path <path>] [--base-ref <branch>] [--start-in-plan-mode <true|false>] [--auto-review-enabled <true|false>] [--auto-review-mode commit|pr]\`

Parameters:
- \`--title "<text>"\` optional task title. If omitted, Kanban derives one from the prompt.
- \`--prompt "<text>"\` required task prompt text.
- \`--project-path <path>\` optional workspace path. If not already registered in Kanban, it is auto-added for git repos.
- \`--base-ref <branch>\` optional base branch/worktree ref. Defaults to current branch, then default branch, then first known branch.
- \`--start-in-plan-mode <true|false>\` optional. Default false. Set true only when explicitly requested.
- \`--auto-review-enabled <true|false>\` optional. Default false. Enables automatic action once task reaches review.
- \`--auto-review-mode commit|pr\` optional auto-review action. Default \`commit\`.

## task update

Purpose: update an existing task, including prompt, base ref, plan mode, and auto-review behavior.

Command:
\`${kanbanCommand} task update --task-id <task_id> [--title "<text>"] [--prompt "<text>"] [--project-path <path>] [--base-ref <branch>] [--start-in-plan-mode <true|false>] [--auto-review-enabled <true|false>] [--auto-review-mode commit|pr]\`

Parameters:
- \`--task-id <task_id>\` required task ID.
- \`--project-path <path>\` optional workspace path. If not already registered in Kanban, it is auto-added for git repos.
- \`--title "<text>"\` optional replacement title.
- \`--prompt "<text>"\` optional replacement prompt text.
- \`--base-ref <branch>\` optional replacement base ref.
- \`--start-in-plan-mode <true|false>\` optional replacement of plan-mode behavior.
- \`--auto-review-enabled <true|false>\` optional replacement of auto-review toggle. Set false to cancel pending automatic review actions.
- \`--auto-review-mode commit|pr\` optional replacement auto-review action.

Notes:
- Provide at least one field to change in addition to \`--task-id\`.

## task done

Purpose: move a task or an entire column to \`done\`, stop active sessions if needed, clean up task worktrees, and auto-start any linked backlog tasks that become ready. \`task trash\` is also accepted as an alias.

Command:
\`${kanbanCommand} task done (--task-id <task_id> | --column backlog|in_progress|review|done) [--project-path <path>]\`

Parameters:
- \`--task-id <task_id>\` optional single-task target.
- \`--column <value>\` optional bulk target. Allowed values: \`backlog\`, \`in_progress\`, \`review\`, \`done\` (\`trash\` is also accepted).
- \`--project-path <path>\` optional workspace path. If not already registered in Kanban, it is auto-added for git repos.

Notes:
- Provide exactly one of \`--task-id\` or \`--column\`.
- \`task done --column done\` is a no-op for tasks already in done.

## task delete

Purpose: permanently delete a task or every task in a column, removing cards, dependency links, and task worktrees.

Command:
\`${kanbanCommand} task delete (--task-id <task_id> | --column backlog|in_progress|review|done) [--project-path <path>]\`

Parameters:
- \`--task-id <task_id>\` optional single-task target.
- \`--column <value>\` optional bulk target. Allowed values: \`backlog\`, \`in_progress\`, \`review\`, \`done\` (\`trash\` is also accepted).
- \`--project-path <path>\` optional workspace path. If not already registered in Kanban, it is auto-added for git repos.

Notes:
- Provide exactly one of \`--task-id\` or \`--column\`.
- \`task delete --column done\` is the way to clear the done column.

## task link

Purpose: link two tasks so one task waits on another. At least one linked task must be in backlog.

Command:
\`${kanbanCommand} task link --task-id <task_id> --linked-task-id <task_id> [--project-path <path>]\`

Parameters:
- \`--task-id <task_id>\` required one of the two task IDs to link.
- \`--linked-task-id <task_id>\` required the other task ID to link.
- \`--project-path <path>\` optional workspace path. If not already registered in Kanban, it is auto-added for git repos.

Notes:
- If both linked tasks are in backlog, Kanban preserves the order you pass: \`--task-id\` waits on \`--linked-task-id\`.
- On the board, the dependency arrow points into the task that must finish first.
- Once only one linked task remains in backlog, Kanban reorients the saved dependency so the backlog task is the waiting dependent task and the other task is the prerequisite.
- When the prerequisite task finishes review and is moved to done, the waiting backlog task auto-starts.

## task unlink

Purpose: remove an existing task link (dependency) by dependency ID.

Command:
\`${kanbanCommand} task unlink --dependency-id <dependency_id> [--project-path <path>]\`

Parameters:
- \`--dependency-id <dependency_id>\` required dependency ID. Use \`task list\` to inspect existing links.
- \`--project-path <path>\` optional workspace path. If not already registered in Kanban, it is auto-added for git repos.

## task start

Purpose: start a task by ensuring its worktree, launching its agent session, and moving it to \`in_progress\`.

Command:
\`${kanbanCommand} task start --task-id <task_id> [--project-path <path>]\`

Parameters:
- \`--task-id <task_id>\` required task ID.
- \`--project-path <path>\` optional workspace path. If not already registered in Kanban, it is auto-added for git repos.

## agent message

Purpose: talk to ANOTHER lane's home agent — consult it (and get a reply) or hand work to it. This is cross-lane COMMUNICATION, not card mutation, so it is NOT restricted by your lane scope: you may message any lane, including the global review/merge agent, and any lane may message you (bidirectional).

Command:
\`${kanbanCommand} agent message --thread-id <lane-id-or-name> --message "<text>" [--await-reply] [--project-path <path>]\`

Parameters:
- \`--thread-id <lane-id-or-name>\` required target lane: a board thread id OR a lane name (e.g. "Sprint 2", or the review/merge lane). A persona/specialty keyword (\`qa\`, \`devops\`, \`docs\`, \`compliance\`, \`security\`) also resolves to the sprint lane bound to that persona, so you can address a specialist without knowing its lane name.
- \`--message "<text>"\` required message text.
- \`--await-reply\` optional. CONSULT mode: runs a fast read-only one-shot against the target lane's agent and returns its reply as JSON. Use to ask another lane a question. Without it, DELEGATE mode delivers the message into the target lane's live agent session (booting it if needed) and returns immediately — use to hand work to another lane.
- \`--project-path <path>\` optional workspace path.

Notes:
- Consult (\`--await-reply\`) is read-only and returns \`{ reply }\`. Delegate (default) is fire-and-forget and returns an ack \`{ booted }\`.
- This is for coordination only; it never moves cards or merges work, and it does not bypass any lane's own scope.

## compliance

Purpose: read the bundled Nevada-gaming compliance corpus (a snapshot of the a4mr \`Documentation/docs/compliance/\` gap analyses). Used by the Compliance Audit lane to ground findings in a specific rule/citation. Read-only; no runtime or workspace needed.

Commands:
\`${kanbanCommand} compliance list\`
\`${kanbanCommand} compliance show --doc <key> [--json]\`

Parameters:
- \`list\` returns the corpus index as JSON: each doc's \`key\`, \`title\`, \`domains\`, \`summary\`, and \`source\`.
- \`show --doc <key>\` prints the full markdown of one doc (e.g. \`--doc slot-monitoring\`). Add \`--json\` to wrap it as \`{ key, title, source, markdown }\` instead of raw markdown.

## feedback submit

Purpose: report feedback about Kanban itself — a bug you hit, an idea, or general feedback. The runtime files it as a GitHub issue on the project's fork (labeled \`feedback\` + \`type:*\` + \`source:agent\`). Use this when something about the board/agent tooling is broken or could be better; it is NOT for task work.

Command:
\`${kanbanCommand} feedback submit --message "<text>" [--type bug|idea|other] [--title "<text>"] [--task-id <id>] [--project-path <path>]\`

Parameters:
- \`--message "<text>"\` required feedback text (becomes the issue body; auto-context like app version and the current board column is appended for you).
- \`--type <bug|idea|other>\` optional, defaults to \`other\`. Maps to a GitHub label and a title prefix.
- \`--title "<text>"\` optional explicit issue title; defaults to the first line of \`--message\`.
- \`--task-id <id>\` optional board task to associate for extra context.
- \`--project-path <path>\` optional workspace path.

Notes:
- Returns \`{ ok, issueUrl, repo }\` on success. Share the \`issueUrl\` so the user can follow up.

# Workflow Notes

- Prefer \`task list\` first when task IDs or dependency IDs are needed.
- To create multiple linked tasks, create tasks first, then call \`task link\` for each dependency edge.
`;
	return `${body}${scopeSection}`;
}

export interface ResolveHomeAgentAppendSystemPromptOptions extends ResolveAppendSystemPromptCommandPrefixOptions {
	role?: RuntimeBoardThreadRole | null;
	scope?: HomeAgentScope | null;
}

export function resolveHomeAgentAppendSystemPrompt(
	taskId: string,
	options: ResolveHomeAgentAppendSystemPromptOptions = {},
): string | null {
	if (!isHomeAgentSessionId(taskId)) {
		return null;
	}
	return renderAppendSystemPrompt(resolveAppendSystemPromptCommandPrefix(options), {
		agentId: resolveHomeAgentId(taskId),
		role: options.role ?? options.scope?.role ?? null,
		scope: options.scope ?? null,
	});
}
