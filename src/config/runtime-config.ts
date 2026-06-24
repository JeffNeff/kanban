// Persists Kanban-owned runtime preferences on disk.
// This module should store Kanban settings such as selected agents,
// shortcuts, and prompt templates, not SDK-owned Cline secrets or OAuth data.
import { readFile, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { getRuntimeAgentCatalogEntry, isRuntimeAgentLaunchSupported } from "../core/agent-catalog";
import type { RuntimeAgentId, RuntimeJarvisRealtimeProvider, RuntimeProjectShortcut } from "../core/api-contract";
import { type LockRequest, lockedFileSystem } from "../fs/locked-file-system";
import { detectInstalledCommands } from "../terminal/agent-registry";
import { areRuntimeProjectShortcutsEqual } from "./shortcut-utils";

interface RuntimeGlobalConfigFileShape {
	selectedAgentId?: RuntimeAgentId;
	selectedShortcutLabel?: string;
	agentAutonomousModeEnabled?: boolean;
	readyForReviewNotificationsEnabled?: boolean;
	commitPromptTemplate?: string;
	openPrPromptTemplate?: string;
	reviewMergePromptTemplate?: string;
	jarvisEnabled?: boolean;
	jarvisRealtimeProvider?: RuntimeJarvisRealtimeProvider;
	jarvisRealtimeModel?: string;
	jarvisVertexRegion?: string;
	jarvisVoice?: string;
	jarvisProactiveEnabled?: boolean;
	jarvisAllowDestructiveActions?: boolean;
}

interface RuntimeProjectConfigFileShape {
	shortcuts?: RuntimeProjectShortcut[];
}

export interface RuntimeConfigState {
	globalConfigPath: string;
	projectConfigPath: string | null;
	selectedAgentId: RuntimeAgentId;
	selectedShortcutLabel: string | null;
	agentAutonomousModeEnabled: boolean;
	readyForReviewNotificationsEnabled: boolean;
	shortcuts: RuntimeProjectShortcut[];
	commitPromptTemplate: string;
	openPrPromptTemplate: string;
	reviewMergePromptTemplate: string;
	commitPromptTemplateDefault: string;
	openPrPromptTemplateDefault: string;
	reviewMergePromptTemplateDefault: string;
	jarvisEnabled: boolean;
	jarvisRealtimeProvider: RuntimeJarvisRealtimeProvider;
	jarvisRealtimeModel: string;
	jarvisVertexRegion: string;
	jarvisVoice: string;
	jarvisProactiveEnabled: boolean;
	jarvisAllowDestructiveActions: boolean;
}

export interface RuntimeConfigUpdateInput {
	selectedAgentId?: RuntimeAgentId;
	selectedShortcutLabel?: string | null;
	agentAutonomousModeEnabled?: boolean;
	readyForReviewNotificationsEnabled?: boolean;
	shortcuts?: RuntimeProjectShortcut[];
	commitPromptTemplate?: string;
	openPrPromptTemplate?: string;
	reviewMergePromptTemplate?: string;
	jarvisEnabled?: boolean;
	jarvisRealtimeProvider?: RuntimeJarvisRealtimeProvider;
	jarvisRealtimeModel?: string;
	jarvisVertexRegion?: string;
	jarvisVoice?: string;
	jarvisProactiveEnabled?: boolean;
	jarvisAllowDestructiveActions?: boolean;
}

const RUNTIME_HOME_PARENT_DIR = ".cline";
const RUNTIME_HOME_DIR = "kanban";
const CONFIG_FILENAME = "config.json";
const PROJECT_CONFIG_PARENT_DIR = ".cline";
const PROJECT_CONFIG_DIR = "kanban";
const PROJECT_CONFIG_FILENAME = "config.json";
const DEFAULT_AGENT_ID: RuntimeAgentId = "cline";
const AUTO_SELECT_AGENT_PRIORITY: readonly RuntimeAgentId[] = ["claude", "codex", "droid", "kiro"];
const DEFAULT_AGENT_AUTONOMOUS_MODE_ENABLED = true;
const DEFAULT_READY_FOR_REVIEW_NOTIFICATIONS_ENABLED = true;
const DEFAULT_JARVIS_ENABLED = false;
const DEFAULT_JARVIS_REALTIME_PROVIDER: RuntimeJarvisRealtimeProvider = "gemini-live";
const DEFAULT_JARVIS_REALTIME_MODEL = "";
// Empty by default: resolution falls through to the JARVIS_VERTEX_REGION env var
// and then the us-central1 default (see resolveVertexRegion in jarvis-vertex-live).
const DEFAULT_JARVIS_VERTEX_REGION = "";
const DEFAULT_JARVIS_VOICE = "";
const DEFAULT_JARVIS_PROACTIVE_ENABLED = false;
// Destructive voice actions are ON by default; safety is enforced per-action by
// the browser dispatcher's spoken-confirmation gate. This flag is a kill switch
// the user can turn off to disable destructive voice actions entirely.
const DEFAULT_JARVIS_ALLOW_DESTRUCTIVE_ACTIONS = true;
const DEFAULT_COMMIT_PROMPT_TEMPLATE = `You are in a worktree on a detached HEAD. When you are finished with the task, commit the working changes onto {{base_ref}}.

- Do not run destructive commands: git reset --hard, git clean -fdx, git worktree remove, rm/mv on repository paths.
- Do not edit files outside git workflows unless required for conflict resolution.
- Preserve any pre-existing user uncommitted changes in the base worktree.

Steps:
1. In the current task worktree, stage and create a commit for the pending task changes.
2. Find where {{base_ref}} is checked out:
   - Run: git worktree list --porcelain
   - If branch {{base_ref}} is checked out in path P, use that P.
   - If not checked out anywhere, use current worktree as P by checking out {{base_ref}} there.
3. In P, verify current branch is {{base_ref}}.
4. If P has uncommitted changes, stash them: git -C P stash push -u -m "kanban-pre-cherry-pick"
5. Cherry-pick the task commit into P. If this fails because .git/index.lock exists, wait briefly for any active git process to finish. If the lock remains and no git process is active, treat the lock as stale, remove it, and retry.
6. If cherry-pick conflicts, resolve carefully, preserving both the intended task changes and existing user edits.
7. If step 4 created a new stash entry, restore that stash with: git -C P stash pop <stash-ref>
8. If stash pop conflicts, resolve them while preserving pre-existing user edits.
9. Report:
   - Final commit hash
   - Final commit message
   - Whether stash was used
   - Whether conflicts were resolved
   - Any remaining manual follow-up needed`;
const DEFAULT_OPEN_PR_PROMPT_TEMPLATE = `You are in a worktree on a detached HEAD. When you are finished with the task, open a pull request against {{base_ref}}.

- Do not run destructive commands: git reset --hard, git clean -fdx, git worktree remove, rm/mv on repository paths.
- Do not modify the base worktree.
- Keep all PR preparation in the current task worktree.

Steps:
1. Ensure all intended changes are committed in the current task worktree.
2. If currently on detached HEAD, create a branch at the current commit in this worktree.
3. Push the branch to origin and set upstream.
4. Create a pull request with base {{base_ref}} and head as the pushed branch (use gh CLI if available).
5. If a pull request already exists for the same head and base, return that existing PR URL instead of creating a duplicate.
6. If PR creation is blocked, explain exactly why and provide the exact commands to complete it manually.
7. Report:
   - PR title: PR URL
   - Base branch
   - Head branch
   - Any follow-up needed`;
const DEFAULT_REVIEW_MERGE_PROMPT_TEMPLATE = `You are the global review/merge agent. Review the completed task {{task_id}} and decide whether to merge it onto {{base_ref}}.

Inspect the task's diff against {{base_ref}} (e.g. \`git diff {{base_ref}}...HEAD\` in the task worktree). Judge it the way a careful human reviewer would.

MAJOR contention means anything a careful human would block on:
- breaks the build or obvious tests
- security issues or committed secrets
- deletes or rewrites unrelated code
- contradicts the task's stated intent
- leftover debug/TODO scaffolding
- risky architecture that needs a human decision

Style nits and subjective preferences are NOT major contention — do not block on them.

If there is NO major contention, merge it under these git-safety rules:
- Do not run destructive commands: git reset --hard, git clean -fdx, git worktree remove, rm/mv on repository paths.
- Do not edit files outside git workflows unless required for conflict resolution.
- Preserve any pre-existing user uncommitted changes in the base worktree.
Steps:
1. In the task worktree, stage and commit any pending task changes.
2. Find where {{base_ref}} is checked out (git worktree list --porcelain); if not checked out anywhere, check it out in the current worktree as path P.
3. In P, verify the current branch is {{base_ref}}.
4. If P has uncommitted changes, stash them: git -C P stash push -u -m "kanban-pre-cherry-pick".
5. Cherry-pick the task commit into P. If .git/index.lock blocks it, wait for any active git process; if the lock is stale, remove it and retry.
6. If step 4 stashed, restore it: git -C P stash pop <stash-ref>.
7. After a clean merge, emit EXACTLY ONE fenced block and nothing else after it:
\`\`\`kanban:review-merged
{"taskId":"{{task_id}}","mergedCommit":"<final commit hash on {{base_ref}}>"}
\`\`\`

If there IS major contention, do NOT touch {{base_ref}} (no commit, no cherry-pick). Emit EXACTLY ONE fenced block:
\`\`\`kanban:review-escalation
{"taskId":"{{task_id}}","severity":"blocker"|"concern","summary":"<one spoken sentence>","points":[{"file":"<path or omit>","detail":"<what and why>"}],"suggestedAction":"user_review"|"rework"|"needs_decision"}
\`\`\`

If the cherry-pick hits a conflict you cannot resolve safely, abort it, leave {{base_ref}} untouched, and emit a blocker escalation instead.

Cross-lane coordination (optional, communication only — never a substitute for the merge/escalation decision above):
- You may message any sprint lane's agent directly. This does NOT touch {{base_ref}} and is not bound by lane scope; it is for coordination only and never replaces emitting your one block.
- Before deciding, you MAY consult the lane that produced the task to clarify intent: \`kanban agent message --thread-id <lane> --message "<question>" --await-reply\` returns that lane agent's reply as JSON.
- When there IS contention and the right fix is rework by the lane (suggestedAction "rework"), you MAY ALSO hand the rework back to that lane: \`kanban agent message --thread-id <lane> --message "rework: <what to change and why>"\` (fire-and-forget). Still emit the escalation block — delegating rework does not merge the task and does not replace the block.
- Default behavior is unchanged: merge when there is no major contention, escalate when there is. The git-safety rules above always apply.

Emit exactly one block (merged OR escalation) per review.`;

export function pickBestInstalledAgentIdFromDetected(detectedCommands: readonly string[]): RuntimeAgentId | null {
	const detected = new Set(detectedCommands);
	for (const agentId of AUTO_SELECT_AGENT_PRIORITY) {
		const catalogEntry = getRuntimeAgentCatalogEntry(agentId);
		const binary = catalogEntry?.binary ?? agentId;
		if (detected.has(binary) || detected.has(agentId)) {
			return agentId;
		}
	}
	return null;
}

function getRuntimeHomePath(): string {
	return join(homedir(), RUNTIME_HOME_PARENT_DIR, RUNTIME_HOME_DIR);
}

function normalizeAgentId(agentId: RuntimeAgentId | string | null | undefined): RuntimeAgentId {
	if (
		(agentId === "claude" ||
			agentId === "codex" ||
			agentId === "gemini" ||
			agentId === "opencode" ||
			agentId === "droid" ||
			agentId === "kiro" ||
			agentId === "cline") &&
		isRuntimeAgentLaunchSupported(agentId)
	) {
		return agentId;
	}
	return DEFAULT_AGENT_ID;
}

function pickBestInstalledAgentId(): RuntimeAgentId | null {
	return pickBestInstalledAgentIdFromDetected(detectInstalledCommands());
}

function normalizeShortcut(shortcut: RuntimeProjectShortcut): RuntimeProjectShortcut | null {
	if (!shortcut || typeof shortcut !== "object") {
		return null;
	}

	const label = typeof shortcut.label === "string" ? shortcut.label.trim() : "";
	const command = typeof shortcut.command === "string" ? shortcut.command.trim() : "";
	const icon = typeof shortcut.icon === "string" ? shortcut.icon.trim() : "";

	if (!label || !command) {
		return null;
	}

	return {
		label,
		command,
		icon: icon || undefined,
	};
}

function normalizeShortcuts(shortcuts: RuntimeProjectShortcut[] | null | undefined): RuntimeProjectShortcut[] {
	if (!Array.isArray(shortcuts)) {
		return [];
	}
	const normalized: RuntimeProjectShortcut[] = [];
	for (const shortcut of shortcuts) {
		const parsed = normalizeShortcut(shortcut);
		if (parsed) {
			normalized.push(parsed);
		}
	}
	return normalized;
}

function normalizePromptTemplate(value: unknown, fallback: string): string {
	if (typeof value !== "string") {
		return fallback;
	}
	const normalized = value.trim();
	return normalized.length > 0 ? value : fallback;
}

function normalizeBoolean(value: unknown, fallback: boolean): boolean {
	if (typeof value === "boolean") {
		return value;
	}
	return fallback;
}

function normalizeJarvisProvider(value: unknown): RuntimeJarvisRealtimeProvider {
	if (value === "gemini-live" || value === "openai-realtime") {
		return value;
	}
	return DEFAULT_JARVIS_REALTIME_PROVIDER;
}

function normalizeJarvisText(value: unknown, fallback: string): string {
	return typeof value === "string" ? value : fallback;
}

function normalizeShortcutLabel(value: unknown): string | null {
	if (typeof value !== "string") {
		return null;
	}
	const normalized = value.trim();
	return normalized.length > 0 ? normalized : null;
}

function hasOwnKey<T extends object>(value: T | null, key: keyof T): boolean {
	if (!value) {
		return false;
	}
	return Object.hasOwn(value, key);
}

export function getRuntimeGlobalConfigPath(): string {
	return join(getRuntimeHomePath(), CONFIG_FILENAME);
}

export function getRuntimeProjectConfigPath(cwd: string): string {
	return join(resolve(cwd), PROJECT_CONFIG_PARENT_DIR, PROJECT_CONFIG_DIR, PROJECT_CONFIG_FILENAME);
}

interface RuntimeConfigPaths {
	globalConfigPath: string;
	projectConfigPath: string | null;
}

function normalizePathForComparison(path: string): string {
	const normalized = resolve(path).replaceAll("\\", "/");
	return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function resolveRuntimeConfigPaths(cwd: string | null): RuntimeConfigPaths {
	const globalConfigPath = getRuntimeGlobalConfigPath();
	if (cwd === null) {
		return {
			globalConfigPath,
			projectConfigPath: null,
		};
	}

	const normalizedCwd = normalizePathForComparison(cwd);
	const normalizedHome = normalizePathForComparison(homedir());
	if (normalizedCwd === normalizedHome) {
		return {
			globalConfigPath,
			projectConfigPath: null,
		};
	}

	return {
		globalConfigPath,
		projectConfigPath: getRuntimeProjectConfigPath(cwd),
	};
}

function getRuntimeConfigLockRequests(cwd: string | null): LockRequest[] {
	const paths = resolveRuntimeConfigPaths(cwd);
	const requests: LockRequest[] = [
		{
			path: paths.globalConfigPath,
			type: "file",
		},
	];
	if (paths.projectConfigPath) {
		requests.push({
			path: paths.projectConfigPath,
			type: "file",
		});
	}
	return requests;
}

function toRuntimeConfigState({
	globalConfigPath,
	projectConfigPath,
	globalConfig,
	projectConfig,
}: {
	globalConfigPath: string;
	projectConfigPath: string | null;
	globalConfig: RuntimeGlobalConfigFileShape | null;
	projectConfig: RuntimeProjectConfigFileShape | null;
}): RuntimeConfigState {
	return {
		globalConfigPath,
		projectConfigPath,
		selectedAgentId: normalizeAgentId(globalConfig?.selectedAgentId),
		selectedShortcutLabel: normalizeShortcutLabel(globalConfig?.selectedShortcutLabel),
		agentAutonomousModeEnabled: normalizeBoolean(
			globalConfig?.agentAutonomousModeEnabled,
			DEFAULT_AGENT_AUTONOMOUS_MODE_ENABLED,
		),
		readyForReviewNotificationsEnabled: normalizeBoolean(
			globalConfig?.readyForReviewNotificationsEnabled,
			DEFAULT_READY_FOR_REVIEW_NOTIFICATIONS_ENABLED,
		),
		shortcuts: normalizeShortcuts(projectConfig?.shortcuts),
		commitPromptTemplate: normalizePromptTemplate(globalConfig?.commitPromptTemplate, DEFAULT_COMMIT_PROMPT_TEMPLATE),
		openPrPromptTemplate: normalizePromptTemplate(
			globalConfig?.openPrPromptTemplate,
			DEFAULT_OPEN_PR_PROMPT_TEMPLATE,
		),
		reviewMergePromptTemplate: normalizePromptTemplate(
			globalConfig?.reviewMergePromptTemplate,
			DEFAULT_REVIEW_MERGE_PROMPT_TEMPLATE,
		),
		commitPromptTemplateDefault: DEFAULT_COMMIT_PROMPT_TEMPLATE,
		openPrPromptTemplateDefault: DEFAULT_OPEN_PR_PROMPT_TEMPLATE,
		reviewMergePromptTemplateDefault: DEFAULT_REVIEW_MERGE_PROMPT_TEMPLATE,
		jarvisEnabled: normalizeBoolean(globalConfig?.jarvisEnabled, DEFAULT_JARVIS_ENABLED),
		jarvisRealtimeProvider: normalizeJarvisProvider(globalConfig?.jarvisRealtimeProvider),
		jarvisRealtimeModel: normalizeJarvisText(globalConfig?.jarvisRealtimeModel, DEFAULT_JARVIS_REALTIME_MODEL),
		jarvisVertexRegion: normalizeJarvisText(globalConfig?.jarvisVertexRegion, DEFAULT_JARVIS_VERTEX_REGION),
		jarvisVoice: normalizeJarvisText(globalConfig?.jarvisVoice, DEFAULT_JARVIS_VOICE),
		jarvisProactiveEnabled: normalizeBoolean(globalConfig?.jarvisProactiveEnabled, DEFAULT_JARVIS_PROACTIVE_ENABLED),
		jarvisAllowDestructiveActions: normalizeBoolean(
			globalConfig?.jarvisAllowDestructiveActions,
			DEFAULT_JARVIS_ALLOW_DESTRUCTIVE_ACTIONS,
		),
	};
}

async function readRuntimeConfigFile<T>(configPath: string): Promise<T | null> {
	try {
		const raw = await readFile(configPath, "utf8");
		return JSON.parse(raw) as T;
	} catch {
		return null;
	}
}

async function writeRuntimeGlobalConfigFile(
	configPath: string,
	config: {
		selectedAgentId?: RuntimeAgentId;
		selectedShortcutLabel?: string | null;
		agentAutonomousModeEnabled?: boolean;
		readyForReviewNotificationsEnabled?: boolean;
		commitPromptTemplate?: string;
		openPrPromptTemplate?: string;
		reviewMergePromptTemplate?: string;
		jarvisEnabled?: boolean;
		jarvisRealtimeProvider?: RuntimeJarvisRealtimeProvider;
		jarvisRealtimeModel?: string;
		jarvisVertexRegion?: string;
		jarvisVoice?: string;
		jarvisProactiveEnabled?: boolean;
		jarvisAllowDestructiveActions?: boolean;
	},
): Promise<void> {
	const existing = await readRuntimeConfigFile<RuntimeGlobalConfigFileShape>(configPath);
	const selectedAgentId = config.selectedAgentId === undefined ? undefined : normalizeAgentId(config.selectedAgentId);
	const existingSelectedAgentId = hasOwnKey(existing, "selectedAgentId")
		? normalizeAgentId(existing?.selectedAgentId)
		: undefined;
	const selectedShortcutLabel =
		config.selectedShortcutLabel === undefined ? undefined : normalizeShortcutLabel(config.selectedShortcutLabel);
	const existingSelectedShortcutLabel = hasOwnKey(existing, "selectedShortcutLabel")
		? normalizeShortcutLabel(existing?.selectedShortcutLabel)
		: undefined;
	const agentAutonomousModeEnabled =
		config.agentAutonomousModeEnabled === undefined
			? DEFAULT_AGENT_AUTONOMOUS_MODE_ENABLED
			: normalizeBoolean(config.agentAutonomousModeEnabled, DEFAULT_AGENT_AUTONOMOUS_MODE_ENABLED);
	const readyForReviewNotificationsEnabled =
		config.readyForReviewNotificationsEnabled === undefined
			? DEFAULT_READY_FOR_REVIEW_NOTIFICATIONS_ENABLED
			: normalizeBoolean(config.readyForReviewNotificationsEnabled, DEFAULT_READY_FOR_REVIEW_NOTIFICATIONS_ENABLED);
	const commitPromptTemplate =
		config.commitPromptTemplate === undefined
			? DEFAULT_COMMIT_PROMPT_TEMPLATE
			: normalizePromptTemplate(config.commitPromptTemplate, DEFAULT_COMMIT_PROMPT_TEMPLATE);
	const openPrPromptTemplate =
		config.openPrPromptTemplate === undefined
			? DEFAULT_OPEN_PR_PROMPT_TEMPLATE
			: normalizePromptTemplate(config.openPrPromptTemplate, DEFAULT_OPEN_PR_PROMPT_TEMPLATE);
	const reviewMergePromptTemplate =
		config.reviewMergePromptTemplate === undefined
			? DEFAULT_REVIEW_MERGE_PROMPT_TEMPLATE
			: normalizePromptTemplate(config.reviewMergePromptTemplate, DEFAULT_REVIEW_MERGE_PROMPT_TEMPLATE);
	const jarvisEnabled =
		config.jarvisEnabled === undefined
			? DEFAULT_JARVIS_ENABLED
			: normalizeBoolean(config.jarvisEnabled, DEFAULT_JARVIS_ENABLED);
	const jarvisRealtimeProvider =
		config.jarvisRealtimeProvider === undefined
			? DEFAULT_JARVIS_REALTIME_PROVIDER
			: normalizeJarvisProvider(config.jarvisRealtimeProvider);
	const jarvisRealtimeModel =
		config.jarvisRealtimeModel === undefined
			? DEFAULT_JARVIS_REALTIME_MODEL
			: normalizeJarvisText(config.jarvisRealtimeModel, DEFAULT_JARVIS_REALTIME_MODEL);
	const jarvisVertexRegion =
		config.jarvisVertexRegion === undefined
			? DEFAULT_JARVIS_VERTEX_REGION
			: normalizeJarvisText(config.jarvisVertexRegion, DEFAULT_JARVIS_VERTEX_REGION);
	const jarvisVoice =
		config.jarvisVoice === undefined
			? DEFAULT_JARVIS_VOICE
			: normalizeJarvisText(config.jarvisVoice, DEFAULT_JARVIS_VOICE);
	const jarvisProactiveEnabled =
		config.jarvisProactiveEnabled === undefined
			? DEFAULT_JARVIS_PROACTIVE_ENABLED
			: normalizeBoolean(config.jarvisProactiveEnabled, DEFAULT_JARVIS_PROACTIVE_ENABLED);
	const jarvisAllowDestructiveActions =
		config.jarvisAllowDestructiveActions === undefined
			? DEFAULT_JARVIS_ALLOW_DESTRUCTIVE_ACTIONS
			: normalizeBoolean(config.jarvisAllowDestructiveActions, DEFAULT_JARVIS_ALLOW_DESTRUCTIVE_ACTIONS);

	const payload: RuntimeGlobalConfigFileShape = {};
	if (selectedAgentId !== undefined) {
		if (hasOwnKey(existing, "selectedAgentId") || selectedAgentId !== DEFAULT_AGENT_ID) {
			payload.selectedAgentId = selectedAgentId;
		}
	} else if (existingSelectedAgentId !== undefined) {
		payload.selectedAgentId = existingSelectedAgentId;
	}
	if (selectedShortcutLabel !== undefined) {
		if (selectedShortcutLabel) {
			payload.selectedShortcutLabel = selectedShortcutLabel;
		}
	} else if (existingSelectedShortcutLabel) {
		payload.selectedShortcutLabel = existingSelectedShortcutLabel;
	}
	if (
		hasOwnKey(existing, "agentAutonomousModeEnabled") ||
		agentAutonomousModeEnabled !== DEFAULT_AGENT_AUTONOMOUS_MODE_ENABLED
	) {
		payload.agentAutonomousModeEnabled = agentAutonomousModeEnabled;
	}
	if (
		hasOwnKey(existing, "readyForReviewNotificationsEnabled") ||
		readyForReviewNotificationsEnabled !== DEFAULT_READY_FOR_REVIEW_NOTIFICATIONS_ENABLED
	) {
		payload.readyForReviewNotificationsEnabled = readyForReviewNotificationsEnabled;
	}
	if (hasOwnKey(existing, "commitPromptTemplate") || commitPromptTemplate !== DEFAULT_COMMIT_PROMPT_TEMPLATE) {
		payload.commitPromptTemplate = commitPromptTemplate;
	}
	if (hasOwnKey(existing, "openPrPromptTemplate") || openPrPromptTemplate !== DEFAULT_OPEN_PR_PROMPT_TEMPLATE) {
		payload.openPrPromptTemplate = openPrPromptTemplate;
	}
	if (
		hasOwnKey(existing, "reviewMergePromptTemplate") ||
		reviewMergePromptTemplate !== DEFAULT_REVIEW_MERGE_PROMPT_TEMPLATE
	) {
		payload.reviewMergePromptTemplate = reviewMergePromptTemplate;
	}
	if (hasOwnKey(existing, "jarvisEnabled") || jarvisEnabled !== DEFAULT_JARVIS_ENABLED) {
		payload.jarvisEnabled = jarvisEnabled;
	}
	if (hasOwnKey(existing, "jarvisRealtimeProvider") || jarvisRealtimeProvider !== DEFAULT_JARVIS_REALTIME_PROVIDER) {
		payload.jarvisRealtimeProvider = jarvisRealtimeProvider;
	}
	if (hasOwnKey(existing, "jarvisRealtimeModel") || jarvisRealtimeModel !== DEFAULT_JARVIS_REALTIME_MODEL) {
		payload.jarvisRealtimeModel = jarvisRealtimeModel;
	}
	if (hasOwnKey(existing, "jarvisVertexRegion") || jarvisVertexRegion !== DEFAULT_JARVIS_VERTEX_REGION) {
		payload.jarvisVertexRegion = jarvisVertexRegion;
	}
	if (hasOwnKey(existing, "jarvisVoice") || jarvisVoice !== DEFAULT_JARVIS_VOICE) {
		payload.jarvisVoice = jarvisVoice;
	}
	if (hasOwnKey(existing, "jarvisProactiveEnabled") || jarvisProactiveEnabled !== DEFAULT_JARVIS_PROACTIVE_ENABLED) {
		payload.jarvisProactiveEnabled = jarvisProactiveEnabled;
	}
	if (
		hasOwnKey(existing, "jarvisAllowDestructiveActions") ||
		jarvisAllowDestructiveActions !== DEFAULT_JARVIS_ALLOW_DESTRUCTIVE_ACTIONS
	) {
		payload.jarvisAllowDestructiveActions = jarvisAllowDestructiveActions;
	}

	await lockedFileSystem.writeJsonFileAtomic(configPath, payload, {
		lock: null,
	});
}

async function writeRuntimeProjectConfigFile(
	configPath: string | null,
	config: { shortcuts: RuntimeProjectShortcut[] },
): Promise<void> {
	const normalizedShortcuts = normalizeShortcuts(config.shortcuts);
	if (!configPath) {
		if (normalizedShortcuts.length > 0) {
			throw new Error("Cannot save project shortcuts without a selected project.");
		}
		return;
	}
	if (normalizedShortcuts.length === 0) {
		await rm(configPath, { force: true });
		try {
			await rm(dirname(configPath));
		} catch {
			// Ignore missing or non-empty project config directories.
		}
		return;
	}
	await lockedFileSystem.writeJsonFileAtomic(
		configPath,
		{
			shortcuts: normalizedShortcuts,
		} satisfies RuntimeProjectConfigFileShape,
		{
			lock: null,
		},
	);
}

interface RuntimeConfigFiles {
	globalConfigPath: string;
	projectConfigPath: string | null;
	globalConfig: RuntimeGlobalConfigFileShape | null;
	projectConfig: RuntimeProjectConfigFileShape | null;
}

async function readRuntimeConfigFiles(cwd: string | null): Promise<RuntimeConfigFiles> {
	const { globalConfigPath, projectConfigPath } = resolveRuntimeConfigPaths(cwd);
	return {
		globalConfigPath,
		projectConfigPath,
		globalConfig: await readRuntimeConfigFile<RuntimeGlobalConfigFileShape>(globalConfigPath),
		projectConfig: projectConfigPath
			? await readRuntimeConfigFile<RuntimeProjectConfigFileShape>(projectConfigPath)
			: null,
	};
}

async function loadRuntimeConfigLocked(cwd: string | null): Promise<RuntimeConfigState> {
	const configFiles = await readRuntimeConfigFiles(cwd);
	if (configFiles.globalConfig === null) {
		const autoSelectedAgentId = pickBestInstalledAgentId();
		if (autoSelectedAgentId) {
			await writeRuntimeGlobalConfigFile(configFiles.globalConfigPath, {
				selectedAgentId: autoSelectedAgentId,
			});
			configFiles.globalConfig = {
				selectedAgentId: autoSelectedAgentId,
			};
		}
	}
	return toRuntimeConfigState(configFiles);
}

function createRuntimeConfigStateFromValues(input: {
	globalConfigPath: string;
	projectConfigPath: string | null;
	selectedAgentId: RuntimeAgentId;
	selectedShortcutLabel: string | null;
	agentAutonomousModeEnabled: boolean;
	readyForReviewNotificationsEnabled: boolean;
	shortcuts: RuntimeProjectShortcut[];
	commitPromptTemplate: string;
	openPrPromptTemplate: string;
	reviewMergePromptTemplate: string;
	jarvisEnabled: boolean;
	jarvisRealtimeProvider: RuntimeJarvisRealtimeProvider;
	jarvisRealtimeModel: string;
	jarvisVertexRegion: string;
	jarvisVoice: string;
	jarvisProactiveEnabled: boolean;
	jarvisAllowDestructiveActions: boolean;
}): RuntimeConfigState {
	return {
		globalConfigPath: input.globalConfigPath,
		projectConfigPath: input.projectConfigPath,
		selectedAgentId: normalizeAgentId(input.selectedAgentId),
		selectedShortcutLabel: normalizeShortcutLabel(input.selectedShortcutLabel),
		agentAutonomousModeEnabled: normalizeBoolean(
			input.agentAutonomousModeEnabled,
			DEFAULT_AGENT_AUTONOMOUS_MODE_ENABLED,
		),
		readyForReviewNotificationsEnabled: normalizeBoolean(
			input.readyForReviewNotificationsEnabled,
			DEFAULT_READY_FOR_REVIEW_NOTIFICATIONS_ENABLED,
		),
		shortcuts: normalizeShortcuts(input.shortcuts),
		commitPromptTemplate: normalizePromptTemplate(input.commitPromptTemplate, DEFAULT_COMMIT_PROMPT_TEMPLATE),
		openPrPromptTemplate: normalizePromptTemplate(input.openPrPromptTemplate, DEFAULT_OPEN_PR_PROMPT_TEMPLATE),
		reviewMergePromptTemplate: normalizePromptTemplate(
			input.reviewMergePromptTemplate,
			DEFAULT_REVIEW_MERGE_PROMPT_TEMPLATE,
		),
		commitPromptTemplateDefault: DEFAULT_COMMIT_PROMPT_TEMPLATE,
		openPrPromptTemplateDefault: DEFAULT_OPEN_PR_PROMPT_TEMPLATE,
		reviewMergePromptTemplateDefault: DEFAULT_REVIEW_MERGE_PROMPT_TEMPLATE,
		jarvisEnabled: normalizeBoolean(input.jarvisEnabled, DEFAULT_JARVIS_ENABLED),
		jarvisRealtimeProvider: normalizeJarvisProvider(input.jarvisRealtimeProvider),
		jarvisRealtimeModel: normalizeJarvisText(input.jarvisRealtimeModel, DEFAULT_JARVIS_REALTIME_MODEL),
		jarvisVertexRegion: normalizeJarvisText(input.jarvisVertexRegion, DEFAULT_JARVIS_VERTEX_REGION),
		jarvisVoice: normalizeJarvisText(input.jarvisVoice, DEFAULT_JARVIS_VOICE),
		jarvisProactiveEnabled: normalizeBoolean(input.jarvisProactiveEnabled, DEFAULT_JARVIS_PROACTIVE_ENABLED),
		jarvisAllowDestructiveActions: normalizeBoolean(
			input.jarvisAllowDestructiveActions,
			DEFAULT_JARVIS_ALLOW_DESTRUCTIVE_ACTIONS,
		),
	};
}

export function toGlobalRuntimeConfigState(current: RuntimeConfigState): RuntimeConfigState {
	return createRuntimeConfigStateFromValues({
		globalConfigPath: current.globalConfigPath,
		projectConfigPath: null,
		selectedAgentId: current.selectedAgentId,
		selectedShortcutLabel: current.selectedShortcutLabel,
		agentAutonomousModeEnabled: current.agentAutonomousModeEnabled,
		readyForReviewNotificationsEnabled: current.readyForReviewNotificationsEnabled,
		shortcuts: [],
		commitPromptTemplate: current.commitPromptTemplate,
		openPrPromptTemplate: current.openPrPromptTemplate,
		reviewMergePromptTemplate: current.reviewMergePromptTemplate,
		jarvisEnabled: current.jarvisEnabled,
		jarvisRealtimeProvider: current.jarvisRealtimeProvider,
		jarvisRealtimeModel: current.jarvisRealtimeModel,
		jarvisVertexRegion: current.jarvisVertexRegion,
		jarvisVoice: current.jarvisVoice,
		jarvisProactiveEnabled: current.jarvisProactiveEnabled,
		jarvisAllowDestructiveActions: current.jarvisAllowDestructiveActions,
	});
}

export async function loadRuntimeConfig(cwd: string): Promise<RuntimeConfigState> {
	const configFiles = await readRuntimeConfigFiles(cwd);
	if (configFiles.globalConfig !== null) {
		return toRuntimeConfigState(configFiles);
	}
	return await lockedFileSystem.withLocks(
		getRuntimeConfigLockRequests(cwd),
		async () => await loadRuntimeConfigLocked(cwd),
	);
}

export async function loadGlobalRuntimeConfig(): Promise<RuntimeConfigState> {
	const configFiles = await readRuntimeConfigFiles(null);
	if (configFiles.globalConfig !== null) {
		return toRuntimeConfigState(configFiles);
	}
	return await lockedFileSystem.withLocks(
		getRuntimeConfigLockRequests(null),
		async () => await loadRuntimeConfigLocked(null),
	);
}

export async function saveRuntimeConfig(
	cwd: string,
	config: {
		selectedAgentId: RuntimeAgentId;
		selectedShortcutLabel: string | null;
		agentAutonomousModeEnabled: boolean;
		readyForReviewNotificationsEnabled: boolean;
		shortcuts: RuntimeProjectShortcut[];
		commitPromptTemplate: string;
		openPrPromptTemplate: string;
		reviewMergePromptTemplate: string;
		jarvisEnabled: boolean;
		jarvisRealtimeProvider: RuntimeJarvisRealtimeProvider;
		jarvisRealtimeModel: string;
		jarvisVertexRegion: string;
		jarvisVoice: string;
		jarvisProactiveEnabled: boolean;
		jarvisAllowDestructiveActions: boolean;
	},
): Promise<RuntimeConfigState> {
	const { globalConfigPath, projectConfigPath } = resolveRuntimeConfigPaths(cwd);
	return await lockedFileSystem.withLocks(getRuntimeConfigLockRequests(cwd), async () => {
		await writeRuntimeGlobalConfigFile(globalConfigPath, {
			selectedAgentId: config.selectedAgentId,
			selectedShortcutLabel: config.selectedShortcutLabel,
			agentAutonomousModeEnabled: config.agentAutonomousModeEnabled,
			readyForReviewNotificationsEnabled: config.readyForReviewNotificationsEnabled,
			commitPromptTemplate: config.commitPromptTemplate,
			openPrPromptTemplate: config.openPrPromptTemplate,
			reviewMergePromptTemplate: config.reviewMergePromptTemplate,
			jarvisEnabled: config.jarvisEnabled,
			jarvisRealtimeProvider: config.jarvisRealtimeProvider,
			jarvisRealtimeModel: config.jarvisRealtimeModel,
			jarvisVertexRegion: config.jarvisVertexRegion,
			jarvisVoice: config.jarvisVoice,
			jarvisProactiveEnabled: config.jarvisProactiveEnabled,
			jarvisAllowDestructiveActions: config.jarvisAllowDestructiveActions,
		});
		await writeRuntimeProjectConfigFile(projectConfigPath, { shortcuts: config.shortcuts });
		return createRuntimeConfigStateFromValues({
			globalConfigPath,
			projectConfigPath,
			selectedAgentId: config.selectedAgentId,
			selectedShortcutLabel: config.selectedShortcutLabel,
			agentAutonomousModeEnabled: config.agentAutonomousModeEnabled,
			readyForReviewNotificationsEnabled: config.readyForReviewNotificationsEnabled,
			shortcuts: config.shortcuts,
			commitPromptTemplate: config.commitPromptTemplate,
			openPrPromptTemplate: config.openPrPromptTemplate,
			reviewMergePromptTemplate: config.reviewMergePromptTemplate,
			jarvisEnabled: config.jarvisEnabled,
			jarvisRealtimeProvider: config.jarvisRealtimeProvider,
			jarvisRealtimeModel: config.jarvisRealtimeModel,
			jarvisVertexRegion: config.jarvisVertexRegion,
			jarvisVoice: config.jarvisVoice,
			jarvisProactiveEnabled: config.jarvisProactiveEnabled,
			jarvisAllowDestructiveActions: config.jarvisAllowDestructiveActions,
		});
	});
}

export async function updateRuntimeConfig(cwd: string, updates: RuntimeConfigUpdateInput): Promise<RuntimeConfigState> {
	const { globalConfigPath, projectConfigPath } = resolveRuntimeConfigPaths(cwd);
	return await lockedFileSystem.withLocks(getRuntimeConfigLockRequests(cwd), async () => {
		const current = await loadRuntimeConfigLocked(cwd);
		if (projectConfigPath === null && normalizeShortcuts(updates.shortcuts).length > 0) {
			throw new Error("Cannot save project shortcuts without a selected project.");
		}
		const nextConfig = {
			selectedAgentId: updates.selectedAgentId ?? current.selectedAgentId,
			selectedShortcutLabel:
				updates.selectedShortcutLabel === undefined ? current.selectedShortcutLabel : updates.selectedShortcutLabel,
			agentAutonomousModeEnabled: updates.agentAutonomousModeEnabled ?? current.agentAutonomousModeEnabled,
			readyForReviewNotificationsEnabled:
				updates.readyForReviewNotificationsEnabled ?? current.readyForReviewNotificationsEnabled,
			shortcuts: projectConfigPath ? (updates.shortcuts ?? current.shortcuts) : current.shortcuts,
			commitPromptTemplate: updates.commitPromptTemplate ?? current.commitPromptTemplate,
			openPrPromptTemplate: updates.openPrPromptTemplate ?? current.openPrPromptTemplate,
			reviewMergePromptTemplate: updates.reviewMergePromptTemplate ?? current.reviewMergePromptTemplate,
			jarvisEnabled: updates.jarvisEnabled ?? current.jarvisEnabled,
			jarvisRealtimeProvider: updates.jarvisRealtimeProvider ?? current.jarvisRealtimeProvider,
			jarvisRealtimeModel: updates.jarvisRealtimeModel ?? current.jarvisRealtimeModel,
			jarvisVertexRegion: updates.jarvisVertexRegion ?? current.jarvisVertexRegion,
			jarvisVoice: updates.jarvisVoice ?? current.jarvisVoice,
			jarvisProactiveEnabled: updates.jarvisProactiveEnabled ?? current.jarvisProactiveEnabled,
			jarvisAllowDestructiveActions: updates.jarvisAllowDestructiveActions ?? current.jarvisAllowDestructiveActions,
		};

		const hasChanges =
			nextConfig.selectedAgentId !== current.selectedAgentId ||
			nextConfig.selectedShortcutLabel !== current.selectedShortcutLabel ||
			nextConfig.agentAutonomousModeEnabled !== current.agentAutonomousModeEnabled ||
			nextConfig.readyForReviewNotificationsEnabled !== current.readyForReviewNotificationsEnabled ||
			nextConfig.commitPromptTemplate !== current.commitPromptTemplate ||
			nextConfig.openPrPromptTemplate !== current.openPrPromptTemplate ||
			nextConfig.reviewMergePromptTemplate !== current.reviewMergePromptTemplate ||
			nextConfig.jarvisEnabled !== current.jarvisEnabled ||
			nextConfig.jarvisRealtimeProvider !== current.jarvisRealtimeProvider ||
			nextConfig.jarvisRealtimeModel !== current.jarvisRealtimeModel ||
			nextConfig.jarvisVertexRegion !== current.jarvisVertexRegion ||
			nextConfig.jarvisVoice !== current.jarvisVoice ||
			nextConfig.jarvisProactiveEnabled !== current.jarvisProactiveEnabled ||
			nextConfig.jarvisAllowDestructiveActions !== current.jarvisAllowDestructiveActions ||
			!areRuntimeProjectShortcutsEqual(nextConfig.shortcuts, current.shortcuts);

		if (!hasChanges) {
			return current;
		}

		await writeRuntimeGlobalConfigFile(globalConfigPath, {
			selectedAgentId: nextConfig.selectedAgentId,
			selectedShortcutLabel: nextConfig.selectedShortcutLabel,
			agentAutonomousModeEnabled: nextConfig.agentAutonomousModeEnabled,
			readyForReviewNotificationsEnabled: nextConfig.readyForReviewNotificationsEnabled,
			commitPromptTemplate: nextConfig.commitPromptTemplate,
			openPrPromptTemplate: nextConfig.openPrPromptTemplate,
			reviewMergePromptTemplate: nextConfig.reviewMergePromptTemplate,
			jarvisEnabled: nextConfig.jarvisEnabled,
			jarvisRealtimeProvider: nextConfig.jarvisRealtimeProvider,
			jarvisRealtimeModel: nextConfig.jarvisRealtimeModel,
			jarvisVertexRegion: nextConfig.jarvisVertexRegion,
			jarvisVoice: nextConfig.jarvisVoice,
			jarvisProactiveEnabled: nextConfig.jarvisProactiveEnabled,
			jarvisAllowDestructiveActions: nextConfig.jarvisAllowDestructiveActions,
		});
		await writeRuntimeProjectConfigFile(projectConfigPath, {
			shortcuts: nextConfig.shortcuts,
		});
		return createRuntimeConfigStateFromValues({
			globalConfigPath,
			projectConfigPath,
			selectedAgentId: nextConfig.selectedAgentId,
			selectedShortcutLabel: nextConfig.selectedShortcutLabel,
			agentAutonomousModeEnabled: nextConfig.agentAutonomousModeEnabled,
			readyForReviewNotificationsEnabled: nextConfig.readyForReviewNotificationsEnabled,
			shortcuts: nextConfig.shortcuts,
			commitPromptTemplate: nextConfig.commitPromptTemplate,
			openPrPromptTemplate: nextConfig.openPrPromptTemplate,
			reviewMergePromptTemplate: nextConfig.reviewMergePromptTemplate,
			jarvisEnabled: nextConfig.jarvisEnabled,
			jarvisRealtimeProvider: nextConfig.jarvisRealtimeProvider,
			jarvisRealtimeModel: nextConfig.jarvisRealtimeModel,
			jarvisVertexRegion: nextConfig.jarvisVertexRegion,
			jarvisVoice: nextConfig.jarvisVoice,
			jarvisProactiveEnabled: nextConfig.jarvisProactiveEnabled,
			jarvisAllowDestructiveActions: nextConfig.jarvisAllowDestructiveActions,
		});
	});
}

export async function updateGlobalRuntimeConfig(
	current: RuntimeConfigState,
	updates: RuntimeConfigUpdateInput,
): Promise<RuntimeConfigState> {
	const globalConfigPath = getRuntimeGlobalConfigPath();
	return await lockedFileSystem.withLocks(
		[
			{
				path: globalConfigPath,
				type: "file",
			},
		],
		async () => {
			const nextConfig = {
				selectedAgentId: updates.selectedAgentId ?? current.selectedAgentId,
				selectedShortcutLabel:
					updates.selectedShortcutLabel === undefined
						? current.selectedShortcutLabel
						: updates.selectedShortcutLabel,
				agentAutonomousModeEnabled: updates.agentAutonomousModeEnabled ?? current.agentAutonomousModeEnabled,
				readyForReviewNotificationsEnabled:
					updates.readyForReviewNotificationsEnabled ?? current.readyForReviewNotificationsEnabled,
				shortcuts: current.shortcuts,
				commitPromptTemplate: updates.commitPromptTemplate ?? current.commitPromptTemplate,
				openPrPromptTemplate: updates.openPrPromptTemplate ?? current.openPrPromptTemplate,
				reviewMergePromptTemplate: updates.reviewMergePromptTemplate ?? current.reviewMergePromptTemplate,
				jarvisEnabled: updates.jarvisEnabled ?? current.jarvisEnabled,
				jarvisRealtimeProvider: updates.jarvisRealtimeProvider ?? current.jarvisRealtimeProvider,
				jarvisRealtimeModel: updates.jarvisRealtimeModel ?? current.jarvisRealtimeModel,
				jarvisVertexRegion: updates.jarvisVertexRegion ?? current.jarvisVertexRegion,
				jarvisVoice: updates.jarvisVoice ?? current.jarvisVoice,
				jarvisProactiveEnabled: updates.jarvisProactiveEnabled ?? current.jarvisProactiveEnabled,
				jarvisAllowDestructiveActions:
					updates.jarvisAllowDestructiveActions ?? current.jarvisAllowDestructiveActions,
			};

			const hasChanges =
				nextConfig.selectedAgentId !== current.selectedAgentId ||
				nextConfig.selectedShortcutLabel !== current.selectedShortcutLabel ||
				nextConfig.agentAutonomousModeEnabled !== current.agentAutonomousModeEnabled ||
				nextConfig.readyForReviewNotificationsEnabled !== current.readyForReviewNotificationsEnabled ||
				nextConfig.commitPromptTemplate !== current.commitPromptTemplate ||
				nextConfig.openPrPromptTemplate !== current.openPrPromptTemplate ||
				nextConfig.reviewMergePromptTemplate !== current.reviewMergePromptTemplate ||
				nextConfig.jarvisEnabled !== current.jarvisEnabled ||
				nextConfig.jarvisRealtimeProvider !== current.jarvisRealtimeProvider ||
				nextConfig.jarvisRealtimeModel !== current.jarvisRealtimeModel ||
				nextConfig.jarvisVertexRegion !== current.jarvisVertexRegion ||
				nextConfig.jarvisVoice !== current.jarvisVoice ||
				nextConfig.jarvisProactiveEnabled !== current.jarvisProactiveEnabled ||
				nextConfig.jarvisAllowDestructiveActions !== current.jarvisAllowDestructiveActions;

			if (!hasChanges) {
				return current;
			}

			await writeRuntimeGlobalConfigFile(globalConfigPath, {
				selectedAgentId: nextConfig.selectedAgentId,
				selectedShortcutLabel: nextConfig.selectedShortcutLabel,
				agentAutonomousModeEnabled: nextConfig.agentAutonomousModeEnabled,
				readyForReviewNotificationsEnabled: nextConfig.readyForReviewNotificationsEnabled,
				commitPromptTemplate: nextConfig.commitPromptTemplate,
				openPrPromptTemplate: nextConfig.openPrPromptTemplate,
				reviewMergePromptTemplate: nextConfig.reviewMergePromptTemplate,
				jarvisEnabled: nextConfig.jarvisEnabled,
				jarvisRealtimeProvider: nextConfig.jarvisRealtimeProvider,
				jarvisRealtimeModel: nextConfig.jarvisRealtimeModel,
				jarvisVertexRegion: nextConfig.jarvisVertexRegion,
				jarvisVoice: nextConfig.jarvisVoice,
				jarvisProactiveEnabled: nextConfig.jarvisProactiveEnabled,
				jarvisAllowDestructiveActions: nextConfig.jarvisAllowDestructiveActions,
			});

			return createRuntimeConfigStateFromValues({
				globalConfigPath,
				projectConfigPath: current.projectConfigPath,
				selectedAgentId: nextConfig.selectedAgentId,
				selectedShortcutLabel: nextConfig.selectedShortcutLabel,
				agentAutonomousModeEnabled: nextConfig.agentAutonomousModeEnabled,
				readyForReviewNotificationsEnabled: nextConfig.readyForReviewNotificationsEnabled,
				shortcuts: nextConfig.shortcuts,
				commitPromptTemplate: nextConfig.commitPromptTemplate,
				openPrPromptTemplate: nextConfig.openPrPromptTemplate,
				reviewMergePromptTemplate: nextConfig.reviewMergePromptTemplate,
				jarvisEnabled: nextConfig.jarvisEnabled,
				jarvisRealtimeProvider: nextConfig.jarvisRealtimeProvider,
				jarvisRealtimeModel: nextConfig.jarvisRealtimeModel,
				jarvisVertexRegion: nextConfig.jarvisVertexRegion,
				jarvisVoice: nextConfig.jarvisVoice,
				jarvisProactiveEnabled: nextConfig.jarvisProactiveEnabled,
				jarvisAllowDestructiveActions: nextConfig.jarvisAllowDestructiveActions,
			});
		},
	);
}
