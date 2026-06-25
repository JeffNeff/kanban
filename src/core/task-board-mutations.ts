import type {
	RuntimeAgentId,
	RuntimeBoardCard,
	RuntimeBoardColumnId,
	RuntimeBoardData,
	RuntimeBoardDependency,
	RuntimeBoardThread,
	RuntimeTaskAutoReviewMode,
	RuntimeTaskClineSettings,
	RuntimeTaskImage,
} from "./api-contract";
import { createUniqueTaskId } from "./task-id";
import { resolveTaskTitle } from "./task-title";

// Fixed identities for the two threads every normalized board is guaranteed to
// have. The review/merge lane is unique and protected; the default sprint lane is
// the home for any card that does not name a (known) thread.
export const REVIEW_MERGE_THREAD_ID = "review-merge";
export const DEFAULT_SPRINT_THREAD_ID = "sprint-default";

// Thread colors. These mirror the web-ui design tokens (status-* from
// globals.css) but are stored as plain hex strings so the runtime layer stays
// independent of the UI theme.
const REVIEW_MERGE_THREAD_COLOR = "#D4A72C"; // status-gold
const DEFAULT_SPRINT_THREAD_COLOR = "#4C9AFF"; // status-blue

// The sprint lanes a brand-new board ships with (see createEmptyBoard / the
// genesis path). The first entry carries the fixed DEFAULT_SPRINT_THREAD_ID and is
// the protected fallback home for cards that don't name a (known) thread —
// normalizeBoardThreads guarantees it always exists. The remaining named lanes are
// seeded once at genesis, so they can be renamed or deleted later without
// normalization re-adding them. `personaKey` binds each seeded lane to a curated
// persona as a first-class stored property (so the persona survives a rename).
const DEFAULT_SPRINT_THREAD_SPECS: ReadonlyArray<{ id: string; name: string; color: string; personaKey: string }> = [
	{ id: DEFAULT_SPRINT_THREAD_ID, name: "Devops", color: DEFAULT_SPRINT_THREAD_COLOR, personaKey: "devops" },
	{ id: "sprint-qa", name: "QA", color: "#3FB950", personaKey: "qa" }, // status-green
	{ id: "sprint-docs", name: "Documentation", color: "#A371F7", personaKey: "documentation" }, // status-purple
	{ id: "sprint-compliance", name: "Compliance Audit", color: "#D29922", personaKey: "compliance-audit" }, // status-orange
];

// The personaKey backfill map, derived from the seed specs so it stays in lockstep
// with them. normalizeBoardThreads uses it to lazily bind the four known seeded
// lane ids to their persona on legacy boards — and ONLY those ids, ONLY when the
// key is absent, so an explicit/renamed persona is never overwritten and custom
// lanes are never touched. This is a plain string map (no persona-registry import)
// so task-board-mutations stays browser-bundle-safe.
const SEEDED_PERSONA_KEY_BY_ID: Readonly<Record<string, string>> = Object.fromEntries(
	DEFAULT_SPRINT_THREAD_SPECS.map((spec) => [spec.id, spec.personaKey]),
);

export interface RuntimeCreateTaskInput {
	taskId?: string;
	title?: string;
	prompt: string;
	startInPlanMode?: boolean;
	autoReviewEnabled?: boolean;
	autoReviewMode?: RuntimeTaskAutoReviewMode;
	images?: RuntimeTaskImage[];
	agentId?: RuntimeAgentId;
	clineSettings?: RuntimeTaskClineSettings;
	threadId?: string;
	baseRef: string;
}

export interface RuntimeUpdateTaskInput {
	title?: string;
	prompt: string;
	startInPlanMode?: boolean;
	autoReviewEnabled?: boolean;
	autoReviewMode?: RuntimeTaskAutoReviewMode;
	images?: RuntimeTaskImage[];
	agentId?: RuntimeAgentId | null;
	clineSettings?: RuntimeTaskClineSettings | null;
	baseRef: string;
}

function normalizeTaskAutoReviewMode(value: RuntimeTaskAutoReviewMode | null | undefined): RuntimeTaskAutoReviewMode {
	if (value === "pr") {
		return value;
	}
	return "commit";
}

// Copy image metadata so board tasks do not retain caller-owned array or object references.
function cloneTaskImages(images?: RuntimeTaskImage[]): RuntimeTaskImage[] | undefined {
	return images && images.length > 0 ? images.map((image) => ({ ...image })) : undefined;
}

