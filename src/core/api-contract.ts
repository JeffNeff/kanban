import { z } from "zod";
import { resolveTaskTitle } from "./task-title.js";

export const runtimeWorkspaceFileStatusSchema = z.enum([
	"modified",
	"added",
	"deleted",
	"renamed",
	"copied",
	"untracked",
	"unknown",
]);
export type RuntimeWorkspaceFileStatus = z.infer<typeof runtimeWorkspaceFileStatusSchema>;

export const runtimeWorkspaceFileTextOmitReasonSchema = z.enum(["not-loaded", "too-large", "binary"]);
export type RuntimeWorkspaceFileTextOmitReason = z.infer<typeof runtimeWorkspaceFileTextOmitReasonSchema>;

export const runtimeWorkspaceFileChangeSchema = z.object({
	path: z.string(),
	previousPath: z.string().optional(),
	status: runtimeWorkspaceFileStatusSchema,
	additions: z.number(),
	deletions: z.number(),
	oldText: z.string().nullable(),
	newText: z.string().nullable(),
	// When set, oldText/newText were intentionally not materialized: lazy
	// responses only carry text for the requested file, and oversized or binary
	// files never carry text.
	textOmitted: z.boolean().optional(),
	omitReason: runtimeWorkspaceFileTextOmitReasonSchema.optional(),
});
export type RuntimeWorkspaceFileChange = z.infer<typeof runtimeWorkspaceFileChangeSchema>;

export const runtimeWorkspaceChangesRequestSchema = z.object({
	taskId: z.string(),
	baseRef: z.string(),
	mode: z.enum(["working_copy", "last_turn"]).optional(),
	// Echo of the stateKey from the previous response. When it still matches,
	// the server answers with an `unchanged` stub instead of rebuilding and
	// re-shipping every file — the dominant case for the polling detail view.
	knownStateKey: z.string().optional(),
	// Opt-in: only materialize oldText/newText for `textPath` instead of every
	// changed file. Non-polling consumers (git history) keep full text.
	lazyText: z.boolean().optional(),
	textPath: z.string().nullable().optional(),
});
export type RuntimeWorkspaceChangesRequest = z.infer<typeof runtimeWorkspaceChangesRequestSchema>;

export const runtimeWorkspaceChangesModeSchema = z.enum(["working_copy", "last_turn"]);
export type RuntimeWorkspaceChangesMode = z.infer<typeof runtimeWorkspaceChangesModeSchema>;

export const runtimeWorkspaceChangesResponseSchema = z.object({
	repoRoot: z.string(),
	generatedAt: z.number(),
	files: z.array(runtimeWorkspaceFileChangeSchema),
	stateKey: z.string().optional(),
	// True when knownStateKey matched: files is empty and the client should keep
	// its previous data.
	unchanged: z.boolean().optional(),
	totalFileCount: z.number().int().nonnegative().optional(),
	truncated: z.boolean().optional(),
	warning: z.string().nullable().optional(),
});
export type RuntimeWorkspaceChangesResponse = z.infer<typeof runtimeWorkspaceChangesResponseSchema>;

export const runtimeWorkspaceFileSearchRequestSchema = z.object({
	query: z.string(),
	limit: z.number().int().positive().optional(),
});
export type RuntimeWorkspaceFileSearchRequest = z.infer<typeof runtimeWorkspaceFileSearchRequestSchema>;

export const runtimeWorkspaceFileSearchMatchSchema = z.object({
	path: z.string(),
	name: z.string(),
	changed: z.boolean(),
});
export type RuntimeWorkspaceFileSearchMatch = z.infer<typeof runtimeWorkspaceFileSearchMatchSchema>;

export const runtimeWorkspaceFileSearchResponseSchema = z.object({
	query: z.string(),
	files: z.array(runtimeWorkspaceFileSearchMatchSchema),
});
export type RuntimeWorkspaceFileSearchResponse = z.infer<typeof runtimeWorkspaceFileSearchResponseSchema>;

export const runtimeSlashCommandSchema = z.object({
	name: z.string(),
	instructions: z.string(),
	description: z.string().optional(),
});
export type RuntimeSlashCommand = z.infer<typeof runtimeSlashCommandSchema>;

export const runtimeSlashCommandsResponseSchema = z.object({
	commands: z.array(runtimeSlashCommandSchema),
});
export type RuntimeSlashCommandsResponse = z.infer<typeof runtimeSlashCommandsResponseSchema>;

export const runtimeAgentIdSchema = z.enum(["claude", "codex", "gemini", "opencode", "droid", "kiro", "cline"]);
export type RuntimeAgentId = z.infer<typeof runtimeAgentIdSchema>;

const runtimeBoardColumnIdEnum = z.enum(["backlog", "in_progress", "review", "trash"]);
export const runtimeBoardColumnIdSchema = z.preprocess(
	(val) => (val === "done" ? "trash" : val),
	runtimeBoardColumnIdEnum,
);
export type RuntimeBoardColumnId = z.infer<typeof runtimeBoardColumnIdEnum>;

const runtimeTaskAutoReviewModeEnum = z.enum(["commit", "pr"]);
export const runtimeTaskAutoReviewModeSchema = z.preprocess(
	(val) => (val === "move_to_trash" || val === "move_to_done" ? "commit" : val),
	runtimeTaskAutoReviewModeEnum,
);
export type RuntimeTaskAutoReviewMode = z.infer<typeof runtimeTaskAutoReviewModeEnum>;

export const runtimeClineReasoningEffortSchema = z.enum(["low", "medium", "high", "xhigh"]);
export type RuntimeClineReasoningEffort = z.infer<typeof runtimeClineReasoningEffortSchema>;
export const runtimeTaskClineSettingsSchema = z.object({
	providerId: z.string().optional(),
	modelId: z.string().optional(),
	reasoningEffort: runtimeClineReasoningEffortSchema.optional(),
});
export type RuntimeTaskClineSettings = z.infer<typeof runtimeTaskClineSettingsSchema>;
export const runtimeTaskImageSchema = z.object({
	id: z.string(),
	data: z.string(),
	mimeType: z.string(),
	name: z.string().optional(),
});
export type RuntimeTaskImage = z.infer<typeof runtimeTaskImageSchema>;

const runtimeLegacyTaskClineReasoningEffortSchema = z.enum(["default", "low", "medium", "high", "xhigh"]);

function normalizeRuntimeTaskClineSettings(input: {
	clineSettings?: RuntimeTaskClineSettings;
	clineProviderId?: string;
	clineModelId?: string;
	clineReasoningEffort?: z.infer<typeof runtimeLegacyTaskClineReasoningEffortSchema>;
}): RuntimeTaskClineSettings | undefined {
	if (input.clineSettings !== undefined) {
		return input.clineSettings;
	}
	const providerId = input.clineProviderId?.trim();
	const modelId = input.clineModelId?.trim();
	if (!providerId && !modelId && input.clineReasoningEffort === undefined) {
		return undefined;
	}
	return {
		...(providerId ? { providerId } : {}),
		...(modelId ? { modelId } : {}),
		...(input.clineReasoningEffort && input.clineReasoningEffort !== "default"
			? { reasoningEffort: input.clineReasoningEffort }
			: {}),
	};
}

// A board thread is a "sprint lane": a horizontal swimlane that groups cards
// within the existing columns. Two roles exist — ordinary "sprint" lanes and the
// single fixed "review_merge" lane that hosts the global review/merge agent.
export const runtimeBoardThreadRoleSchema = z.enum(["sprint", "review_merge"]);
export type RuntimeBoardThreadRole = z.infer<typeof runtimeBoardThreadRoleSchema>;

// The compact, browser-safe view of a curated lane persona. The full persona
// registry (`src/prompts/lane-personas.ts`) is server-only — it pulls the long
// prompt sections and the bundled compliance corpus — so the server resolves each
// lane's persona and ships this small shape to clients on the thread snapshot. This
// schema is the single source of truth for the wire shape; the registry's
// `toCompactPersona` produces it and `LanePersona` enriches it with server-only
// fields.
export const compactLanePersonaSchema = z.object({
	/** Persona key, e.g. "qa" (matches the registry `LanePersona.key`). */
	key: z.string(),
	/** Human-readable specialty label, e.g. "QA & Test Engineering". */
	title: z.string(),
	/** Short tagline (≤ ~60 chars) for compact UI surfaces. */
	tagline: z.string(),
	/** Lucide icon name, e.g. "FlaskConical". */
	icon: z.string(),
	/** Design-token name, e.g. "status-green". */
	colorToken: z.string(),
	/** Hex color (matches the seed lane color), e.g. "#3FB950". */
	color: z.string(),
});
export type CompactLanePersona = z.infer<typeof compactLanePersonaSchema>;

export const runtimeBoardThreadSchema = z.object({
	id: z.string().regex(/^[A-Za-z0-9_-]+$/),
	name: z.string(),
	role: runtimeBoardThreadRoleSchema,
	color: z.string(),
	order: z.number(),
	agentId: runtimeAgentIdSchema.optional(),
	// First-class, stored persona binding. Seeded/backfilled for the curated default
	// lanes; survives a lane rename (unlike name-matching). Optional so legacy boards
	// and custom lanes parse unchanged.
	personaKey: z.string().optional(),
	// Resolved compact persona, attached at the board→client snapshot boundary for
	// rendering. NEVER persisted — the server derives it from `personaKey`/name on
	// the way out and strips it on the way in.
	persona: compactLanePersonaSchema.optional(),
});
export type RuntimeBoardThread = z.infer<typeof runtimeBoardThreadSchema>;

export const runtimeBoardCardSchema = z
	.object({
		id: z.string(),
		title: z.string().optional(),
		prompt: z.string(),
		startInPlanMode: z.boolean(),
		autoReviewEnabled: z.boolean().optional(),
		autoReviewMode: runtimeTaskAutoReviewModeSchema.optional(),
		images: z.array(runtimeTaskImageSchema).optional(),
		agentId: runtimeAgentIdSchema.optional(),
		clineSettings: runtimeTaskClineSettingsSchema.optional(),
		clineProviderId: z.string().optional(),
		clineModelId: z.string().optional(),
		clineReasoningEffort: runtimeLegacyTaskClineReasoningEffortSchema.optional(),
		baseRef: z.string(),
		// The board thread (sprint lane) this card belongs to. Missing on legacy
		// boards; the lazy migration backfills it to the default sprint lane.
		threadId: z.string().optional(),
		createdAt: z.number(),
		updatedAt: z.number(),
	})
	.transform(
		({
			clineProviderId: _legacyProviderId,
			clineModelId: _legacyModelId,
			clineReasoningEffort: _legacyReasoningEffort,
			...card
		}) => {
			const clineSettings = normalizeRuntimeTaskClineSettings({
				clineSettings: card.clineSettings,
				clineProviderId: _legacyProviderId,
				clineModelId: _legacyModelId,
				clineReasoningEffort: _legacyReasoningEffort,
			});
			return {
				...card,
				...(clineSettings !== undefined ? { clineSettings } : {}),
				title: resolveTaskTitle(card.title, card.prompt),
			};
		},
	);
