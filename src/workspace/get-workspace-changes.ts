import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import type {
	RuntimeWorkspaceChangesResponse,
	RuntimeWorkspaceFileChange,
	RuntimeWorkspaceFileStatus,
	RuntimeWorkspaceFileTextOmitReason,
} from "../core/api-contract";
import { countFileLinesCapped, createLineCountBudget, type LineCountBudget } from "./file-line-counts";
import { getGitStdout } from "./git-utils";

const WORKSPACE_CHANGES_CACHE_MAX_ENTRIES = 128;
const REPO_ROOT_CACHE_MAX_ENTRIES = 256;
// Safety limits for diff payloads: a very dirty worktree must degrade into a
// truncated response instead of materializing unbounded diff text and
// destabilizing the server.
const MAX_WORKSPACE_CHANGE_FILES = 250;
const MAX_WORKSPACE_CHANGE_TEXT_BYTES = 5_000_000;

export interface WorkspaceChangesTextOptions {
	knownStateKey?: string;
	lazyText?: boolean;
	textPath?: string | null;
}

type ChangeTextLoader = (file: {
	path: string;
	previousPath?: string;
	status: RuntimeWorkspaceFileStatus;
}) => Promise<{ oldText: string | null; newText: string | null }>;

interface WorkspaceChangesCacheEntry {
	stateKey: string;
	response: RuntimeWorkspaceChangesResponse;
	fullText: boolean;
	loadText: ChangeTextLoader;
	lastAccessedAt: number;
}

const workspaceChangesCacheByKey = new Map<string, WorkspaceChangesCacheEntry>();

interface NameStatusEntry {
	path: string;
	status: RuntimeWorkspaceFileStatus;
	previousPath?: string;
}

interface ChangesBetweenRefsInput {
	cwd: string;
	fromRef: string;
	toRef: string;
	options?: WorkspaceChangesTextOptions;
}

interface ChangesFromRefInput {
	cwd: string;
	fromRef: string;
	options?: WorkspaceChangesTextOptions;
}

interface NumstatEntry {
	additions: number;
	deletions: number;
	binary: boolean;
}

interface FileFingerprint {
	path: string;
	size: number | null;
	mtimeMs: number | null;
	ctimeMs: number | null;
}

function mapNameStatus(code: string): RuntimeWorkspaceFileStatus {
	const kind = code.charAt(0);
	if (kind === "M") return "modified";
	if (kind === "A") return "added";
	if (kind === "D") return "deleted";
	if (kind === "R") return "renamed";
	if (kind === "C") return "copied";
	return "unknown";
}

function parseTrackedChanges(output: string): NameStatusEntry[] {
	const entries: NameStatusEntry[] = [];
	const lines = output
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);

	for (const line of lines) {
		const parts = line.split("\t");
		const statusCode = parts[0];
		const status = mapNameStatus(statusCode);

		if ((status === "renamed" || status === "copied") && parts.length >= 3) {
			const previousPath = parts[1];
			const path = parts[2];
			if (path) {
				entries.push({
					path,
					previousPath: previousPath || undefined,
					status,
				});
			}
			continue;
		}

		const path = parts[1];
		if (path) {
			entries.push({
				path,
				status,
			});
		}
	}

	return entries;
}

// Parses `git diff --numstat -z` output. With -z, plain records are
// `added TAB deleted TAB path NUL`; rename/copy records have an empty path
// slot and are followed by NUL-separated source and destination tokens.
function parseNumstatEntries(output: string): Map<string, NumstatEntry> {
	const statsByPath = new Map<string, NumstatEntry>();
	const tokens = output.split("\0");
	for (let index = 0; index < tokens.length; index += 1) {
		const token = tokens[index];
		if (!token) {
			continue;
		}
		const parts = token.split("\t");
		if (parts.length < 3) {
			continue;
		}
		const addedRaw = parts[0] ?? "";
		const deletedRaw = parts[1] ?? "";
		const binary = addedRaw === "-" && deletedRaw === "-";
		const added = Number.parseInt(addedRaw, 10);
		const deleted = Number.parseInt(deletedRaw, 10);
		let path = parts.slice(2).join("\t");
		if (!path) {
			// Rename/copy: skip the source token, key by the destination path.
			index += 2;
			path = tokens[index] ?? "";
		}
		if (!path) {
			continue;
		}
		statsByPath.set(path, {
			additions: Number.isFinite(added) ? added : 0,
			deletions: Number.isFinite(deleted) ? deleted : 0,
			binary,
		});
	}
	return statsByPath;
}