function cloneTaskClineSettings(settings?: RuntimeTaskClineSettings | null): RuntimeTaskClineSettings | undefined {
	if (settings === undefined || settings === null) {
		return undefined;
	}
	const providerId = settings.providerId?.trim();
	const modelId = settings.modelId?.trim();
	return {
		...(providerId ? { providerId } : {}),
		...(modelId ? { modelId } : {}),
		...(settings.reasoningEffort ? { reasoningEffort: settings.reasoningEffort } : {}),
	};
}

export interface RuntimeCreateTaskResult {
	board: RuntimeBoardData;
	task: RuntimeBoardCard;
}

export interface RuntimeMoveTaskResult {
	moved: boolean;
	board: RuntimeBoardData;
	task: RuntimeBoardCard | null;
	fromColumnId: RuntimeBoardColumnId | null;
}

export interface RuntimeUpdateTaskResult {
	board: RuntimeBoardData;
	task: RuntimeBoardCard | null;
	updated: boolean;
}

export interface RuntimeAddTaskDependencyResult {
	board: RuntimeBoardData;
	added: boolean;
	reason?: "missing_task" | "same_task" | "duplicate" | "trash_task" | "non_backlog";
	dependency?: RuntimeBoardDependency;
}

export interface RuntimeRemoveTaskDependencyResult {
	board: RuntimeBoardData;
	removed: boolean;
}

export interface RuntimeTrashTaskResult extends RuntimeMoveTaskResult {
	readyTaskIds: string[];
}

export interface RuntimeDeleteTasksResult {
	board: RuntimeBoardData;
	deleted: boolean;
	deletedTaskIds: string[];
}

function collectExistingTaskIds(board: RuntimeBoardData): Set<string> {
	const existingIds = new Set<string>();
	for (const column of board.columns) {
		for (const card of column.cards) {
			existingIds.add(card.id);
		}
	}
	return existingIds;
}

function collectTaskIds(board: RuntimeBoardData): Set<string> {
	const taskIds = new Set<string>();
	for (const column of board.columns) {
		for (const card of column.cards) {
			taskIds.add(card.id);
		}
	}
	return taskIds;
}

function createDependencyId(): string {
	return crypto.randomUUID().replaceAll("-", "").slice(0, 8);
}

function createDependencyPairKey(backlogTaskId: string, linkedTaskId: string): string {
	return `${backlogTaskId}::${linkedTaskId}`;
}

function hasDependencyPair(board: RuntimeBoardData, backlogTaskId: string, linkedTaskId: string): boolean {
	const pairKey = createDependencyPairKey(backlogTaskId, linkedTaskId);
	for (const dependency of board.dependencies) {
		const existing = resolveDependencyEndpoints(board, dependency.fromTaskId, dependency.toTaskId);
		if ("reason" in existing) {
			continue;
		}
		if (createDependencyPairKey(existing.backlogTaskId, existing.linkedTaskId) === pairKey) {
			return true;
		}
	}
	return false;
}

function findTaskLocation(
	board: RuntimeBoardData,
	taskId: string,
): {
	columnIndex: number;
	taskIndex: number;
	columnId: RuntimeBoardColumnId;
	task: RuntimeBoardCard;
} | null {
	for (const [columnIndex, column] of board.columns.entries()) {
		const taskIndex = column.cards.findIndex((card) => card.id === taskId);
		if (taskIndex === -1) {
			continue;
		}
		const task = column.cards[taskIndex];
		if (!task) {
			continue;
		}
		return {
			columnIndex,
			taskIndex,
			columnId: column.id,
			task,
		};
	}
	return null;
}

function resolveDependencyEndpoints(
	board: RuntimeBoardData,
	firstTaskId: string,
	secondTaskId: string,
):
	| {
			backlogTaskId: string;
			linkedTaskId: string;
	  }
	| { reason: RuntimeAddTaskDependencyResult["reason"] } {
	const firstColumnId = getTaskColumnId(board, firstTaskId);
	const secondColumnId = getTaskColumnId(board, secondTaskId);
	if (!firstColumnId || !secondColumnId) {
		return { reason: "missing_task" };
	}
	if (firstColumnId === "trash" || secondColumnId === "trash") {
		return { reason: "trash_task" };
	}
	const firstIsBacklog = firstColumnId === "backlog";
	const secondIsBacklog = secondColumnId === "backlog";
	if (firstIsBacklog && secondIsBacklog) {
		return {
			backlogTaskId: firstTaskId,
			linkedTaskId: secondTaskId,
		};
	}
	if (!firstIsBacklog && !secondIsBacklog) {
		return { reason: "non_backlog" };
	}
	return firstIsBacklog
		? { backlogTaskId: firstTaskId, linkedTaskId: secondTaskId }
		: { backlogTaskId: secondTaskId, linkedTaskId: firstTaskId };
}