export type RuntimeBoardCard = z.infer<typeof runtimeBoardCardSchema>;

export const runtimeBoardColumnSchema = z.object({
	id: runtimeBoardColumnIdSchema,
	title: z.string(),
	cards: z.array(runtimeBoardCardSchema),
});
export type RuntimeBoardColumn = z.infer<typeof runtimeBoardColumnSchema>;

export const runtimeBoardDependencySchema = z.object({
	id: z.string(),
	fromTaskId: z.string(),
	toTaskId: z.string(),
	createdAt: z.number(),
});
export type RuntimeBoardDependency = z.infer<typeof runtimeBoardDependencySchema>;

export const runtimeBoardDataSchema = z.object({
	columns: z.array(runtimeBoardColumnSchema),
	dependencies: z.array(runtimeBoardDependencySchema).default([]),
	threads: z.array(runtimeBoardThreadSchema).default([]),
});
export type RuntimeBoardData = z.infer<typeof runtimeBoardDataSchema>;

export const runtimeGitRepositoryInfoSchema = z.object({
	currentBranch: z.string().nullable(),
	defaultBranch: z.string().nullable(),
	branches: z.array(z.string()),
});
export type RuntimeGitRepositoryInfo = z.infer<typeof runtimeGitRepositoryInfoSchema>;

export const runtimeGitSyncActionSchema = z.enum(["fetch", "pull", "push"]);
export type RuntimeGitSyncAction = z.infer<typeof runtimeGitSyncActionSchema>;

export const runtimeGitSyncSummarySchema = z.object({
	currentBranch: z.string().nullable(),
	upstreamBranch: z.string().nullable(),
	changedFiles: z.number(),
	additions: z.number(),
	deletions: z.number(),
	aheadCount: z.number(),
	behindCount: z.number(),
});
export type RuntimeGitSyncSummary = z.infer<typeof runtimeGitSyncSummarySchema>;

export const runtimeGitSummaryResponseSchema = z.object({
	ok: z.boolean(),
	summary: runtimeGitSyncSummarySchema,
	error: z.string().optional(),
});
export type RuntimeGitSummaryResponse = z.infer<typeof runtimeGitSummaryResponseSchema>;

export const runtimeGitSyncResponseSchema = z.object({
	ok: z.boolean(),
	action: runtimeGitSyncActionSchema,
	summary: runtimeGitSyncSummarySchema,
	output: z.string(),
	error: z.string().optional(),
});
export type RuntimeGitSyncResponse = z.infer<typeof runtimeGitSyncResponseSchema>;

export const runtimeGitCheckoutRequestSchema = z.object({
	branch: z.string(),
});
export type RuntimeGitCheckoutRequest = z.infer<typeof runtimeGitCheckoutRequestSchema>;

export const runtimeGitCheckoutResponseSchema = z.object({
	ok: z.boolean(),
	branch: z.string(),
	summary: runtimeGitSyncSummarySchema,
	output: z.string(),
	error: z.string().optional(),
});
export type RuntimeGitCheckoutResponse = z.infer<typeof runtimeGitCheckoutResponseSchema>;

export const runtimeGitDiscardResponseSchema = z.object({
	ok: z.boolean(),
	summary: runtimeGitSyncSummarySchema,
	output: z.string(),
	error: z.string().optional(),
});
export type RuntimeGitDiscardResponse = z.infer<typeof runtimeGitDiscardResponseSchema>;

export const runtimeTaskSessionStateSchema = z.enum([
	"idle",
	"queued",
	"running",
	"awaiting_review",
	"failed",
	"interrupted",
]);
export type RuntimeTaskSessionState = z.infer<typeof runtimeTaskSessionStateSchema>;

export const runtimeTaskSessionModeSchema = z.enum(["act", "plan"]);
export type RuntimeTaskSessionMode = z.infer<typeof runtimeTaskSessionModeSchema>;

export const runtimeTaskSessionReviewReasonSchema = z
	.enum(["attention", "exit", "error", "interrupted", "hook"])
	.nullable();
export type RuntimeTaskSessionReviewReason = z.infer<typeof runtimeTaskSessionReviewReasonSchema>;

export const runtimeTaskHookActivitySchema = z.object({
	activityText: z.string().nullable().default(null),
	toolName: z.string().nullable().default(null),
	toolInputSummary: z.string().nullable().default(null),
	finalMessage: z.string().nullable().default(null),
	hookEventName: z.string().nullable().default(null),
	notificationType: z.string().nullable().default(null),
	source: z.string().nullable().default(null),
});
export type RuntimeTaskHookActivity = z.infer<typeof runtimeTaskHookActivitySchema>;

export const runtimeTaskTurnCheckpointSchema = z.object({
	turn: z.number().int().positive(),
	ref: z.string(),
	commit: z.string(),
	createdAt: z.number(),
});
export type RuntimeTaskTurnCheckpoint = z.infer<typeof runtimeTaskTurnCheckpointSchema>;

// The board column a recovered session should be resumed back into. Persisted so
// a restart can place the card (and its review/run affordances) correctly even
// before the agent reconnects.
export const runtimeTaskRestoreColumnSchema = z.enum(["in_progress", "review"]);
export type RuntimeTaskRestoreColumn = z.infer<typeof runtimeTaskRestoreColumnSchema>;

// Outcome of the most recent restore attempt for an interrupted task. Surfaced
// to the UI so the user knows whether the prior conversation was reconnected or
// whether Kanban had to fall back to a fresh session.
export const runtimeTaskSessionRestoreResultSchema = z.enum([
	"pending", // interrupted by a restart/crash, waiting for the user (or auto-resume) to reconnect
	"recovering", // a resume attempt is in flight
	"resumed", // the prior conversation was reconnected
	"fell_back_to_new", // the prior conversation could not be rebound; a fresh session was started
	"missing", // no resumable session/worktree could be found
]);
export type RuntimeTaskSessionRestoreResult = z.infer<typeof runtimeTaskSessionRestoreResultSchema>;

// Explicit task-to-session binding persisted before a task enters In Progress or
// Review, so an in-flight session can be rebound after the single server process
// dies (issue #411). taskId/agentId(provider)/workspacePath(cwd) already live on
// the summary; this captures the remaining recovery metadata.
export const runtimeTaskSessionRecoverySchema = z.object({
	interruptedAt: z.number(),
	resumeColumn: runtimeTaskRestoreColumnSchema,
	restoreResult: runtimeTaskSessionRestoreResultSchema.default("pending"),
});
export type RuntimeTaskSessionRecovery = z.infer<typeof runtimeTaskSessionRecoverySchema>;

// Liveness of an in-progress agent session, computed by the periodic health
// monitor (see src/core/session-health.ts). This is the contract the follow-on
// recovery task consumes: it can read `summary.health` to decide whether to
// continue/respawn a session without re-running detection.
//   - "healthy"      : running normally, or no problem detected.
//   - "rate_limited" : a transient provider rate-limit / overload (HTTP 429,
//                      Anthropic "overloaded" / 529). These clear on their own, so
//                      the session stays In Progress and is auto-continued
//                      indefinitely by the recovery loop (never respawned, never
//                      failed) rather than parked in Review.
//   - "api_error"    : the agent/SDK surfaced a non-rate-limit API/agent error
//                      (auth, validation, stream failure, run failure). Credit-limit
//                      errors are intentionally excluded — they already have
//                      dedicated surfacing + auto-abort handling.
//   - "stuck"        : the session is supposedly running but has produced no
//                      activity (tokens, tool calls, hooks) for longer than the
//                      configured threshold.
export const runtimeTaskSessionHealthStatusSchema = z.enum(["healthy", "rate_limited", "api_error", "stuck"]);
export type RuntimeTaskSessionHealthStatus = z.infer<typeof runtimeTaskSessionHealthStatusSchema>;

export const runtimeTaskSessionHealthSchema = z.object({
	status: runtimeTaskSessionHealthStatusSchema,
	// Human-readable reason for an unhealthy status (surfaced in the card tooltip).
	lastError: z.string().nullable().default(null),
	// When the most recent API/agent error was observed.
	lastErrorAt: z.number().nullable().default(null),
	// Most recent agent activity (max of token output / hook activity / start).
	lastActivityAt: z.number().nullable().default(null),
	// When the health monitor last evaluated this session.
	checkedAt: z.number(),
});
export type RuntimeTaskSessionHealth = z.infer<typeof runtimeTaskSessionHealthSchema>;

// Phase of the automatic-recovery escalation for an unhealthy in-progress
// session (see src/core/session-recovery-escalation.ts). The recovery monitor is
// the single writer of `autoRecovery`; it reacts to `health` and never re-detects.
//   - "idle"       : nothing in flight (no current/recent recovery episode).
//   - "pending"    : unhealthy detected, holding through the initial grace before
//                    the first action so transient blips self-resolve untouched.
//   - "recovering" : a continue (resume) or replace (respawn) action was taken and
//                    we are waiting to see whether health returns to healthy.
//   - "recovered"  : health came back healthy after a recovery action.
//   - "failed"     : the continue + replace budget is exhausted; the task needs
//                    human attention and recovery has stopped (never loops).
export const runtimeTaskSessionAutoRecoveryPhaseSchema = z.enum([
	"idle",
	"pending",
	"recovering",
	"recovered",
	"failed",
]);
export type RuntimeTaskSessionAutoRecoveryPhase = z.infer<typeof runtimeTaskSessionAutoRecoveryPhaseSchema>;

export const runtimeTaskSessionRecoveryActionSchema = z.enum(["continue", "replace"]);
export type RuntimeTaskSessionRecoveryAction = z.infer<typeof runtimeTaskSessionRecoveryActionSchema>;