async function loadNumstatEntries(repoRoot: string, args: string[]): Promise<Map<string, NumstatEntry>> {
	try {
		return parseNumstatEntries(await getGitStdout(args, repoRoot));
	} catch {
		return new Map<string, NumstatEntry>();
	}
}

async function buildFileFingerprints(repoRoot: string, paths: string[]): Promise<FileFingerprint[]> {
	if (paths.length === 0) {
		return [];
	}
	const uniqueSortedPaths = Array.from(new Set(paths)).sort((left, right) => left.localeCompare(right));
	const entries = await Promise.all(
		uniqueSortedPaths.map(async (path) => {
			const absolutePath = join(repoRoot, path);
			try {
				const fileStat = await stat(absolutePath);
				return {
					path,
					size: fileStat.size,
					mtimeMs: fileStat.mtimeMs,
					ctimeMs: fileStat.ctimeMs,
				} satisfies FileFingerprint;
			} catch {
				return {
					path,
					size: null,
					mtimeMs: null,
					ctimeMs: null,
				} satisfies FileFingerprint;
			}
		}),
	);
	return entries;
}

function buildFingerprintsToken(fingerprints: FileFingerprint[]): string {
	return fingerprints
		.map((entry) => `${entry.path}\t${entry.size ?? "null"}\t${entry.mtimeMs ?? "null"}\t${entry.ctimeMs ?? "null"}`)
		.join("\n");
}

// State keys are shipped to clients and echoed back on every poll, so they are
// hashed instead of carrying the raw status output (which can be tens of
// kilobytes on a dirty worktree).
function hashStateKey(material: string): string {
	return createHash("sha256").update(material).digest("hex");
}

function pruneWorkspaceChangesCache(): void {
	if (workspaceChangesCacheByKey.size <= WORKSPACE_CHANGES_CACHE_MAX_ENTRIES) {
		return;
	}
	const entries = Array.from(workspaceChangesCacheByKey.entries()).sort(
		(left, right) => left[1].lastAccessedAt - right[1].lastAccessedAt,
	);
	const removeCount = entries.length - WORKSPACE_CHANGES_CACHE_MAX_ENTRIES;
	for (let index = 0; index < removeCount; index += 1) {
		const candidate = entries[index];
		if (!candidate) {
			break;
		}
		workspaceChangesCacheByKey.delete(candidate[0]);
	}
}

const repoRootByCwd = new Map<string, string>();

async function resolveRepoRootCached(cwd: string): Promise<string> {
	const cached = repoRootByCwd.get(cwd);
	if (cached) {
		return cached;
	}
	const repoRoot = (await getGitStdout(["rev-parse", "--show-toplevel"], cwd)).trim();
	if (!repoRoot) {
		throw new Error("Could not resolve git repository root.");
	}
	if (repoRootByCwd.size >= REPO_ROOT_CACHE_MAX_ENTRIES) {
		repoRootByCwd.clear();
	}
	repoRootByCwd.set(cwd, repoRoot);
	return repoRoot;
}

function invalidateRepoRootCache(cwd: string): void {
	repoRootByCwd.delete(cwd);
}

async function readHeadFile(repoRoot: string, path: string): Promise<string | null> {
	try {
		return await getGitStdout(["show", `HEAD:${path}`], repoRoot);
	} catch {
		return null;
	}
}