function getLinkedBacklogTaskIdsReadyAfterTaskTrashed(
	board: RuntimeBoardData,
	taskId: string,
	fromColumnId: RuntimeBoardColumnId | null,
): string[] {
	if (!taskId || board.dependencies.length === 0 || fromColumnId !== "review") {
		return [];
	}
	const readyTaskIds = new Set<string>();
	for (const dependency of board.dependencies) {
		if (dependency.toTaskId !== taskId) {
			continue;
		}
		if (getTaskColumnId(board, dependency.fromTaskId) !== "backlog") {
			continue;
		}
		readyTaskIds.add(dependency.fromTaskId);
	}
	return [...readyTaskIds];
}

export function updateTaskDependencies(board: RuntimeBoardData): RuntimeBoardData {
	if (board.dependencies.length === 0) {
		return board;
	}
	const taskIds = collectTaskIds(board);
	const dependencies: RuntimeBoardDependency[] = [];
	const existingPairs = new Set<string>();
	for (const dependency of board.dependencies) {
		const firstTaskId = dependency.fromTaskId.trim();
		const secondTaskId = dependency.toTaskId.trim();
		if (!firstTaskId || !secondTaskId || firstTaskId === secondTaskId) {
			continue;
		}
		if (!taskIds.has(firstTaskId) || !taskIds.has(secondTaskId)) {
			continue;
		}
		const resolved = resolveDependencyEndpoints(board, firstTaskId, secondTaskId);
		if ("reason" in resolved) {
			continue;
		}
		const pairKey = createDependencyPairKey(resolved.backlogTaskId, resolved.linkedTaskId);
		if (existingPairs.has(pairKey)) {
			continue;
		}
		existingPairs.add(pairKey);
		dependencies.push({
			id: dependency.id,
			fromTaskId: resolved.backlogTaskId,
			toTaskId: resolved.linkedTaskId,
			createdAt: dependency.createdAt,
		});
	}
	if (
		dependencies.length === board.dependencies.length &&
		dependencies.every((dependency, index) => {
			const current = board.dependencies[index];
			return (
				current &&
				current.id === dependency.id &&
				current.fromTaskId === dependency.fromTaskId &&
				current.toTaskId === dependency.toTaskId &&
				current.createdAt === dependency.createdAt
			);
		})
	) {
		return board;
	}
	return {
		...board,
		dependencies,
	};
}

export function addTaskToColumn(
	board: RuntimeBoardData,
	columnId: RuntimeBoardColumnId,
	input: RuntimeCreateTaskInput,
	randomUuid: () => string,
	now: number = Date.now(),
): RuntimeCreateTaskResult {
	const prompt = input.prompt.trim();
	if (!prompt) {
		throw new Error("Task prompt is required.");
	}
	const baseRef = input.baseRef.trim();
	if (!baseRef) {
		throw new Error("Task baseRef is required.");
	}
	const existingIds = collectExistingTaskIds(board);
	const explicitTaskId = input.taskId?.trim();
	if (explicitTaskId && existingIds.has(explicitTaskId)) {
		throw new Error(`Task "${explicitTaskId}" already exists.`);
	}
	const task: RuntimeBoardCard = {
		id: explicitTaskId || createUniqueTaskId(existingIds, randomUuid),
		title: resolveTaskTitle(input.title, prompt),
		prompt,
		startInPlanMode: Boolean(input.startInPlanMode),
		autoReviewEnabled: Boolean(input.autoReviewEnabled),
		autoReviewMode: normalizeTaskAutoReviewMode(input.autoReviewMode),
		images: cloneTaskImages(input.images),
		...(input.agentId ? { agentId: input.agentId } : {}),
		...(input.clineSettings !== undefined ? { clineSettings: cloneTaskClineSettings(input.clineSettings) } : {}),
		baseRef,
		threadId: input.threadId?.trim() || DEFAULT_SPRINT_THREAD_ID,
		createdAt: now,
		updatedAt: now,
	};

	const targetColumnIndex = board.columns.findIndex((column) => column.id === columnId);
	if (targetColumnIndex === -1) {
		throw new Error(`Column ${columnId} not found.`);
	}

	const columns = board.columns.map((column, index) => {
		if (index !== targetColumnIndex) {
			return column;
		}
		return {
			...column,
			cards: [task, ...column.cards],
		};
	});

	return {
		board: {
			...board,
			columns,
		},
		task,
	};
}