export const runtimeTaskSessionAutoRecoverySchema = z.object({
	phase: runtimeTaskSessionAutoRecoveryPhaseSchema,
	// How many `continue` (resume) nudges have been spent this episode.
	continueAttempts: z.number().int().nonnegative().default(0),
	// How many `replace` (respawn) attempts have been spent this episode.
	replaceAttempts: z.number().int().nonnegative().default(0),
	// The most recent recovery action taken, if any.
	lastAction: runtimeTaskSessionRecoveryActionSchema.nullable().default(null),
	// When the most recent recovery action was taken (drives the backoff window).
	lastActionAt: z.number().nullable().default(null),
	// When the current unhealthy episode was first observed.
	unhealthySince: z.number().nullable().default(null),
	// Human-facing summary of the latest recovery step (surfaced on the card).
	lastReason: z.string().nullable().default(null),
	updatedAt: z.number(),
});
export type RuntimeTaskSessionAutoRecovery = z.infer<typeof runtimeTaskSessionAutoRecoverySchema>;

export const runtimeTaskSessionSummarySchema = z.object({
	taskId: z.string(),
	state: runtimeTaskSessionStateSchema,
	mode: runtimeTaskSessionModeSchema.nullable().optional(),
	agentId: runtimeAgentIdSchema.nullable(),
	workspacePath: z.string().nullable(),
	pid: z.number().nullable(),
	startedAt: z.number().nullable(),
	updatedAt: z.number(),
	lastOutputAt: z.number().nullable(),
	reviewReason: runtimeTaskSessionReviewReasonSchema,
	exitCode: z.number().nullable(),
	lastHookAt: z.number().nullable().default(null),
	latestHookActivity: runtimeTaskHookActivitySchema.nullable().default(null),
	warningMessage: z.string().nullable().optional(),
	latestTurnCheckpoint: runtimeTaskTurnCheckpointSchema.nullable().optional(),
	previousTurnCheckpoint: runtimeTaskTurnCheckpointSchema.nullable().optional(),
	recovery: runtimeTaskSessionRecoverySchema.nullable().optional(),
	health: runtimeTaskSessionHealthSchema.nullable().optional(),
	autoRecovery: runtimeTaskSessionAutoRecoverySchema.nullable().optional(),
});
export type RuntimeTaskSessionSummary = z.infer<typeof runtimeTaskSessionSummarySchema>;

export const runtimeWorkspaceStateResponseSchema = z.object({
	repoPath: z.string(),
	statePath: z.string(),
	git: runtimeGitRepositoryInfoSchema,
	board: runtimeBoardDataSchema,
	sessions: z.record(z.string(), runtimeTaskSessionSummarySchema),
	revision: z.number(),
});
export type RuntimeWorkspaceStateResponse = z.infer<typeof runtimeWorkspaceStateResponseSchema>;

export const runtimeWorkspaceStateSaveRequestSchema = z.object({
	board: runtimeBoardDataSchema,
	sessions: z.record(z.string(), runtimeTaskSessionSummarySchema),
	expectedRevision: z.number().int().nonnegative().optional(),
});
export type RuntimeWorkspaceStateSaveRequest = z.infer<typeof runtimeWorkspaceStateSaveRequestSchema>;

export const runtimeWorkspaceStateConflictResponseSchema = z.object({
	error: z.string(),
	currentRevision: z.number(),
});
export type RuntimeWorkspaceStateConflictResponse = z.infer<typeof runtimeWorkspaceStateConflictResponseSchema>;

export const runtimeWorkspaceStateNotifyResponseSchema = z.object({
	ok: z.boolean(),
});
export type RuntimeWorkspaceStateNotifyResponse = z.infer<typeof runtimeWorkspaceStateNotifyResponseSchema>;

// Board-thread (sprint lane) CRUD requests. These are workspace-scoped runtime
// mutations that wrap the atomic board mutation primitive; the P1 helpers
// enforce the invariants (single review/merge lane, no removing non-empty lanes).
export const runtimeBoardThreadCreateRequestSchema = z.object({
	name: z.string(),
	color: z.string(),
	agentId: runtimeAgentIdSchema.optional(),
	// When set to a curated persona key, the server defaults name/color from the
	// persona and stores the key on the new lane (see createBoardThread).
	personaKey: z.string().optional(),
});
export type RuntimeBoardThreadCreateRequest = z.infer<typeof runtimeBoardThreadCreateRequestSchema>;

export const runtimeBoardThreadRenameRequestSchema = z.object({
	threadId: z.string(),
	name: z.string(),
});
export type RuntimeBoardThreadRenameRequest = z.infer<typeof runtimeBoardThreadRenameRequestSchema>;

export const runtimeBoardThreadDeleteRequestSchema = z.object({
	threadId: z.string(),
	// When set, the lane's cards are first reassigned to this thread (the default
	// sprint lane in practice) so a non-empty lane can be deleted without losing
	// cards. When omitted, deletion keeps the strict "lane must be empty" rule.
	reassignCardsToThreadId: z.string().optional(),
});
export type RuntimeBoardThreadDeleteRequest = z.infer<typeof runtimeBoardThreadDeleteRequestSchema>;

export const runtimeBoardThreadReorderRequestSchema = z.object({
	orderedThreadIds: z.array(z.string()),
});
export type RuntimeBoardThreadReorderRequest = z.infer<typeof runtimeBoardThreadReorderRequestSchema>;

export const runtimeCardThreadSetRequestSchema = z.object({
	taskId: z.string(),
	threadId: z.string(),
});
export type RuntimeCardThreadSetRequest = z.infer<typeof runtimeCardThreadSetRequestSchema>;

// Every board-thread mutation returns the freshly-saved workspace state so the
// caller can re-render without a follow-up read; `thread` carries the affected
// lane (created/renamed) or is null for operations without a single subject.
export const runtimeBoardThreadMutationResponseSchema = z.object({
	state: runtimeWorkspaceStateResponseSchema,
	thread: runtimeBoardThreadSchema.nullable(),
});
export type RuntimeBoardThreadMutationResponse = z.infer<typeof runtimeBoardThreadMutationResponseSchema>;

export const runtimeProjectTaskCountsSchema = z.object({
	backlog: z.number(),
	in_progress: z.number(),
	review: z.number(),
	trash: z.number(),
});
export type RuntimeProjectTaskCounts = z.infer<typeof runtimeProjectTaskCountsSchema>;

export const runtimeProjectSummarySchema = z.object({
	id: z.string(),
	path: z.string(),
	name: z.string(),
	taskCounts: runtimeProjectTaskCountsSchema,
});
export type RuntimeProjectSummary = z.infer<typeof runtimeProjectSummarySchema>;

export const runtimeTaskWorkspaceMetadataSchema = z.object({
	taskId: z.string(),
	path: z.string(),
	exists: z.boolean(),
	baseRef: z.string(),
	branch: z.string().nullable(),
	isDetached: z.boolean(),
	headCommit: z.string().nullable(),
	changedFiles: z.number().nullable(),
	additions: z.number().nullable(),
	deletions: z.number().nullable(),
	stateVersion: z.number().int().nonnegative(),
});
export type RuntimeTaskWorkspaceMetadata = z.infer<typeof runtimeTaskWorkspaceMetadataSchema>;

export const runtimeWorkspaceMetadataSchema = z.object({
	homeGitSummary: runtimeGitSyncSummarySchema.nullable(),
	homeGitStateVersion: z.number().int().nonnegative(),
	taskWorkspaces: z.array(runtimeTaskWorkspaceMetadataSchema),
});
export type RuntimeWorkspaceMetadata = z.infer<typeof runtimeWorkspaceMetadataSchema>;

export const runtimeClineMcpServerAuthStatusSchema = z.object({
	serverName: z.string(),
	oauthSupported: z.boolean(),
	oauthConfigured: z.boolean(),
	lastError: z.string().nullable(),
	lastAuthenticatedAt: z.number().nullable(),
});
export type RuntimeClineMcpServerAuthStatus = z.infer<typeof runtimeClineMcpServerAuthStatusSchema>;

export const runtimeStateStreamSnapshotMessageSchema = z.object({
	type: z.literal("snapshot"),
	currentProjectId: z.string().nullable(),
	projects: z.array(runtimeProjectSummarySchema),
	workspaceState: runtimeWorkspaceStateResponseSchema.nullable(),
	workspaceMetadata: runtimeWorkspaceMetadataSchema.nullable(),
	clineSessionContextVersion: z.number().int().nonnegative(),
});
export type RuntimeStateStreamSnapshotMessage = z.infer<typeof runtimeStateStreamSnapshotMessageSchema>;

export const runtimeStateStreamWorkspaceStateMessageSchema = z.object({
	type: z.literal("workspace_state_updated"),
	workspaceId: z.string(),
	workspaceState: runtimeWorkspaceStateResponseSchema,
});
export type RuntimeStateStreamWorkspaceStateMessage = z.infer<typeof runtimeStateStreamWorkspaceStateMessageSchema>;

export const runtimeStateStreamTaskSessionsMessageSchema = z.object({
	type: z.literal("task_sessions_updated"),
	workspaceId: z.string(),
	summaries: z.array(runtimeTaskSessionSummarySchema),
});
export type RuntimeStateStreamTaskSessionsMessage = z.infer<typeof runtimeStateStreamTaskSessionsMessageSchema>;

export const runtimeStateStreamProjectsMessageSchema = z.object({
	type: z.literal("projects_updated"),
	currentProjectId: z.string().nullable(),
	projects: z.array(runtimeProjectSummarySchema),
});
export type RuntimeStateStreamProjectsMessage = z.infer<typeof runtimeStateStreamProjectsMessageSchema>;

export const runtimeStateStreamWorkspaceMetadataMessageSchema = z.object({
	type: z.literal("workspace_metadata_updated"),
	workspaceId: z.string(),
	workspaceMetadata: runtimeWorkspaceMetadataSchema,
});
export type RuntimeStateStreamWorkspaceMetadataMessage = z.infer<
	typeof runtimeStateStreamWorkspaceMetadataMessageSchema
>;