async function readFileAtRef(repoRoot: string, ref: string, path: string): Promise<string | null> {
	try {
		return await getGitStdout(["show", `${ref}:${path}`], repoRoot);
	} catch {
		return null;
	}
}

async function readWorkingTreeFile(repoRoot: string, path: string): Promise<string | null> {
	try {
		return await readFile(join(repoRoot, path), "utf8");
	} catch {
		return null;
	}
}

function createWorkingCopyTextLoader(repoRoot: string): ChangeTextLoader {
	return async (file) => {
		const basePath = file.previousPath ?? file.path;
		const oldText =
			file.status === "added" || file.status === "untracked" ? null : await readHeadFile(repoRoot, basePath);
		const newText = file.status === "deleted" ? null : await readWorkingTreeFile(repoRoot, file.path);
		return { oldText, newText };
	};
}

function createFromRefTextLoader(repoRoot: string, fromRef: string): ChangeTextLoader {
	return async (file) => {
		const basePath = file.previousPath ?? file.path;
		const oldText =
			file.status === "added" || file.status === "untracked"
				? null
				: await readFileAtRef(repoRoot, fromRef, basePath);
		const newText = file.status === "deleted" ? null : await readWorkingTreeFile(repoRoot, file.path);
		return { oldText, newText };
	};
}

function createBetweenRefsTextLoader(repoRoot: string, fromRef: string, toRef: string): ChangeTextLoader {
	return async (file) => {
		const basePath = file.previousPath ?? file.path;
		const oldText = file.status === "added" ? null : await readFileAtRef(repoRoot, fromRef, basePath);
		const newText = file.status === "deleted" ? null : await readFileAtRef(repoRoot, toRef, file.path);
		return { oldText, newText };
	};
}

function estimateTextBytes(value: string | null): number {
	if (!value) {
		return 0;
	}
	return Buffer.byteLength(value, "utf8");
}

function buildTooManyChangesWarning(): string {
	return `Too many changes to render safely. This view is limited to ${MAX_WORKSPACE_CHANGE_FILES} files or ${Math.floor(
		MAX_WORKSPACE_CHANGE_TEXT_BYTES / 1_000_000,
	)} MB of diff text.`;
}

function createWorkspaceChangesResponse(input: {
	repoRoot: string;
	files: RuntimeWorkspaceFileChange[];
	stateKey?: string;
	totalFileCount?: number;
	truncated?: boolean;
	warning?: string | null;
}): RuntimeWorkspaceChangesResponse {
	return {
		repoRoot: input.repoRoot,
		generatedAt: Date.now(),
		files: input.files,
		stateKey: input.stateKey,
		totalFileCount: input.totalFileCount ?? input.files.length,
		truncated: input.truncated ?? false,
		warning: input.warning ?? null,
	};
}

function createUnchangedWorkspaceChangesResponse(repoRoot: string, stateKey: string): RuntimeWorkspaceChangesResponse {
	return {
		repoRoot,
		generatedAt: Date.now(),
		files: [],
		stateKey,
		unchanged: true,
	};
}

function createTruncatedWorkspaceChangesResponse(input: {
	repoRoot: string;
	stateKey: string;
	totalFileCount: number;
}): RuntimeWorkspaceChangesResponse {
	return createWorkspaceChangesResponse({
		repoRoot: input.repoRoot,
		files: [],
		stateKey: input.stateKey,
		totalFileCount: input.totalFileCount,
		truncated: true,
		warning: buildTooManyChangesWarning(),
	});
}

// File-count overflow short-circuits before fingerprinting/numstat: a worktree
// with thousands of changed files (forgotten node_modules and the like) must
// not pay per-file work just to learn it cannot be rendered.
function resolveTruncatedWorkspaceChanges(input: {
	repoRoot: string;
	stateKeyMaterial: string;
	totalFileCount: number;
	options?: WorkspaceChangesTextOptions;
}): RuntimeWorkspaceChangesResponse {
	const stateKey = hashStateKey(input.stateKeyMaterial);
	if (input.options?.knownStateKey === stateKey) {
		return createUnchangedWorkspaceChangesResponse(input.repoRoot, stateKey);
	}
	return createTruncatedWorkspaceChangesResponse({
		repoRoot: input.repoRoot,
		stateKey,
		totalFileCount: input.totalFileCount,
	});
}