export function getTaskColumnId(board: RuntimeBoardData, taskId: string): RuntimeBoardColumnId | null {
	const normalizedTaskId = taskId.trim();
	if (!normalizedTaskId) {
		return null;
	}
	const found = findTaskLocation(board, normalizedTaskId);
	return found ? found.columnId : null;
}

export function addTaskDependency(
	board: RuntimeBoardData,
	firstTaskId: string,
	secondTaskId: string,
): RuntimeAddTaskDependencyResult {
	const normalizedFirstTaskId = firstTaskId.trim();
	const normalizedSecondTaskId = secondTaskId.trim();
	if (!normalizedFirstTaskId || !normalizedSecondTaskId) {
		return { board, added: false, reason: "missing_task" };
	}
	if (normalizedFirstTaskId === normalizedSecondTaskId) {
		return { board, added: false, reason: "same_task" };
	}
	const resolved = resolveDependencyEndpoints(board, normalizedFirstTaskId, normalizedSecondTaskId);
	if ("reason" in resolved) {
		return { board, added: false, reason: resolved.reason };
	}
	if (hasDependencyPair(board, resolved.backlogTaskId, resolved.linkedTaskId)) {
		return { board, added: false, reason: "duplicate" };
	}
	const dependency: RuntimeBoardDependency = {
		id: createDependencyId(),
		fromTaskId: resolved.backlogTaskId,
		toTaskId: resolved.linkedTaskId,
		createdAt: Date.now(),
	};
	return {
		board: {
			...board,
			dependencies: [...board.dependencies, dependency],
		},
		added: true,
		dependency,
	};
}

export function canAddTaskDependency(board: RuntimeBoardData, firstTaskId: string, secondTaskId: string): boolean {
	const normalizedFirstTaskId = firstTaskId.trim();
	const normalizedSecondTaskId = secondTaskId.trim();
	if (!normalizedFirstTaskId || !normalizedSecondTaskId || normalizedFirstTaskId === normalizedSecondTaskId) {
		return false;
	}
	const resolved = resolveDependencyEndpoints(board, normalizedFirstTaskId, normalizedSecondTaskId);
	if ("reason" in resolved) {
		return false;
	}
	return !hasDependencyPair(board, resolved.backlogTaskId, resolved.linkedTaskId);
}

export function removeTaskDependency(board: RuntimeBoardData, dependencyId: string): RuntimeRemoveTaskDependencyResult {
	const dependencies = board.dependencies.filter((dependency) => dependency.id !== dependencyId);
	if (dependencies.length === board.dependencies.length) {
		return { board, removed: false };
	}
	return {
		board: {
			...board,
			dependencies,
		},
		removed: true,
	};
}

export function getReadyLinkedTaskIdsForTaskInTrash(board: RuntimeBoardData, taskId: string): string[] {
	return getLinkedBacklogTaskIdsReadyAfterTaskTrashed(board, taskId, getTaskColumnId(board, taskId));
}

export function trashTaskAndGetReadyLinkedTaskIds(
	board: RuntimeBoardData,
	taskId: string,
	now: number = Date.now(),
): RuntimeTrashTaskResult {
	const fromColumnId = getTaskColumnId(board, taskId);
	const readyTaskIds = getLinkedBacklogTaskIdsReadyAfterTaskTrashed(board, taskId, fromColumnId);
	const movedToTrash = moveTaskToColumn(board, taskId, "trash", now);
	return {
		...movedToTrash,
		readyTaskIds: movedToTrash.moved ? readyTaskIds : [],
	};
}