export const runtimeStateStreamTaskReadyForReviewMessageSchema = z.object({
	type: z.literal("task_ready_for_review"),
	workspaceId: z.string(),
	taskId: z.string(),
	triggeredAt: z.number(),
});
export type RuntimeStateStreamTaskReadyForReviewMessage = z.infer<
	typeof runtimeStateStreamTaskReadyForReviewMessageSchema
>;

export const runtimeStateStreamTaskChatMessageSchema = z.object({
	type: z.literal("task_chat_message"),
	workspaceId: z.string(),
	taskId: z.string(),
	message: z.lazy(() => runtimeTaskChatMessageSchema),
});
export type RuntimeStateStreamTaskChatMessage = z.infer<typeof runtimeStateStreamTaskChatMessageSchema>;

// Global review/merge agent signals. The agent emits a single fenced
// `kanban:review-merged` or `kanban:review-escalation` JSON block per review;
// the runtime parses it and broadcasts the enriched event below.
export const runtimeReviewSeveritySchema = z.enum(["blocker", "concern"]);
export type RuntimeReviewSeverity = z.infer<typeof runtimeReviewSeveritySchema>;

export const runtimeReviewSuggestedActionSchema = z.enum(["user_review", "rework", "needs_decision"]);
export type RuntimeReviewSuggestedAction = z.infer<typeof runtimeReviewSuggestedActionSchema>;

export const runtimeReviewEscalationPointSchema = z.object({
	file: z.string().optional(),
	detail: z.string(),
});
export type RuntimeReviewEscalationPoint = z.infer<typeof runtimeReviewEscalationPointSchema>;

// Agent-emitted escalation payload (the JSON inside the fenced block).
export const runtimeReviewEscalationSignalSchema = z.object({
	taskId: z.string(),
	severity: runtimeReviewSeveritySchema,
	summary: z.string(),
	points: z.array(runtimeReviewEscalationPointSchema).default([]),
	suggestedAction: runtimeReviewSuggestedActionSchema,
});
export type RuntimeReviewEscalationSignal = z.infer<typeof runtimeReviewEscalationSignalSchema>;

// Agent-emitted merge confirmation payload.
export const runtimeReviewMergedSignalSchema = z.object({
	taskId: z.string(),
	mergedCommit: z.string(),
});
export type RuntimeReviewMergedSignal = z.infer<typeof runtimeReviewMergedSignalSchema>;

// Broadcast escalation: the agent signal plus runtime-resolved context.
export const runtimeReviewEscalationSchema = runtimeReviewEscalationSignalSchema.extend({
	threadId: z.string(),
	workspaceId: z.string(),
	raisedAt: z.number(),
});
export type RuntimeReviewEscalation = z.infer<typeof runtimeReviewEscalationSchema>;

export const runtimeStateStreamReviewEscalationMessageSchema = z.object({
	type: z.literal("review_escalation"),
	workspaceId: z.string(),
	escalation: runtimeReviewEscalationSchema,
});
export type RuntimeStateStreamReviewEscalationMessage = z.infer<typeof runtimeStateStreamReviewEscalationMessageSchema>;

export const runtimeStateStreamReviewMergedMessageSchema = z.object({
	type: z.literal("review_merged"),
	workspaceId: z.string(),
	taskId: z.string(),
	threadId: z.string(),
	mergedCommit: z.string(),
	mergedAt: z.number(),
});
export type RuntimeStateStreamReviewMergedMessage = z.infer<typeof runtimeStateStreamReviewMergedMessageSchema>;

export const runtimeStateStreamTaskChatClearedMessageSchema = z.object({
	type: z.literal("task_chat_cleared"),
	workspaceId: z.string(),
	taskId: z.string(),
});
export type RuntimeStateStreamTaskChatClearedMessage = z.infer<typeof runtimeStateStreamTaskChatClearedMessageSchema>;

export const runtimeStateStreamMcpAuthUpdatedMessageSchema = z.object({
	type: z.literal("mcp_auth_updated"),
	statuses: z.array(runtimeClineMcpServerAuthStatusSchema),
});
export type RuntimeStateStreamMcpAuthUpdatedMessage = z.infer<typeof runtimeStateStreamMcpAuthUpdatedMessageSchema>;

export const runtimeStateStreamClineSessionContextUpdatedMessageSchema = z.object({
	type: z.literal("cline_session_context_updated"),
	version: z.number().int().nonnegative(),
});
export type RuntimeStateStreamClineSessionContextUpdatedMessage = z.infer<
	typeof runtimeStateStreamClineSessionContextUpdatedMessageSchema
>;

export const runtimeStateStreamErrorMessageSchema = z.object({
	type: z.literal("error"),
	message: z.string(),
});
export type RuntimeStateStreamErrorMessage = z.infer<typeof runtimeStateStreamErrorMessageSchema>;

export const runtimeStateStreamMessageSchema = z.discriminatedUnion("type", [
	runtimeStateStreamSnapshotMessageSchema,
	runtimeStateStreamWorkspaceStateMessageSchema,
	runtimeStateStreamTaskSessionsMessageSchema,
	runtimeStateStreamProjectsMessageSchema,
	runtimeStateStreamWorkspaceMetadataMessageSchema,
	runtimeStateStreamTaskReadyForReviewMessageSchema,
	runtimeStateStreamReviewEscalationMessageSchema,
	runtimeStateStreamReviewMergedMessageSchema,
	runtimeStateStreamTaskChatMessageSchema,
	runtimeStateStreamTaskChatClearedMessageSchema,
	runtimeStateStreamMcpAuthUpdatedMessageSchema,
	runtimeStateStreamClineSessionContextUpdatedMessageSchema,
	runtimeStateStreamErrorMessageSchema,
]);
export type RuntimeStateStreamMessage = z.infer<typeof runtimeStateStreamMessageSchema>;

export const runtimeProjectsResponseSchema = z.object({
	currentProjectId: z.string().nullable(),
	projects: z.array(runtimeProjectSummarySchema),
});
export type RuntimeProjectsResponse = z.infer<typeof runtimeProjectsResponseSchema>;

export const runtimeProjectAddRequestSchema = z
	.object({
		path: z.string().optional(),
		gitUrl: z.string().optional(),
		initializeGit: z.boolean().optional(),
	})
	.refine((data) => data.path || data.gitUrl, { message: "Either path or gitUrl is required" });
export type RuntimeProjectAddRequest = z.infer<typeof runtimeProjectAddRequestSchema>;

export const runtimeProjectAddResponseSchema = z.object({
	ok: z.boolean(),
	project: runtimeProjectSummarySchema.nullable(),
	requiresGitInitialization: z.boolean().optional(),
	error: z.string().optional(),
});
export type RuntimeProjectAddResponse = z.infer<typeof runtimeProjectAddResponseSchema>;

export const runtimeProjectDirectoryPickerResponseSchema = z.object({
	ok: z.boolean(),
	path: z.string().nullable(),
	error: z.string().optional(),
});
export type RuntimeProjectDirectoryPickerResponse = z.infer<typeof runtimeProjectDirectoryPickerResponseSchema>;

export const runtimeDirectoryListEntrySchema = z.object({
	name: z.string(),
	path: z.string(),
	isGitRepository: z.boolean(),
});
export type RuntimeDirectoryListEntry = z.infer<typeof runtimeDirectoryListEntrySchema>;

export const runtimeDirectoryListRequestSchema = z.object({
	path: z.string().optional(),
});
export type RuntimeDirectoryListRequest = z.infer<typeof runtimeDirectoryListRequestSchema>;

export const runtimeDirectoryListResponseSchema = z.object({
	ok: z.boolean(),
	currentPath: z.string(),
	parentPath: z.string().nullable(),
	rootPath: z.string(),
	entries: z.array(runtimeDirectoryListEntrySchema),
	error: z.string().optional(),
});
export type RuntimeDirectoryListResponse = z.infer<typeof runtimeDirectoryListResponseSchema>;

export const runtimeProjectRemoveRequestSchema = z.object({
	projectId: z.string(),
});
export type RuntimeProjectRemoveRequest = z.infer<typeof runtimeProjectRemoveRequestSchema>;

export const runtimeProjectRemoveResponseSchema = z.object({
	ok: z.boolean(),
	error: z.string().optional(),
});
export type RuntimeProjectRemoveResponse = z.infer<typeof runtimeProjectRemoveResponseSchema>;

export const runtimeWorktreeEnsureRequestSchema = z.object({
	taskId: z.string(),
	baseRef: z.string(),
});
export type RuntimeWorktreeEnsureRequest = z.infer<typeof runtimeWorktreeEnsureRequestSchema>;

export const runtimeWorktreeEnsureResponseSchema = z.union([
	z.object({
		ok: z.literal(true),
		path: z.string(),
		baseRef: z.string(),
		baseCommit: z.string(),
		warning: z.string().optional(),
		error: z.string().optional(),
	}),
	z.object({
		ok: z.literal(false),
		path: z.null(),
		baseRef: z.string(),
		baseCommit: z.null(),
		error: z.string().optional(),
	}),
]);
export type RuntimeWorktreeEnsureResponse = z.infer<typeof runtimeWorktreeEnsureResponseSchema>;

export const runtimeWorktreeDeleteRequestSchema = z.object({
	taskId: z.string(),
});
export type RuntimeWorktreeDeleteRequest = z.infer<typeof runtimeWorktreeDeleteRequestSchema>;

export const runtimeWorktreeDeleteResponseSchema = z.object({
	ok: z.boolean(),
	removed: z.boolean(),
	error: z.string().optional(),
});
export type RuntimeWorktreeDeleteResponse = z.infer<typeof runtimeWorktreeDeleteResponseSchema>;

export const runtimeTaskWorkspaceInfoRequestSchema = z.object({
	taskId: z.string(),
	baseRef: z.string(),
});
export type RuntimeTaskWorkspaceInfoRequest = z.infer<typeof runtimeTaskWorkspaceInfoRequestSchema>;

export const runtimeTaskWorkspaceInfoResponseSchema = z.object({
	taskId: z.string(),
	path: z.string(),
	exists: z.boolean(),
	baseRef: z.string(),
	branch: z.string().nullable(),
	isDetached: z.boolean(),
	headCommit: z.string().nullable(),
});
export type RuntimeTaskWorkspaceInfoResponse = z.infer<typeof runtimeTaskWorkspaceInfoResponseSchema>;

export const runtimeProjectShortcutSchema = z.object({
	label: z.string(),
	command: z.string(),
	icon: z.string().optional(),
});
export type RuntimeProjectShortcut = z.infer<typeof runtimeProjectShortcutSchema>;