async function buildFileChangeMetadata(input: {
	repoRoot: string;
	entry: NameStatusEntry;
	numstatByPath: Map<string, NumstatEntry>;
	sizeByPath: Map<string, number | null>;
	mtimeByPath: Map<string, number | null>;
	lineCountBudget: LineCountBudget;
}): Promise<RuntimeWorkspaceFileChange> {
	const { entry } = input;
	const numstat = input.numstatByPath.get(entry.path) ?? null;
	let additions = numstat?.additions ?? 0;
	let deletions = numstat?.deletions ?? 0;
	if (entry.status === "untracked") {
		additions = await countFileLinesCapped(
			input.repoRoot,
			{
				path: entry.path,
				size: input.sizeByPath.get(entry.path) ?? null,
				mtimeMs: input.mtimeByPath.get(entry.path) ?? null,
			},
			input.lineCountBudget,
		);
		deletions = 0;
	}
	const size = input.sizeByPath.get(entry.path);
	// Oversized and binary files are excluded from text loading up front, using
	// the sizes already collected for fingerprints and the numstat binary
	// markers — their content is never read.
	const omitReason: RuntimeWorkspaceFileTextOmitReason = numstat?.binary
		? "binary"
		: typeof size === "number" && size > MAX_WORKSPACE_CHANGE_TEXT_BYTES
			? "too-large"
			: "not-loaded";
	return {
		path: entry.path,
		previousPath: entry.previousPath,
		status: entry.status,
		additions,
		deletions,
		oldText: null,
		newText: null,
		textOmitted: true,
		omitReason,
	};
}

async function loadFileText(
	loadText: ChangeTextLoader,
	file: RuntimeWorkspaceFileChange,
): Promise<RuntimeWorkspaceFileChange> {
	const { oldText, newText } = await loadText(file);
	if (estimateTextBytes(oldText) + estimateTextBytes(newText) > MAX_WORKSPACE_CHANGE_TEXT_BYTES) {
		return { ...file, oldText: null, newText: null, textOmitted: true, omitReason: "too-large" };
	}
	return {
		path: file.path,
		previousPath: file.previousPath,
		status: file.status,
		additions: file.additions,
		deletions: file.deletions,
		oldText,
		newText,
	};
}

function isTextLoadable(file: RuntimeWorkspaceFileChange): boolean {
	return file.textOmitted === true && file.omitReason === "not-loaded";
}

async function withFileTextLoaded(
	files: RuntimeWorkspaceFileChange[],
	textPath: string,
	loadText: ChangeTextLoader,
): Promise<RuntimeWorkspaceFileChange[]> {
	const target = files.find((file) => file.path === textPath);
	if (!target || !isTextLoadable(target)) {
		return files;
	}
	const loaded = await loadFileText(loadText, target);
	return files.map((file) => (file.path === textPath ? loaded : file));
}

// Loads text for every loadable file under a total byte budget. Returns null
// when the budget is exceeded, in which case the caller answers with a
// truncated response instead of an unbounded payload.
async function loadAllFileTexts(
	files: RuntimeWorkspaceFileChange[],
	loadText: ChangeTextLoader,
): Promise<RuntimeWorkspaceFileChange[] | null> {
	const next: RuntimeWorkspaceFileChange[] = [];
	let totalTextBytes = 0;
	for (const file of files) {
		if (!isTextLoadable(file)) {
			next.push(file);
			continue;
		}
		const loaded = await loadFileText(loadText, file);
		totalTextBytes += estimateTextBytes(loaded.oldText) + estimateTextBytes(loaded.newText);
		if (totalTextBytes > MAX_WORKSPACE_CHANGE_TEXT_BYTES) {
			return null;
		}
		next.push(loaded);
	}
	return next;
}

