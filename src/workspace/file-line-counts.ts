import { readFile } from "node:fs/promises";
import { join } from "node:path";

// Line counts for untracked files are display-only stats, so we refuse to pay
// unbounded I/O for them: oversized files are skipped, and each counting pass
// gets a total read budget so a worktree full of build artifacts cannot turn
// every metadata poll into a multi-megabyte read storm.
export const MAX_COUNTED_FILE_BYTES = 1_000_000;
const MAX_TOTAL_READ_BYTES_PER_PASS = 8_000_000;
const MAX_COUNTED_FILES_PER_PASS = 1_000;
const LINE_COUNT_CACHE_MAX_ENTRIES = 8_192;

export interface CountableFile {
	path: string;
	size: number | null;
	mtimeMs: number | null;
}

interface LineCountCacheEntry {
	size: number;
	mtimeMs: number;
	lineCount: number;
	lastAccessedAt: number;
}

const lineCountCacheByFile = new Map<string, LineCountCacheEntry>();

export interface LineCountBudget {
	remainingReadBytes: number;
	remainingFiles: number;
}

export function createLineCountBudget(): LineCountBudget {
	return {
		remainingReadBytes: MAX_TOTAL_READ_BYTES_PER_PASS,
		remainingFiles: MAX_COUNTED_FILES_PER_PASS,
	};
}

function countLines(text: string): number {
	if (!text) {
		return 0;
	}
	return text.split("\n").length;
}

function pruneLineCountCache(): void {
	if (lineCountCacheByFile.size <= LINE_COUNT_CACHE_MAX_ENTRIES) {
		return;
	}
	const entries = Array.from(lineCountCacheByFile.entries()).sort(
		(left, right) => left[1].lastAccessedAt - right[1].lastAccessedAt,
	);
	const removeCount = entries.length - LINE_COUNT_CACHE_MAX_ENTRIES;
	for (let index = 0; index < removeCount; index += 1) {
		const candidate = entries[index];
		if (!candidate) {
			break;
		}
		lineCountCacheByFile.delete(candidate[0]);
	}
}

/**
 * Counts lines in a working-tree file with caching and I/O caps. Returns 0 for
 * files that are missing, oversized, or over the pass budget — these stats feed
 * a "+N" display, so approximate-but-cheap beats exact-but-expensive.
 */
export async function countFileLinesCapped(
	repoRoot: string,
	file: CountableFile,
	budget: LineCountBudget,
): Promise<number> {
	if (file.size === null || file.mtimeMs === null) {
		return 0;
	}
	if (file.size > MAX_COUNTED_FILE_BYTES) {
		return 0;
	}

	const cacheKey = `${repoRoot}\0${file.path}`;
	const cached = lineCountCacheByFile.get(cacheKey);
	if (cached && cached.size === file.size && cached.mtimeMs === file.mtimeMs) {
		cached.lastAccessedAt = Date.now();
		return cached.lineCount;
	}

	if (budget.remainingFiles <= 0 || budget.remainingReadBytes < file.size) {
		return 0;
	}
	budget.remainingFiles -= 1;
	budget.remainingReadBytes -= file.size;

	let lineCount = 0;
	try {
		lineCount = countLines(await readFile(join(repoRoot, file.path), "utf8"));
	} catch {
		return 0;
	}
	lineCountCacheByFile.set(cacheKey, {
		size: file.size,
		mtimeMs: file.mtimeMs,
		lineCount,
		lastAccessedAt: Date.now(),
	});
	pruneLineCountCache();
	return lineCount;
}