export const runtimeClineOauthProviderSchema = z.enum(["cline", "oca", "openai-codex"]);
export type RuntimeClineOauthProvider = z.infer<typeof runtimeClineOauthProviderSchema>;

export const runtimeClineProviderSettingsSchema = z.object({
	providerId: z.string().nullable(),
	modelId: z.string().nullable(),
	baseUrl: z.string().nullable(),
	reasoningEffort: runtimeClineReasoningEffortSchema.nullable().optional(),
	apiKeyConfigured: z.boolean(),
	oauthProvider: runtimeClineOauthProviderSchema.nullable(),
	oauthAccessTokenConfigured: z.boolean(),
	oauthRefreshTokenConfigured: z.boolean(),
	oauthAccountId: z.string().nullable(),
	oauthExpiresAt: z.number().int().positive().nullable(),
});
export type RuntimeClineProviderSettings = z.infer<typeof runtimeClineProviderSettingsSchema>;

export const runtimeClineAccountProfileSchema = z.object({
	accountId: z.string().nullable(),
	email: z.string().nullable(),
	displayName: z.string().nullable(),
});
export type RuntimeClineAccountProfile = z.infer<typeof runtimeClineAccountProfileSchema>;

export const runtimeClineAccountProfileResponseSchema = z.object({
	profile: runtimeClineAccountProfileSchema.nullable(),
	error: z.string().optional(),
});
export type RuntimeClineAccountProfileResponse = z.infer<typeof runtimeClineAccountProfileResponseSchema>;

export const runtimeClineKanbanAccessResponseSchema = z.object({
	enabled: z.boolean(),
	error: z.string().optional(),
});
export type RuntimeClineKanbanAccessResponse = z.infer<typeof runtimeClineKanbanAccessResponseSchema>;

export const runtimeClineAccountOrganizationSchema = z.object({
	organizationId: z.string(),
	name: z.string(),
	active: z.boolean(),
	roles: z.array(z.string()),
});
export type RuntimeClineAccountOrganization = z.infer<typeof runtimeClineAccountOrganizationSchema>;

export const runtimeClineAccountOrganizationsResponseSchema = z.object({
	organizations: z.array(runtimeClineAccountOrganizationSchema),
	error: z.string().optional(),
});
export type RuntimeClineAccountOrganizationsResponse = z.infer<typeof runtimeClineAccountOrganizationsResponseSchema>;

export const runtimeClineAccountBalanceResponseSchema = z.object({
	balance: z.number().nullable(),
	activeAccountLabel: z.string().nullable(),
	activeOrganizationId: z.string().nullable(),
	error: z.string().optional(),
});
export type RuntimeClineAccountBalanceResponse = z.infer<typeof runtimeClineAccountBalanceResponseSchema>;

export const runtimeClineAccountSwitchRequestSchema = z.object({
	organizationId: z.string().nullable(),
});
export type RuntimeClineAccountSwitchRequest = z.infer<typeof runtimeClineAccountSwitchRequestSchema>;

export const runtimeClineAccountSwitchResponseSchema = z.object({
	ok: z.boolean(),
	error: z.string().optional(),
});
export type RuntimeClineAccountSwitchResponse = z.infer<typeof runtimeClineAccountSwitchResponseSchema>;

export const runtimeFeaturebaseTokenResponseSchema = z.object({
	featurebaseJwt: z.string(),
});
export type RuntimeFeaturebaseTokenResponse = z.infer<typeof runtimeFeaturebaseTokenResponseSchema>;

export const runtimeClineProviderCatalogItemSchema = z.object({
	id: z.string(),
	name: z.string(),
	oauthSupported: z.boolean(),
	enabled: z.boolean(),
	defaultModelId: z.string().nullable(),
	baseUrl: z.string().nullable(),
	supportsBaseUrl: z.boolean(),
	env: z.array(z.string()).optional(),
});
export type RuntimeClineProviderCatalogItem = z.infer<typeof runtimeClineProviderCatalogItemSchema>;

export const runtimeClineProviderCatalogResponseSchema = z.object({
	providers: z.array(runtimeClineProviderCatalogItemSchema),
});
export type RuntimeClineProviderCatalogResponse = z.infer<typeof runtimeClineProviderCatalogResponseSchema>;

export const runtimeClineProviderModelsRequestSchema = z.object({
	providerId: z.string(),
});
export type RuntimeClineProviderModelsRequest = z.infer<typeof runtimeClineProviderModelsRequestSchema>;

export const runtimeClineProviderModelSchema = z.object({
	id: z.string(),
	name: z.string(),
	supportsVision: z.boolean().optional(),
	supportsAttachments: z.boolean().optional(),
	supportsReasoningEffort: z.boolean().optional(),
});
export type RuntimeClineProviderModel = z.infer<typeof runtimeClineProviderModelSchema>;

export const runtimeClineProviderModelsResponseSchema = z.object({
	providerId: z.string(),
	models: z.array(runtimeClineProviderModelSchema),
});
export type RuntimeClineProviderModelsResponse = z.infer<typeof runtimeClineProviderModelsResponseSchema>;

export const runtimeClineProviderCapabilitySchema = z.enum([
	"streaming",
	"tools",
	"reasoning",
	"vision",
	"prompt-cache",
]);
export type RuntimeClineProviderCapability = z.infer<typeof runtimeClineProviderCapabilitySchema>;

export const runtimeClineAddProviderRequestSchema = z.object({
	providerId: z.string(),
	name: z.string(),
	baseUrl: z.string(),
	apiKey: z.string().nullable().optional(),
	headers: z.record(z.string(), z.string()).optional(),
	timeoutMs: z.number().int().positive().optional(),
	models: z.array(z.string()),
	defaultModelId: z.string().nullable().optional(),
	modelsSourceUrl: z.string().nullable().optional(),
	capabilities: z.array(runtimeClineProviderCapabilitySchema).optional(),
});
export type RuntimeClineAddProviderRequest = z.infer<typeof runtimeClineAddProviderRequestSchema>;

export const runtimeClineAddProviderResponseSchema = runtimeClineProviderSettingsSchema;
export type RuntimeClineAddProviderResponse = z.infer<typeof runtimeClineAddProviderResponseSchema>;

export const runtimeClineUpdateProviderRequestSchema = z.object({
	providerId: z.string(),
	name: z.string().optional(),
	baseUrl: z.string().optional(),
	apiKey: z.string().nullable().optional(),
	headers: z.record(z.string(), z.string()).nullable().optional(),
	timeoutMs: z.number().int().positive().nullable().optional(),
	models: z.array(z.string()).optional(),
	defaultModelId: z.string().nullable().optional(),
	modelsSourceUrl: z.string().nullable().optional(),
	capabilities: z.array(runtimeClineProviderCapabilitySchema).optional(),
});
export type RuntimeClineUpdateProviderRequest = z.infer<typeof runtimeClineUpdateProviderRequestSchema>;

export const runtimeClineUpdateProviderResponseSchema = runtimeClineProviderSettingsSchema;
export type RuntimeClineUpdateProviderResponse = z.infer<typeof runtimeClineUpdateProviderResponseSchema>;

export const runtimeClineOauthLoginRequestSchema = z.object({
	provider: runtimeClineOauthProviderSchema,
	baseUrl: z.string().nullable().optional(),
});
export type RuntimeClineOauthLoginRequest = z.infer<typeof runtimeClineOauthLoginRequestSchema>;

export const runtimeClineOauthLoginResponseSchema = z.object({
	ok: z.boolean(),
	provider: runtimeClineOauthProviderSchema,
	settings: runtimeClineProviderSettingsSchema.optional(),
	error: z.string().optional(),
});
export type RuntimeClineOauthLoginResponse = z.infer<typeof runtimeClineOauthLoginResponseSchema>;

export const runtimeClineDeviceAuthStartResponseSchema = z.object({
	deviceCode: z.string(),
	userCode: z.string(),
	verificationUrl: z.string(),
	expiresInSeconds: z.number(),
	pollIntervalSeconds: z.number(),
});
export type RuntimeClineDeviceAuthStartResponse = z.infer<typeof runtimeClineDeviceAuthStartResponseSchema>;

export const runtimeClineDeviceAuthCompleteRequestSchema = z.object({
	deviceCode: z.string(),
	expiresInSeconds: z.number(),
	pollIntervalSeconds: z.number(),
	baseUrl: z.string().nullable().optional(),
});
export type RuntimeClineDeviceAuthCompleteRequest = z.infer<typeof runtimeClineDeviceAuthCompleteRequestSchema>;

export const runtimeClineDeviceAuthCompleteResponseSchema = runtimeClineOauthLoginResponseSchema;
export type RuntimeClineDeviceAuthCompleteResponse = z.infer<typeof runtimeClineDeviceAuthCompleteResponseSchema>;

export const runtimeClineProviderSettingsSaveRequestSchema = z.object({
	providerId: z.string(),
	modelId: z.string().nullable().optional(),
	apiKey: z.string().nullable().optional(),
	baseUrl: z.string().nullable().optional(),
	reasoningEffort: runtimeClineReasoningEffortSchema.nullable().optional(),
	region: z.string().nullable().optional(),
	aws: z
		.object({
			accessKey: z.string().nullable().optional(),
			secretKey: z.string().nullable().optional(),
			sessionToken: z.string().nullable().optional(),
			region: z.string().nullable().optional(),
			profile: z.string().nullable().optional(),
			authentication: z.enum(["iam", "api-key", "profile"]).nullable().optional(),
			endpoint: z.string().nullable().optional(),
		})
		.optional(),
	gcp: z
		.object({
			projectId: z.string().nullable().optional(),
			region: z.string().nullable().optional(),
		})
		.optional(),
});
export type RuntimeClineProviderSettingsSaveRequest = z.infer<typeof runtimeClineProviderSettingsSaveRequestSchema>;

export const runtimeClineProviderSettingsSaveResponseSchema = runtimeClineProviderSettingsSchema;
export type RuntimeClineProviderSettingsSaveResponse = z.infer<typeof runtimeClineProviderSettingsSaveResponseSchema>;

const runtimeClineMcpServerBaseSchema = z.object({
	name: z.string(),
	disabled: z.boolean(),
});