export function deleteTasksFromBoard(board: RuntimeBoardData, taskIds: Iterable<string>): RuntimeDeleteTasksResult {
	const normalizedTaskIds = new Set(
		Array.from(taskIds, (taskId) => taskId.trim()).filter((taskId) => taskId.length > 0),
	);
	if (normalizedTaskIds.size === 0) {
		return {
			board,
			deleted: false,
			deletedTaskIds: [],
		};
	}

	const deletedTaskIds: string[] = [];
	const columns = board.columns.map((column) => {
		const remainingCards = column.cards.filter((card) => {
			if (!normalizedTaskIds.has(card.id)) {
				return true;
			}
			deletedTaskIds.push(card.id);
			return false;
		});
		return remainingCards.length === column.cards.length ? column : { ...column, cards: remainingCards };
	});

	if (deletedTaskIds.length === 0) {
		return {
			board,
			deleted: false,
			deletedTaskIds: [],
		};
	}

	const deletedTaskIdSet = new Set(deletedTaskIds);
	const dependencies = board.dependencies.filter(
		(dependency) => !deletedTaskIdSet.has(dependency.fromTaskId) && !deletedTaskIdSet.has(dependency.toTaskId),
	);

	return {
		board: {
			...board,
			columns,
			dependencies,
		},
		deleted: true,
		deletedTaskIds,
	};
}

export function moveTaskToColumn(
	board: RuntimeBoardData,
	taskId: string,
	targetColumnId: RuntimeBoardColumnId,
	now: number = Date.now(),
): RuntimeMoveTaskResult {
	const normalizedTaskId = taskId.trim();
	if (!normalizedTaskId) {
		return {
			moved: false,
			board,
			task: null,
			fromColumnId: null,
		};
	}

	const found = findTaskLocation(board, normalizedTaskId);
	if (!found) {
		return {
			moved: false,
			board,
			task: null,
			fromColumnId: null,
		};
	}
	if (found.columnId === targetColumnId) {
		return {
			moved: false,
			board,
			task: found.task,
			fromColumnId: found.columnId,
		};
	}
	const targetColumnIndex = board.columns.findIndex((column) => column.id === targetColumnId);
	if (targetColumnIndex === -1) {
		return {
			moved: false,
			board,
			task: found.task,
			fromColumnId: found.columnId,
		};
	}

	const sourceColumn = board.columns[found.columnIndex];
	const targetColumn = board.columns[targetColumnIndex];
	if (!sourceColumn || !targetColumn) {
		return {
			moved: false,
			board,
			task: found.task,
			fromColumnId: found.columnId,
		};
	}

	const sourceCards = [...sourceColumn.cards];
	const [task] = sourceCards.splice(found.taskIndex, 1);
	if (!task) {
		return {
			moved: false,
			board,
			task: found.task,
			fromColumnId: found.columnId,
		};
	}
	const movedTask: RuntimeBoardCard = {
		...task,
		updatedAt: now,
	};
	const targetCards =
		targetColumnId === "trash" ? [movedTask, ...targetColumn.cards] : [...targetColumn.cards, movedTask];

	const columns = board.columns.map((column, index) => {
		if (index === found.columnIndex) {
			return {
				...column,
				cards: sourceCards,
			};
		}
		if (index === targetColumnIndex) {
			return {
				...column,
				cards: targetCards,
			};
		}
		return column;
	});

	return {
		moved: true,
		board: updateTaskDependencies({
			...board,
			columns,
		}),
		task: movedTask,
		fromColumnId: found.columnId,
	};
}

export function updateTask(
	board: RuntimeBoardData,
	taskId: string,
	input: RuntimeUpdateTaskInput,
	now: number = Date.now(),
): RuntimeUpdateTaskResult {
	const normalizedTaskId = taskId.trim();
	if (!normalizedTaskId) {
		return {
			board,
			task: null,
			updated: false,
		};
	}

	const prompt = input.prompt.trim();
	if (!prompt) {
		return {
			board,
			task: null,
			updated: false,
		};
	}

	const baseRef = input.baseRef.trim();
	if (!baseRef) {
		return {
			board,
			task: null,
			updated: false,
		};
	}

	let updatedTask: RuntimeBoardCard | null = null;
	const columns = board.columns.map((column) => {
		let columnUpdated = false;
		const cards = column.cards.map((card) => {
			if (card.id !== normalizedTaskId) {
				return card;
			}
			columnUpdated = true;
			updatedTask = {
				...card,
				title: resolveTaskTitle(input.title, prompt),
				prompt,
				startInPlanMode: Boolean(input.startInPlanMode),
				autoReviewEnabled: Boolean(input.autoReviewEnabled),
				autoReviewMode: normalizeTaskAutoReviewMode(input.autoReviewMode),
				images: input.images === undefined ? card.images : cloneTaskImages(input.images),
				agentId: input.agentId === undefined ? card.agentId : (input.agentId ?? undefined),
				clineSettings:
					input.clineSettings === undefined
						? cloneTaskClineSettings(card.clineSettings)
						: input.clineSettings === null
							? undefined
							: cloneTaskClineSettings(input.clineSettings),
				baseRef,
				updatedAt: now,
			};
			return updatedTask;
		});
		return columnUpdated ? { ...column, cards } : column;
	});

	if (!updatedTask) {
		return {
			board,
			task: null,
			updated: false,
		};
	}

	return {
		board: {
			...board,
			columns,
		},
		task: updatedTask,
		updated: true,
	};
}