async function ensureCachedFileText(entry: WorkspaceChangesCacheEntry, textPath: string): Promise<void> {
	const nextFiles = await withFileTextLoaded(entry.response.files, textPath, entry.loadText);
	if (nextFiles === entry.response.files) {
		return;
	}
	// Text accumulates in the cached response while the state key is stable, so
	// files the user already viewed stay loaded on later polls.
	entry.response = { ...entry.response, files: nextFiles };
}

interface ResolveWorkspaceChangesInput {
	repoRoot: string;
	cacheKey: string;
	stateKeyMaterial: string;
	totalFileCount: number;
	entries: NameStatusEntry[];
	fingerprints: FileFingerprint[];
	loadNumstat: () => Promise<Map<string, NumstatEntry>>;
	loadText: ChangeTextLoader;
	options?: WorkspaceChangesTextOptions;
}

async function resolveWorkspaceChanges(input: ResolveWorkspaceChangesInput): Promise<RuntimeWorkspaceChangesResponse> {
	const stateKey = hashStateKey(input.stateKeyMaterial);
	if (input.options?.knownStateKey === stateKey) {
		return createUnchangedWorkspaceChangesResponse(input.repoRoot, stateKey);
	}
	const lazyText = input.options?.lazyText === true;
	const textPath = input.options?.textPath ?? null;

	const cached = workspaceChangesCacheByKey.get(input.cacheKey);
	if (cached && cached.stateKey === stateKey) {
		cached.lastAccessedAt = Date.now();
		if (!lazyText && !cached.fullText) {
			const upgradedFiles = await loadAllFileTexts(cached.response.files, cached.loadText);
			if (upgradedFiles === null) {
				// Over the text budget: answer truncated but keep the lazy entry so
				// polling consumers retain the metadata view.
				return createTruncatedWorkspaceChangesResponse({
					repoRoot: input.repoRoot,
					stateKey,
					totalFileCount: cached.response.totalFileCount ?? cached.response.files.length,
				});
			}
			cached.response = { ...cached.response, files: upgradedFiles };
			cached.fullText = true;
			return cached.response;
		}
		if (lazyText && textPath) {
			await ensureCachedFileText(cached, textPath);
		}
		return cached.response;
	}

	const numstatByPath = input.entries.length > 0 ? await input.loadNumstat() : new Map<string, NumstatEntry>();
	const sizeByPath = new Map(input.fingerprints.map((entry) => [entry.path, entry.size]));
	const mtimeByPath = new Map(input.fingerprints.map((entry) => [entry.path, entry.mtimeMs]));
	const lineCountBudget = createLineCountBudget();
	const files: RuntimeWorkspaceFileChange[] = [];
	for (const entry of input.entries) {
		files.push(
			await buildFileChangeMetadata({
				repoRoot: input.repoRoot,
				entry,
				numstatByPath,
				sizeByPath,
				mtimeByPath,
				lineCountBudget,
			}),
		);
	}
	files.sort((left, right) => left.path.localeCompare(right.path));

	let responseFiles: RuntimeWorkspaceFileChange[];
	let fullText: boolean;
	if (lazyText) {
		responseFiles = textPath ? await withFileTextLoaded(files, textPath, input.loadText) : files;
		fullText = false;
	} else {
		const loadedFiles = await loadAllFileTexts(files, input.loadText);
		if (loadedFiles === null) {
			// Cache the metadata-only view so lazy consumers still get a usable
			// file list; this full-text caller gets the truncated answer.
			workspaceChangesCacheByKey.set(input.cacheKey, {
				stateKey,
				response: createWorkspaceChangesResponse({
					repoRoot: input.repoRoot,
					files,
					stateKey,
					totalFileCount: input.totalFileCount,
				}),
				fullText: false,
				loadText: input.loadText,
				lastAccessedAt: Date.now(),
			});
			pruneWorkspaceChangesCache();
			return createTruncatedWorkspaceChangesResponse({
				repoRoot: input.repoRoot,
				stateKey,
				totalFileCount: input.totalFileCount,
			});
		}
		responseFiles = loadedFiles;
		fullText = true;
	}

	const response = createWorkspaceChangesResponse({
		repoRoot: input.repoRoot,
		files: responseFiles,
		stateKey,
		totalFileCount: input.totalFileCount,
	});
	workspaceChangesCacheByKey.set(input.cacheKey, {
		stateKey,
		response,
		fullText,
		loadText: input.loadText,
		lastAccessedAt: Date.now(),
	});
	pruneWorkspaceChangesCache();
	return response;
}