export const runtimeClineMcpServerSchema = z.discriminatedUnion("type", [
	runtimeClineMcpServerBaseSchema.extend({
		type: z.literal("stdio"),
		command: z.string(),
		args: z.array(z.string()).optional(),
		cwd: z.string().optional(),
		env: z.record(z.string(), z.string()).optional(),
	}),
	runtimeClineMcpServerBaseSchema.extend({
		type: z.literal("sse"),
		url: z.string().url(),
		headers: z.record(z.string(), z.string()).optional(),
	}),
	runtimeClineMcpServerBaseSchema.extend({
		type: z.literal("streamableHttp"),
		url: z.string().url(),
		headers: z.record(z.string(), z.string()).optional(),
	}),
]);
export type RuntimeClineMcpServer = z.infer<typeof runtimeClineMcpServerSchema>;

export const runtimeClineMcpSettingsResponseSchema = z.object({
	path: z.string(),
	servers: z.array(runtimeClineMcpServerSchema),
});
export type RuntimeClineMcpSettingsResponse = z.infer<typeof runtimeClineMcpSettingsResponseSchema>;

export const runtimeClineMcpSettingsSaveRequestSchema = z.object({
	servers: z.array(runtimeClineMcpServerSchema),
});
export type RuntimeClineMcpSettingsSaveRequest = z.infer<typeof runtimeClineMcpSettingsSaveRequestSchema>;

export const runtimeClineMcpSettingsSaveResponseSchema = runtimeClineMcpSettingsResponseSchema;
export type RuntimeClineMcpSettingsSaveResponse = z.infer<typeof runtimeClineMcpSettingsSaveResponseSchema>;

export const runtimeClineMcpAuthStatusResponseSchema = z.object({
	statuses: z.array(runtimeClineMcpServerAuthStatusSchema),
});
export type RuntimeClineMcpAuthStatusResponse = z.infer<typeof runtimeClineMcpAuthStatusResponseSchema>;

export const runtimeClineMcpOAuthRequestSchema = z.object({
	serverName: z.string(),
});
export type RuntimeClineMcpOAuthRequest = z.infer<typeof runtimeClineMcpOAuthRequestSchema>;

export const runtimeClineMcpOAuthResponseSchema = z.object({
	serverName: z.string(),
	authorized: z.literal(true),
	message: z.string(),
});
export type RuntimeClineMcpOAuthResponse = z.infer<typeof runtimeClineMcpOAuthResponseSchema>;

export const runtimeCommandRunRequestSchema = z.object({
	command: z.string(),
});
export type RuntimeCommandRunRequest = z.infer<typeof runtimeCommandRunRequestSchema>;

export const runtimeCommandRunResponseSchema = z.object({
	exitCode: z.number(),
	stdout: z.string(),
	stderr: z.string(),
	combinedOutput: z.string(),
	durationMs: z.number(),
});
export type RuntimeCommandRunResponse = z.infer<typeof runtimeCommandRunResponseSchema>;

export const runtimeOpenFileRequestSchema = z.object({
	filePath: z.string(),
});
export type RuntimeOpenFileRequest = z.infer<typeof runtimeOpenFileRequestSchema>;

export const runtimeOpenFileResponseSchema = z.object({
	ok: z.boolean(),
});
export type RuntimeOpenFileResponse = z.infer<typeof runtimeOpenFileResponseSchema>;

export const runtimeDebugResetAllStateResponseSchema = z.object({
	ok: z.boolean(),
	clearedPaths: z.array(z.string()),
});
export type RuntimeDebugResetAllStateResponse = z.infer<typeof runtimeDebugResetAllStateResponseSchema>;

export const runtimeUpdateStatusResponseSchema = z.object({
	currentVersion: z.string(),
	latestVersion: z.string().nullable(),
	updateAvailable: z.boolean(),
	updateTiming: z.enum(["startup", "shutdown"]).nullable(),
	installCommand: z.string().nullable(),
});
export type RuntimeUpdateStatusResponse = z.infer<typeof runtimeUpdateStatusResponseSchema>;

export const runtimeRunUpdateResponseSchema = z.object({
	status: z.enum([
		"updated",
		"already_up_to_date",
		"cache_refreshed",
		"unsupported_installation",
		"check_failed",
		"update_failed",
	]),
	currentVersion: z.string(),
	latestVersion: z.string().nullable(),
	message: z.string(),
});
export type RuntimeRunUpdateResponse = z.infer<typeof runtimeRunUpdateResponseSchema>;

export const runtimeAgentDefinitionSchema = z.object({
	id: runtimeAgentIdSchema,
	label: z.string(),
	binary: z.string(),
	command: z.string(),
	defaultArgs: z.array(z.string()),
	installed: z.boolean(),
	configured: z.boolean(),
});
export type RuntimeAgentDefinition = z.infer<typeof runtimeAgentDefinitionSchema>;

// Realtime speech-to-speech provider for Jarvis voice mode. "gemini-live"
// (Gemini Live on Vertex AI) is the primary, backend-proxied path whose
// credential is a Google service account resolved via ADC — there is no
// user-entered API key. "openai-realtime" is the secondary provider behind the
// same seam and is the only branch that uses the write-only jarvisApiKey field.
export const runtimeJarvisRealtimeProviderSchema = z.enum(["gemini-live", "openai-realtime"]);
export type RuntimeJarvisRealtimeProvider = z.infer<typeof runtimeJarvisRealtimeProviderSchema>;

export const runtimeConfigResponseSchema = z.object({
	selectedAgentId: runtimeAgentIdSchema,
	selectedShortcutLabel: z.string().nullable(),
	agentAutonomousModeEnabled: z.boolean(),
	debugModeEnabled: z.boolean().optional(),
	effectiveCommand: z.string().nullable(),
	globalConfigPath: z.string(),
	projectConfigPath: z.string().nullable(),
	readyForReviewNotificationsEnabled: z.boolean(),
	detectedCommands: z.array(z.string()),
	agents: z.array(runtimeAgentDefinitionSchema),
	shortcuts: z.array(runtimeProjectShortcutSchema),
	clineProviderSettings: runtimeClineProviderSettingsSchema,
	commitPromptTemplate: z.string(),
	openPrPromptTemplate: z.string(),
	reviewMergePromptTemplate: z.string(),
	commitPromptTemplateDefault: z.string(),
	openPrPromptTemplateDefault: z.string(),
	reviewMergePromptTemplateDefault: z.string(),
	// Jarvis voice mode (non-secret settings). The realtime credential itself is
	// never part of this response; only `jarvisCredentialConfigured` reflects
	// whether the active provider's credential is available server-side.
	jarvisEnabled: z.boolean(),
	jarvisRealtimeProvider: runtimeJarvisRealtimeProviderSchema,
	jarvisRealtimeModel: z.string(),
	// Vertex region for the primary gemini-live provider. Empty means "use the
	// server default" (JARVIS_VERTEX_REGION env, then us-central1).
	jarvisVertexRegion: z.string(),
	jarvisVoice: z.string(),
	jarvisProactiveEnabled: z.boolean(),
	jarvisAllowDestructiveActions: z.boolean(),
	jarvisCredentialConfigured: z.boolean(),
});
export type RuntimeConfigResponse = z.infer<typeof runtimeConfigResponseSchema>;

export const runtimeConfigSaveRequestSchema = z.object({
	selectedAgentId: runtimeAgentIdSchema.optional(),
	selectedShortcutLabel: z.string().nullable().optional(),
	agentAutonomousModeEnabled: z.boolean().optional(),
	shortcuts: z.array(runtimeProjectShortcutSchema).optional(),
	readyForReviewNotificationsEnabled: z.boolean().optional(),
	commitPromptTemplate: z.string().optional(),
	openPrPromptTemplate: z.string().optional(),
	reviewMergePromptTemplate: z.string().optional(),
	jarvisEnabled: z.boolean().optional(),
	jarvisRealtimeProvider: runtimeJarvisRealtimeProviderSchema.optional(),
	jarvisRealtimeModel: z.string().optional(),
	jarvisVertexRegion: z.string().optional(),
	jarvisVoice: z.string().optional(),
	jarvisProactiveEnabled: z.boolean().optional(),
	jarvisAllowDestructiveActions: z.boolean().optional(),
	// Write-only. Stored server-side via the Jarvis credential service for the
	// secondary openai-realtime provider and stripped before any config write;
	// it is never echoed back in runtimeConfigResponseSchema.
	jarvisApiKey: z.string().nullable().optional(),
	// Write-only. The primary gemini-live provider's Vertex service-account JSON,
	// stored server-side via the Jarvis credential service (mode 600) and stripped
	// before any config write; never echoed back. Only `jarvisCredentialConfigured`
	// reflects its presence.
	jarvisVertexServiceAccountKey: z.string().nullable().optional(),
});
export type RuntimeConfigSaveRequest = z.infer<typeof runtimeConfigSaveRequestSchema>;

// Result of opening/authorizing a Jarvis realtime session.
//
// For the PRIMARY gemini-live provider the short-lived Vertex OAuth2 bearer is
// intentionally absent — it is broadly scoped, consumed only by the backend Live
// WebSocket proxy, and must never reach the browser (`clientSecret` is null).
//
// For the SECONDARY openai-realtime provider, `clientSecret` carries the OpenAI
// ephemeral `client_secret`: a short-TTL token explicitly designed for a
// browser-direct WebRTC handshake. It is NOT the account API key (which stays
// server-side) and is safe to hand to the browser for one handshake.
export const runtimeJarvisRealtimeSessionResponseSchema = z.object({
	ok: z.boolean(),
	provider: runtimeJarvisRealtimeProviderSchema,
	model: z.string(),
	voice: z.string(),
	expiresAt: z.number().nullable().optional(),
	clientSecret: z.string().nullable().optional(),
	error: z.string().optional(),
});
export type RuntimeJarvisRealtimeSessionResponse = z.infer<typeof runtimeJarvisRealtimeSessionResponseSchema>;