function createThreadId(): string {
	return crypto.randomUUID().replaceAll("-", "").slice(0, 8);
}

function createUniqueThreadId(existingIds: Set<string>, randomId: () => string): string {
	for (let attempt = 0; attempt < 256; attempt += 1) {
		const candidate = randomId().trim();
		if (candidate && !existingIds.has(candidate)) {
			return candidate;
		}
	}
	throw new Error("Could not generate a unique board thread ID.");
}

function buildReviewMergeThread(): RuntimeBoardThread {
	return {
		id: REVIEW_MERGE_THREAD_ID,
		name: "Review / Merge",
		role: "review_merge",
		color: REVIEW_MERGE_THREAD_COLOR,
		order: 0,
	};
}

function buildDefaultSprintThread(): RuntimeBoardThread {
	return {
		id: DEFAULT_SPRINT_THREAD_ID,
		name: "Sprint 1",
		role: "sprint",
		color: DEFAULT_SPRINT_THREAD_COLOR,
		order: 1,
	};
}

// The full default sprint-lane set for a brand-new board. Unlike
// buildDefaultSprintThread (the single fallback lane normalizeBoardThreads
// guarantees on every load), the extra named lanes here are seeded once at genesis
// and stay freely renamable/deletable thereafter.
export function buildDefaultSprintThreads(): RuntimeBoardThread[] {
	return DEFAULT_SPRINT_THREAD_SPECS.map((spec, index) => ({
		id: spec.id,
		name: spec.name,
		role: "sprint",
		color: spec.color,
		order: index + 1,
		personaKey: spec.personaKey,
	}));
}

// Idempotent personaKey backfill for a single thread: bind one of the four known
// seeded lane ids to its persona when (and only when) it has no key yet. Returns
// the same reference when nothing changes so normalizeBoardThreads stabilizes on a
// second pass. Never overwrites an explicit/renamed key and never touches custom
// lanes (ids outside SEEDED_PERSONA_KEY_BY_ID).
function backfillThreadPersonaKey(thread: RuntimeBoardThread): RuntimeBoardThread {
	if (thread.personaKey !== undefined) {
		return thread;
	}
	const seededKey = SEEDED_PERSONA_KEY_BY_ID[thread.id];
	if (!seededKey) {
		return thread;
	}
	return { ...thread, personaKey: seededKey };
}

function countCardsInThread(board: RuntimeBoardData, threadId: string): number {
	let count = 0;
	for (const column of board.columns) {
		for (const card of column.cards) {
			if (card.threadId === threadId) {
				count += 1;
			}
		}
	}
	return count;
}