export async function createEmptyWorkspaceChangesResponse(
	cwd: string,
	options?: WorkspaceChangesTextOptions,
): Promise<RuntimeWorkspaceChangesResponse> {
	const repoRoot = await resolveRepoRootCached(cwd);
	const stateKey = hashStateKey(`empty\0${repoRoot}`);
	if (options?.knownStateKey === stateKey) {
		return createUnchangedWorkspaceChangesResponse(repoRoot, stateKey);
	}
	return createWorkspaceChangesResponse({
		repoRoot,
		files: [],
		stateKey,
	});
}

export async function getWorkspaceChanges(
	cwd: string,
	options?: WorkspaceChangesTextOptions,
): Promise<RuntimeWorkspaceChangesResponse> {
	const repoRoot = await resolveRepoRootCached(cwd);
	try {
		const [trackedChangesOutput, untrackedOutput, headCommitOutput] = await Promise.all([
			getGitStdout(["diff", "--name-status", "HEAD", "--"], repoRoot),
			getGitStdout(["ls-files", "--others", "--exclude-standard"], repoRoot),
			getGitStdout(["rev-parse", "--verify", "HEAD"], repoRoot).catch(() => ""),
		]);
		const trackedChanges = parseTrackedChanges(trackedChangesOutput);
		const untrackedPaths = untrackedOutput
			.split("\n")
			.map((line) => line.trim())
			.filter(Boolean);

		const trackedPaths = new Set(trackedChanges.map((entry) => entry.path));
		const allChanges: NameStatusEntry[] = [
			...trackedChanges,
			...untrackedPaths
				.filter((path) => !trackedPaths.has(path))
				.map((path) => ({
					path,
					status: "untracked" as const,
				})),
		];
		const headCommit = headCommitOutput.trim() || null;
		const baseMaterial = ["working", repoRoot, headCommit ?? "no-head", trackedChangesOutput, untrackedOutput].join(
			"\n--\n",
		);
		if (allChanges.length > MAX_WORKSPACE_CHANGE_FILES) {
			return resolveTruncatedWorkspaceChanges({
				repoRoot,
				stateKeyMaterial: baseMaterial,
				totalFileCount: allChanges.length,
				options,
			});
		}
		const fingerprintPaths = allChanges.flatMap(
			(entry) => [entry.path, entry.previousPath].filter(Boolean) as string[],
		);
		const fingerprints = await buildFileFingerprints(repoRoot, fingerprintPaths);
		return await resolveWorkspaceChanges({
			repoRoot,
			cacheKey: `working\0${repoRoot}`,
			stateKeyMaterial: [baseMaterial, buildFingerprintsToken(fingerprints)].join("\n--\n"),
			totalFileCount: allChanges.length,
			entries: allChanges,
			fingerprints,
			loadNumstat: () => loadNumstatEntries(repoRoot, ["diff", "--numstat", "-z", "HEAD", "--"]),
			loadText: createWorkingCopyTextLoader(repoRoot),
			options,
		});
	} catch (error) {
		invalidateRepoRootCache(cwd);
		throw error;
	}
}