// Solicited round-trip between Jarvis and the Kanban sidebar (home) agent when
// that agent is Claude Code (or another non-Cline terminal agent). The request
// carries the spoken question and the resolved board-thread (sprint lane or
// review/merge lane) it targets; the response carries the agent's final reply (or
// `timedOut`/`error` when it could not answer). Gated server-side by jarvisEnabled
// and the workspace scope.
export const runtimeJarvisHomeAgentAskRequestSchema = z.object({
	message: z.string(),
	// The board-thread id (sprint lane / review-merge lane) to query. Omitted →
	// the primary (default sprint) lane. Drives which `__home_agent__:<ws>:<thread>:claude`
	// session the headless query targets and the lane scope it runs under.
	threadId: z.string().optional(),
	// Set by agent-to-agent CLI consults (`kanban agent message --await-reply`) so
	// the read-only one-shot runs even when Jarvis voice mode is disabled. Voice
	// mode is irrelevant to a board agent consulting another lane. Defaults to the
	// Jarvis voice behavior (gate applies) when omitted.
	bypassVoiceModeGate: z.boolean().optional(),
});
export type RuntimeJarvisHomeAgentAskRequest = z.infer<typeof runtimeJarvisHomeAgentAskRequestSchema>;

export const runtimeJarvisHomeAgentAskResponseSchema = z.object({
	ok: z.boolean(),
	reply: z.string().nullable(),
	timedOut: z.boolean().optional(),
	error: z.string().optional(),
});
export type RuntimeJarvisHomeAgentAskResponse = z.infer<typeof runtimeJarvisHomeAgentAskResponseSchema>;

// Agent-to-agent DELEGATE: deliver a message into another lane's live home-agent
// session (the `kanban agent message` default, fire-and-forget). The runtime
// resolves the target lane's home-agent session id, lazily boots it if it is not
// running, and delivers the message. `threadId` is the target board-thread id.
export const runtimeThreadAgentMessageRequestSchema = z.object({
	threadId: z.string(),
	message: z.string(),
});
export type RuntimeThreadAgentMessageRequest = z.infer<typeof runtimeThreadAgentMessageRequestSchema>;

export const runtimeThreadAgentMessageResponseSchema = z.object({
	ok: z.boolean(),
	threadId: z.string(),
	// The resolved `__home_agent__:<ws>:<thread>:<agent>` session id the message was
	// delivered to.
	sessionId: z.string(),
	// True when the target lane's home agent was not running and was lazily booted
	// with the message as its initial prompt; false when delivered into an already
	// live session.
	booted: z.boolean(),
	error: z.string().optional(),
});
export type RuntimeThreadAgentMessageResponse = z.infer<typeof runtimeThreadAgentMessageResponseSchema>;

// User/agent feedback submitted from the web dialog or the `kanban feedback` CLI.
// The runtime posts it as a GitHub issue on the fork (see feedback-service.ts).
// `source` distinguishes a human submission from an agent one (→ GitHub label and
// title context); `type` maps to a `type:*` label and a title prefix.
export const runtimeFeedbackSourceSchema = z.enum(["human", "agent"]);
export type RuntimeFeedbackSource = z.infer<typeof runtimeFeedbackSourceSchema>;

export const runtimeFeedbackTypeSchema = z.enum(["bug", "idea", "other"]);
export type RuntimeFeedbackType = z.infer<typeof runtimeFeedbackTypeSchema>;

export const runtimeSubmitFeedbackRequestSchema = z.object({
	source: runtimeFeedbackSourceSchema,
	type: runtimeFeedbackTypeSchema,
	// Optional explicit issue title; derived from the body's first line when omitted.
	title: z.string().optional(),
	// The feedback text (becomes the issue body, with an auto-context block appended).
	body: z.string(),
	// Optional client-known context attached to the issue body. The runtime also
	// fills server-side context (app version, platform, workspace path).
	taskId: z.string().optional(),
	projectId: z.string().optional(),
	boardColumn: z.string().optional(),
});
export type RuntimeSubmitFeedbackRequest = z.infer<typeof runtimeSubmitFeedbackRequestSchema>;

export const runtimeSubmitFeedbackResponseSchema = z.object({
	ok: z.boolean(),
	// The created issue URL on success.
	issueUrl: z.string().optional(),
	// The resolved destination repo (owner/repo).
	repo: z.string().optional(),
	// Which path posted the issue: the gh CLI or the REST API fallback.
	via: z.enum(["gh", "rest"]).optional(),
	error: z.string().optional(),
});
export type RuntimeSubmitFeedbackResponse = z.infer<typeof runtimeSubmitFeedbackResponseSchema>;

export const runtimeTaskSessionStartRequestSchema = z.object({
	taskId: z.string(),
	prompt: z.string(),
	/** Display title from the Kanban task card. Propagated to SDK session metadata as a convenience copy. */
	taskTitle: z.string().optional(),
	images: z.array(runtimeTaskImageSchema).optional(),
	startInPlanMode: z.boolean().optional(),
	mode: runtimeTaskSessionModeSchema.optional(),
	resumeFromTrash: z.boolean().optional(),
	baseRef: z.string(),
	cols: z.number().int().positive().optional(),
	rows: z.number().int().positive().optional(),
	agentId: runtimeAgentIdSchema.optional(),
	clineSettings: runtimeTaskClineSettingsSchema.optional(),
});
export type RuntimeTaskSessionStartRequest = z.infer<typeof runtimeTaskSessionStartRequestSchema>;

export const runtimeTaskSessionStartResponseSchema = z.object({
	ok: z.boolean(),
	summary: runtimeTaskSessionSummarySchema.nullable(),
	error: z.string().optional(),
});
export type RuntimeTaskSessionStartResponse = z.infer<typeof runtimeTaskSessionStartResponseSchema>;

export const runtimeTaskSessionStopRequestSchema = z.object({
	taskId: z.string(),
});
export type RuntimeTaskSessionStopRequest = z.infer<typeof runtimeTaskSessionStopRequestSchema>;

export const runtimeTaskSessionStopResponseSchema = z.object({
	ok: z.boolean(),
	summary: runtimeTaskSessionSummarySchema.nullable(),
	error: z.string().optional(),
});
export type RuntimeTaskSessionStopResponse = z.infer<typeof runtimeTaskSessionStopResponseSchema>;

export const runtimeTaskSessionDisposeRequestSchema = z.object({
	taskId: z.string(),
});
export type RuntimeTaskSessionDisposeRequest = z.infer<typeof runtimeTaskSessionDisposeRequestSchema>;

export const runtimeTaskSessionDisposeResponseSchema = z.object({
	ok: z.boolean(),
	error: z.string().optional(),
});
export type RuntimeTaskSessionDisposeResponse = z.infer<typeof runtimeTaskSessionDisposeResponseSchema>;

export const runtimeTaskSessionInputRequestSchema = z.object({
	taskId: z.string(),
	text: z.string(),
	appendNewline: z.boolean().optional(),
});
export type RuntimeTaskSessionInputRequest = z.infer<typeof runtimeTaskSessionInputRequestSchema>;

export const runtimeTaskSessionInputResponseSchema = z.object({
	ok: z.boolean(),
	summary: runtimeTaskSessionSummarySchema.nullable(),
	error: z.string().optional(),
});
export type RuntimeTaskSessionInputResponse = z.infer<typeof runtimeTaskSessionInputResponseSchema>;

export const runtimeTaskChatMessageSchema = z.object({
	id: z.string(),
	role: z.enum(["user", "assistant", "system", "tool", "reasoning", "status"]),
	content: z.string(),
	images: z.array(runtimeTaskImageSchema).optional(),
	createdAt: z.number(),
	meta: z
		.object({
			toolName: z.string().nullable().optional(),
			hookEventName: z.string().nullable().optional(),
			toolCallId: z.string().nullable().optional(),
			streamType: z.string().nullable().optional(),
			messageKind: z.string().nullable().optional(),
			displayRole: z.string().nullable().optional(),
			reason: z.string().nullable().optional(),
		})
		.nullable()
		.optional(),
});
export type RuntimeTaskChatMessage = z.infer<typeof runtimeTaskChatMessageSchema>;

export const runtimeTaskChatMessagesRequestSchema = z.object({
	taskId: z.string(),
	// Optional pagination. Omitting both returns the full transcript (legacy
	// behavior). `limit` caps how many messages are returned; `before` is a
	// message id cursor — only messages strictly older than it are considered,
	// so the UI can load earlier pages without ever shipping the whole array.
	limit: z.number().int().positive().max(2000).optional(),
	before: z.string().optional(),
});
export type RuntimeTaskChatMessagesRequest = z.infer<typeof runtimeTaskChatMessagesRequestSchema>;

export const runtimeTaskChatMessagesResponseSchema = z.object({
	ok: z.boolean(),
	messages: z.array(runtimeTaskChatMessageSchema),
	// True when older messages exist before the returned window.
	hasMore: z.boolean().optional(),
	error: z.string().optional(),
});
export type RuntimeTaskChatMessagesResponse = z.infer<typeof runtimeTaskChatMessagesResponseSchema>;

// Where a task's activity (for the Jarvis `get_task_activity` read) was sourced
// from: a native-Cline chat transcript, a terminal (PTY) agent's recent output,
// only the latest hook activity, or nothing available.
export const runtimeTaskActivitySourceSchema = z.enum(["cline", "terminal", "hook", "none"]);
export type RuntimeTaskActivitySource = z.infer<typeof runtimeTaskActivitySourceSchema>;

export const runtimeTaskActivityRequestSchema = z.object({
	taskId: z.string(),
	// Caps how many of the newest Cline chat messages are returned. Terminal
	// agents have no chat messages, so this only bounds the native-Cline path.
	// Omitting it returns the full transcript (legacy behavior).
	limit: z.number().int().positive().max(2000).optional(),
});
export type RuntimeTaskActivityRequest = z.infer<typeof runtimeTaskActivityRequestSchema>;

// A unified "what is this agent doing" read that works for BOTH native-Cline and
// terminal (Claude Code / Codex / …) agents. Native-Cline agents return their
// chat transcript; terminal agents — whose chat store is empty — instead return
// the recent terminal output and the latest hook activity, so Jarvis always has
// something concrete to summarize.
export const runtimeTaskActivityResponseSchema = z.object({
	ok: z.boolean(),
	source: runtimeTaskActivitySourceSchema,
	// Native-Cline transcript window. Empty for terminal agents.
	messages: z.array(runtimeTaskChatMessageSchema),
	// Recent terminal output (plain text, size-bounded) for terminal agents whose
	// chat store is empty. Null for Cline agents or when no PTY mirror exists.
	terminalOutput: z.string().nullable().default(null),
	// The latest captured hook activity (current tool / final message), used to
	// enrich a terminal agent's summary. Null when none has been captured.
	hookActivity: runtimeTaskHookActivitySchema.nullable().default(null),
	error: z.string().optional(),
});
export type RuntimeTaskActivityResponse = z.infer<typeof runtimeTaskActivityResponseSchema>;