// Guarantee the board-thread invariants and backfill cards onto a valid lane.
// Idempotent and safe to run on every load — this is the lazy migration that
// upgrades legacy boards (no `threads` key) in place:
//   - exactly one review/merge lane (fixed id, protected, order 0),
//   - at least the default sprint lane (fixed id, order 1),
//   - every card pinned to a known thread, defaulting to the sprint lane.
export function normalizeBoardThreads(board: RuntimeBoardData): RuntimeBoardData {
	const existingThreads = board.threads;

	// Exactly one review/merge lane, using the canonical fixed identity. Preserve
	// the existing one (it may carry user edits) when it already matches the
	// canonical id; otherwise synthesize it. Any other review_merge-role thread is
	// dropped so the "exactly one" invariant always holds.
	const existingReviewMerge = existingThreads.find(
		(thread) => thread.id === REVIEW_MERGE_THREAD_ID && thread.role === "review_merge",
	);
	const reviewMergeThread = existingReviewMerge ?? buildReviewMergeThread();

	// At least one sprint lane, and always the default sprint lane specifically so
	// the card backfill below has a valid home. Existing sprint lanes keep their
	// identity and order. The personaKey backfill binds the four known seeded lanes
	// to their persona without disturbing custom/renamed lanes; mapping reuses the
	// same thread reference when nothing changes so a second pass is a no-op.
	const existingSprintThreads = existingThreads.filter((thread) => thread.role === "sprint");
	const hasDefaultSprint = existingSprintThreads.some((thread) => thread.id === DEFAULT_SPRINT_THREAD_ID);
	const sprintThreads = (
		hasDefaultSprint ? existingSprintThreads : [buildDefaultSprintThread(), ...existingSprintThreads]
	).map(backfillThreadPersonaKey);

	const threads = [reviewMergeThread, ...sprintThreads];
	const knownThreadIds = new Set(threads.map((thread) => thread.id));

	// Backfill: every card whose threadId is missing or points at a thread that no
	// longer exists lands in the default sprint lane.
	let cardsChanged = false;
	const columns = board.columns.map((column) => {
		let columnChanged = false;
		const cards = column.cards.map((card) => {
			if (card.threadId && knownThreadIds.has(card.threadId)) {
				return card;
			}
			columnChanged = true;
			return { ...card, threadId: DEFAULT_SPRINT_THREAD_ID };
		});
		if (!columnChanged) {
			return column;
		}
		cardsChanged = true;
		return { ...column, cards };
	});

	const threadsChanged =
		threads.length !== existingThreads.length || threads.some((thread, index) => thread !== existingThreads[index]);

	if (!threadsChanged && !cardsChanged) {
		return board;
	}
	return {
		...board,
		columns,
		threads,
	};
}

export interface RuntimeAddBoardThreadInput {
	name: string;
	color: string;
	agentId?: RuntimeAgentId;
	threadId?: string;
	// Curated persona binding for the new lane. The caller (createBoardThread)
	// resolves the persona and defaults name/color from it before calling here; this
	// module only stores the key (no persona-registry import keeps it browser-safe).
	personaKey?: string;
}

export interface RuntimeAddBoardThreadResult {
	board: RuntimeBoardData;
	thread: RuntimeBoardThread;
}

// Add a new sprint lane. The review/merge lane is fixed and never created here.
export function addBoardThread(
	board: RuntimeBoardData,
	input: RuntimeAddBoardThreadInput,
	randomId: () => string = createThreadId,
): RuntimeAddBoardThreadResult {
	const name = input.name.trim();
	if (!name) {
		throw new Error("Board thread name is required.");
	}
	const color = input.color.trim();
	if (!color) {
		throw new Error("Board thread color is required.");
	}
	const existingIds = new Set(board.threads.map((thread) => thread.id));
	const explicitId = input.threadId?.trim();
	if (explicitId && existingIds.has(explicitId)) {
		throw new Error(`Board thread "${explicitId}" already exists.`);
	}
	const id = explicitId || createUniqueThreadId(existingIds, randomId);
	const maxOrder = board.threads.reduce((max, thread) => Math.max(max, thread.order), 0);
	const personaKey = input.personaKey?.trim();
	const thread: RuntimeBoardThread = {
		id,
		name,
		role: "sprint",
		color,
		order: maxOrder + 1,
		...(input.agentId ? { agentId: input.agentId } : {}),
		...(personaKey ? { personaKey } : {}),
	};
	return {
		board: {
			...board,
			threads: [...board.threads, thread],
		},
		thread,
	};
}

export function renameBoardThread(board: RuntimeBoardData, threadId: string, name: string): RuntimeBoardData {
	const id = threadId.trim();
	const trimmedName = name.trim();
	if (!trimmedName) {
		throw new Error("Board thread name is required.");
	}
	const index = board.threads.findIndex((thread) => thread.id === id);
	if (index === -1) {
		throw new Error(`Board thread "${threadId}" not found.`);
	}
	const existing = board.threads[index];
	if (!existing || existing.name === trimmedName) {
		return board;
	}
	const threads = board.threads.map((thread, threadIndex) =>
		threadIndex === index ? { ...thread, name: trimmedName } : thread,
	);
	return {
		...board,
		threads,
	};
}