export async function getWorkspaceChangesBetweenRefs(
	input: ChangesBetweenRefsInput,
): Promise<RuntimeWorkspaceChangesResponse> {
	const repoRoot = await resolveRepoRootCached(input.cwd);
	try {
		const [trackedChangesOutput, resolvedRefs] = await Promise.all([
			getGitStdout(["diff", "--name-status", "--find-renames", input.fromRef, input.toRef, "--"], repoRoot),
			getGitStdout(["rev-parse", input.fromRef, input.toRef], repoRoot).catch(() => ""),
		]);
		const trackedChanges = parseTrackedChanges(trackedChangesOutput);
		const baseMaterial = ["range", repoRoot, input.fromRef, input.toRef, resolvedRefs, trackedChangesOutput].join(
			"\n--\n",
		);
		if (trackedChanges.length > MAX_WORKSPACE_CHANGE_FILES) {
			return resolveTruncatedWorkspaceChanges({
				repoRoot,
				stateKeyMaterial: baseMaterial,
				totalFileCount: trackedChanges.length,
				options: input.options,
			});
		}
		return await resolveWorkspaceChanges({
			repoRoot,
			cacheKey: `range\0${repoRoot}\0${input.fromRef}\0${input.toRef}`,
			stateKeyMaterial: baseMaterial,
			totalFileCount: trackedChanges.length,
			entries: trackedChanges,
			fingerprints: [],
			loadNumstat: () =>
				loadNumstatEntries(repoRoot, [
					"diff",
					"--numstat",
					"-z",
					"--find-renames",
					input.fromRef,
					input.toRef,
					"--",
				]),
			loadText: createBetweenRefsTextLoader(repoRoot, input.fromRef, input.toRef),
			options: input.options,
		});
	} catch (error) {
		invalidateRepoRootCache(input.cwd);
		throw error;
	}
}

export async function getWorkspaceChangesFromRef(input: ChangesFromRefInput): Promise<RuntimeWorkspaceChangesResponse> {
	const repoRoot = await resolveRepoRootCached(input.cwd);
	try {
		const [trackedChangesOutput, untrackedOutput] = await Promise.all([
			getGitStdout(["diff", "--name-status", "--find-renames", input.fromRef, "--"], repoRoot),
			getGitStdout(["ls-files", "--others", "--exclude-standard"], repoRoot),
		]);
		const trackedChanges = parseTrackedChanges(trackedChangesOutput);
		const untrackedPaths = untrackedOutput
			.split("\n")
			.map((line) => line.trim())
			.filter(Boolean);
		const trackedPaths = new Set(trackedChanges.map((entry) => entry.path));
		const allChanges: NameStatusEntry[] = [
			...trackedChanges,
			...untrackedPaths
				.filter((path) => !trackedPaths.has(path))
				.map((path) => ({
					path,
					status: "untracked" as const,
				})),
		];
		const baseMaterial = ["from", repoRoot, input.fromRef, trackedChangesOutput, untrackedOutput].join("\n--\n");
		if (allChanges.length > MAX_WORKSPACE_CHANGE_FILES) {
			return resolveTruncatedWorkspaceChanges({
				repoRoot,
				stateKeyMaterial: baseMaterial,
				totalFileCount: allChanges.length,
				options: input.options,
			});
		}
		const fingerprintPaths = allChanges.flatMap(
			(entry) => [entry.path, entry.previousPath].filter(Boolean) as string[],
		);
		const fingerprints = await buildFileFingerprints(repoRoot, fingerprintPaths);
		return await resolveWorkspaceChanges({
			repoRoot,
			cacheKey: `from\0${repoRoot}\0${input.fromRef}`,
			stateKeyMaterial: [baseMaterial, buildFingerprintsToken(fingerprints)].join("\n--\n"),
			totalFileCount: allChanges.length,
			entries: allChanges,
			fingerprints,
			loadNumstat: () =>
				loadNumstatEntries(repoRoot, ["diff", "--numstat", "-z", "--find-renames", input.fromRef, "--"]),
			loadText: createFromRefTextLoader(repoRoot, input.fromRef),
			options: input.options,
		});
	} catch (error) {
		invalidateRepoRootCache(input.cwd);
		throw error;
	}
}