export const runtimeTaskChatSendRequestSchema = z.object({
	taskId: z.string(),
	text: z.string(),
	images: z.array(runtimeTaskImageSchema).optional(),
	mode: runtimeTaskSessionModeSchema.optional(),
});
export type RuntimeTaskChatSendRequest = z.infer<typeof runtimeTaskChatSendRequestSchema>;

export const runtimeTaskChatSendResponseSchema = z.object({
	ok: z.boolean(),
	summary: runtimeTaskSessionSummarySchema.nullable(),
	message: runtimeTaskChatMessageSchema.nullable().optional(),
	error: z.string().optional(),
});
export type RuntimeTaskChatSendResponse = z.infer<typeof runtimeTaskChatSendResponseSchema>;

export const runtimeTaskChatReloadRequestSchema = z.object({
	taskId: z.string(),
});
export type RuntimeTaskChatReloadRequest = z.infer<typeof runtimeTaskChatReloadRequestSchema>;

export const runtimeTaskChatReloadResponseSchema = z.object({
	ok: z.boolean(),
	summary: runtimeTaskSessionSummarySchema.nullable(),
	error: z.string().optional(),
});
export type RuntimeTaskChatReloadResponse = z.infer<typeof runtimeTaskChatReloadResponseSchema>;

export const runtimeTaskChatAbortRequestSchema = z.object({
	taskId: z.string(),
});
export type RuntimeTaskChatAbortRequest = z.infer<typeof runtimeTaskChatAbortRequestSchema>;

export const runtimeTaskChatAbortResponseSchema = z.object({
	ok: z.boolean(),
	summary: runtimeTaskSessionSummarySchema.nullable(),
	error: z.string().optional(),
});
export type RuntimeTaskChatAbortResponse = z.infer<typeof runtimeTaskChatAbortResponseSchema>;

export const runtimeTaskChatCancelRequestSchema = z.object({
	taskId: z.string(),
});
export type RuntimeTaskChatCancelRequest = z.infer<typeof runtimeTaskChatCancelRequestSchema>;

export const runtimeTaskChatCancelResponseSchema = z.object({
	ok: z.boolean(),
	summary: runtimeTaskSessionSummarySchema.nullable(),
	error: z.string().optional(),
});
export type RuntimeTaskChatCancelResponse = z.infer<typeof runtimeTaskChatCancelResponseSchema>;

export const runtimeShellSessionStartRequestSchema = z.object({
	taskId: z.string(),
	cols: z.number().int().positive().optional(),
	rows: z.number().int().positive().optional(),
	workspaceTaskId: z.string().optional(),
	baseRef: z.string(),
});
export type RuntimeShellSessionStartRequest = z.infer<typeof runtimeShellSessionStartRequestSchema>;

export const runtimeShellSessionStartResponseSchema = z.object({
	ok: z.boolean(),
	summary: runtimeTaskSessionSummarySchema.nullable(),
	shellBinary: z.string().nullable().optional(),
	error: z.string().optional(),
});
export type RuntimeShellSessionStartResponse = z.infer<typeof runtimeShellSessionStartResponseSchema>;

export const runtimeTerminalWsResizeMessageSchema = z.object({
	type: z.literal("resize"),
	cols: z.number().int().positive(),
	rows: z.number().int().positive(),
	pixelWidth: z.number().int().positive().optional(),
	pixelHeight: z.number().int().positive().optional(),
});
export type RuntimeTerminalWsResizeMessage = z.infer<typeof runtimeTerminalWsResizeMessageSchema>;

export const runtimeTerminalWsStopMessageSchema = z.object({
	type: z.literal("stop"),
});
export type RuntimeTerminalWsStopMessage = z.infer<typeof runtimeTerminalWsStopMessageSchema>;

export const runtimeTerminalWsOutputAckMessageSchema = z.object({
	type: z.literal("output_ack"),
	bytes: z.number().int().nonnegative(),
});
export type RuntimeTerminalWsOutputAckMessage = z.infer<typeof runtimeTerminalWsOutputAckMessageSchema>;

export const runtimeTerminalWsRestoreCompleteMessageSchema = z.object({
	type: z.literal("restore_complete"),
});
export type RuntimeTerminalWsRestoreCompleteMessage = z.infer<typeof runtimeTerminalWsRestoreCompleteMessageSchema>;

export const runtimeTerminalWsClientMessageSchema = z.discriminatedUnion("type", [
	runtimeTerminalWsResizeMessageSchema,
	runtimeTerminalWsStopMessageSchema,
	runtimeTerminalWsOutputAckMessageSchema,
	runtimeTerminalWsRestoreCompleteMessageSchema,
]);
export type RuntimeTerminalWsClientMessage = z.infer<typeof runtimeTerminalWsClientMessageSchema>;

export const runtimeTerminalWsStateMessageSchema = z.object({
	type: z.literal("state"),
	summary: runtimeTaskSessionSummarySchema,
});
export type RuntimeTerminalWsStateMessage = z.infer<typeof runtimeTerminalWsStateMessageSchema>;

export const runtimeTerminalWsErrorMessageSchema = z.object({
	type: z.literal("error"),
	message: z.string(),
});
export type RuntimeTerminalWsErrorMessage = z.infer<typeof runtimeTerminalWsErrorMessageSchema>;

export const runtimeTerminalWsExitMessageSchema = z.object({
	type: z.literal("exit"),
	code: z.number().nullable(),
});
export type RuntimeTerminalWsExitMessage = z.infer<typeof runtimeTerminalWsExitMessageSchema>;

export const runtimeTerminalWsRestoreMessageSchema = z.object({
	type: z.literal("restore"),
	snapshot: z.string(),
	cols: z.number().int().positive().nullable().optional(),
	rows: z.number().int().positive().nullable().optional(),
	// True when the snapshot is a recovery placeholder for a session whose live
	// process died (restart/crash). The client shows a Resume affordance and
	// blocks input until the agent is reconnected.
	requiresResume: z.boolean().optional(),
});
export type RuntimeTerminalWsRestoreMessage = z.infer<typeof runtimeTerminalWsRestoreMessageSchema>;

export const runtimeTerminalWsServerMessageSchema = z.discriminatedUnion("type", [
	runtimeTerminalWsStateMessageSchema,
	runtimeTerminalWsErrorMessageSchema,
	runtimeTerminalWsExitMessageSchema,
	runtimeTerminalWsRestoreMessageSchema,
]);
export type RuntimeTerminalWsServerMessage = z.infer<typeof runtimeTerminalWsServerMessageSchema>;

export const runtimeGitCommitSchema = z.object({
	hash: z.string(),
	shortHash: z.string(),
	authorName: z.string(),
	authorEmail: z.string(),
	date: z.string(),
	message: z.string(),
	parentHashes: z.array(z.string()),
	relation: z.enum(["selected", "upstream", "shared"]).optional(),
});
export type RuntimeGitCommit = z.infer<typeof runtimeGitCommitSchema>;

export const runtimeGitRefSchema = z.object({
	name: z.string(),
	type: z.enum(["branch", "remote", "detached"]),
	hash: z.string(),
	isHead: z.boolean(),
	upstreamName: z.string().optional(),
	ahead: z.number().optional(),
	behind: z.number().optional(),
});
export type RuntimeGitRef = z.infer<typeof runtimeGitRefSchema>;

export const runtimeGitLogRequestSchema = z.object({
	ref: z.string().nullable().optional(),
	refs: z.array(z.string()).optional(),
	maxCount: z.number().int().positive().optional(),
	skip: z.number().int().nonnegative().optional(),
	taskScope: runtimeTaskWorkspaceInfoRequestSchema.nullable().optional(),
});
export type RuntimeGitLogRequest = z.infer<typeof runtimeGitLogRequestSchema>;

export const runtimeGitLogResponseSchema = z.object({
	ok: z.boolean(),
	commits: z.array(runtimeGitCommitSchema),
	totalCount: z.number(),
	error: z.string().optional(),
});
export type RuntimeGitLogResponse = z.infer<typeof runtimeGitLogResponseSchema>;

export const runtimeGitCommitDiffFileSchema = z.object({
	path: z.string(),
	previousPath: z.string().optional(),
	status: z.enum(["modified", "added", "deleted", "renamed"]),
	additions: z.number(),
	deletions: z.number(),
	patch: z.string(),
});
export type RuntimeGitCommitDiffFile = z.infer<typeof runtimeGitCommitDiffFileSchema>;

export const runtimeGitCommitDiffRequestSchema = z.object({
	commitHash: z.string(),
	taskScope: runtimeTaskWorkspaceInfoRequestSchema.nullable().optional(),
});
export type RuntimeGitCommitDiffRequest = z.infer<typeof runtimeGitCommitDiffRequestSchema>;

export const runtimeGitCommitDiffResponseSchema = z.object({
	ok: z.boolean(),
	commitHash: z.string(),
	files: z.array(runtimeGitCommitDiffFileSchema),
	error: z.string().optional(),
});
export type RuntimeGitCommitDiffResponse = z.infer<typeof runtimeGitCommitDiffResponseSchema>;

export const runtimeGitRefsResponseSchema = z.object({
	ok: z.boolean(),
	refs: z.array(runtimeGitRefSchema),
	error: z.string().optional(),
});
export type RuntimeGitRefsResponse = z.infer<typeof runtimeGitRefsResponseSchema>;

export const runtimeHookEventSchema = z.enum(["to_review", "to_in_progress", "activity"]);
export type RuntimeHookEvent = z.infer<typeof runtimeHookEventSchema>;

export const runtimeHookIngestRequestSchema = z.object({
	taskId: z.string(),
	workspaceId: z.string(),
	event: runtimeHookEventSchema,
	metadata: runtimeTaskHookActivitySchema.partial().optional(),
});
export type RuntimeHookIngestRequest = z.infer<typeof runtimeHookIngestRequestSchema>;

export const runtimeHookIngestResponseSchema = z.object({
	ok: z.boolean(),
	error: z.string().optional(),
});
export type RuntimeHookIngestResponse = z.infer<typeof runtimeHookIngestResponseSchema>;