// Reorder the sprint lanes. `orderedThreadIds` must be exactly the set of sprint
// lanes (no missing, extra, or duplicate ids) and never the protected
// review/merge lane, which stays pinned to order 0. Sprint lanes are renumbered
// 1..N in the requested sequence.
export function reorderBoardThreads(board: RuntimeBoardData, orderedThreadIds: string[]): RuntimeBoardData {
	const normalizedIds = orderedThreadIds.map((id) => id.trim()).filter((id) => id.length > 0);
	const sprintThreadIds = new Set(
		board.threads.filter((thread) => thread.role === "sprint").map((thread) => thread.id),
	);

	const seen = new Set<string>();
	for (const id of normalizedIds) {
		if (!sprintThreadIds.has(id)) {
			throw new Error(`Board thread "${id}" is not a reorderable sprint lane.`);
		}
		if (seen.has(id)) {
			throw new Error(`Board thread "${id}" appears more than once in the requested order.`);
		}
		seen.add(id);
	}
	if (seen.size !== sprintThreadIds.size) {
		throw new Error("Reordering must include every sprint lane exactly once.");
	}

	const orderByThreadId = new Map<string, number>();
	normalizedIds.forEach((id, index) => {
		orderByThreadId.set(id, index + 1);
	});

	let changed = false;
	const threads = board.threads.map((thread) => {
		// The review/merge lane is fixed at order 0; sprint lanes follow.
		const nextOrder = thread.role === "review_merge" ? 0 : orderByThreadId.get(thread.id);
		if (nextOrder === undefined || nextOrder === thread.order) {
			return thread;
		}
		changed = true;
		return { ...thread, order: nextOrder };
	});
	if (!changed) {
		return board;
	}
	return {
		...board,
		threads,
	};
}

// Remove a sprint lane. Rejects removing the protected review/merge lane or any
// lane that still holds cards (the caller must move/clear them first).
export function removeBoardThread(board: RuntimeBoardData, threadId: string): RuntimeBoardData {
	const id = threadId.trim();
	const thread = board.threads.find((candidate) => candidate.id === id);
	if (!thread) {
		throw new Error(`Board thread "${threadId}" not found.`);
	}
	if (thread.role === "review_merge") {
		throw new Error("The Review / Merge thread cannot be removed.");
	}
	const cardCount = countCardsInThread(board, id);
	if (cardCount > 0) {
		throw new Error(`Board thread "${threadId}" still has ${cardCount} card(s) and cannot be removed.`);
	}
	return {
		...board,
		threads: board.threads.filter((candidate) => candidate.id !== id),
	};
}

// Move every card currently in `fromThreadId` to `toThreadId` in a single pass.
// Used to empty a lane before deleting it so a non-empty lane can be removed
// without losing cards. `toThreadId` must be an existing sprint lane and must
// differ from `fromThreadId`. Cards keep their column (a trashed card stays
// trashed); only their lane binding changes.
export function reassignBoardThreadCards(
	board: RuntimeBoardData,
	fromThreadId: string,
	toThreadId: string,
): RuntimeBoardData {
	const from = fromThreadId.trim();
	const to = toThreadId.trim();
	if (from === to) {
		throw new Error("Cards cannot be reassigned to the same thread.");
	}
	const target = board.threads.find((thread) => thread.id === to);
	if (!target) {
		throw new Error(`Board thread "${toThreadId}" not found.`);
	}
	if (target.role !== "sprint") {
		throw new Error(`Board thread "${toThreadId}" is not a sprint lane.`);
	}
	let changed = false;
	const columns = board.columns.map((column) => {
		let columnChanged = false;
		const cards = column.cards.map((card) => {
			if (card.threadId !== from) {
				return card;
			}
			columnChanged = true;
			return { ...card, threadId: to };
		});
		if (!columnChanged) {
			return column;
		}
		changed = true;
		return { ...column, cards };
	});
	if (!changed) {
		return board;
	}
	return {
		...board,
		columns,
	};
}

export function setCardThreadId(board: RuntimeBoardData, taskId: string, threadId: string): RuntimeBoardData {
	const normalizedTaskId = taskId.trim();
	const normalizedThreadId = threadId.trim();
	if (!normalizedTaskId) {
		throw new Error("Task id is required.");
	}
	if (!board.threads.some((thread) => thread.id === normalizedThreadId)) {
		throw new Error(`Board thread "${threadId}" not found.`);
	}
	const found = findTaskLocation(board, normalizedTaskId);
	if (!found) {
		throw new Error(`Task "${taskId}" not found.`);
	}
	if (found.task.threadId === normalizedThreadId) {
		return board;
	}
	const columns = board.columns.map((column, columnIndex) => {
		if (columnIndex !== found.columnIndex) {
			return column;
		}
		const cards = column.cards.map((card) =>
			card.id === normalizedTaskId ? { ...card, threadId: normalizedThreadId } : card,
		);
		return {
			...column,
			cards,
		};
	});
	return {
		...board,
		columns,
	};
}
