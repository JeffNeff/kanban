// Heuristic detection of workspace file paths in free text (agent chat), so they
// can be turned into "open in editor" links. Intentionally conservative: a match
// requires at least one slash and a file extension, which avoids linkifying prose
// words while catching the common `src/foo.ts` / `src/foo.ts:12:3` shapes.

export interface FilePathMatch {
	path: string;
	line?: number;
	column?: number;
	raw: string;
}

export interface TextSegment {
	kind: "text";
	value: string;
}

export interface PathSegment {
	kind: "path";
	value: string;
	match: FilePathMatch;
}

export type FilePathSegment = TextSegment | PathSegment;

// path (>=1 slash + extension) with optional :line:col. The leading boundary is
// enforced by the caller via a global regex `lastIndex` walk, but we also guard
// against matching inside URLs/emails by rejecting matches preceded by ":/@".
const PATH_PATTERN = /(\.{0,2}\/)?(?:[\w.-]+\/)+[\w.-]+\.[A-Za-z0-9]+(?::\d+(?::\d+)?)?/g;

function toMatch(raw: string): FilePathMatch {
	const lineColMatch = /^(.*?):(\d+)(?::(\d+))?$/.exec(raw);
	if (lineColMatch) {
		const path = lineColMatch[1] ?? raw;
		const line = lineColMatch[2];
		const column = lineColMatch[3];
		return {
			path,
			line: line ? Number.parseInt(line, 10) : undefined,
			column: column ? Number.parseInt(column, 10) : undefined,
			raw,
		};
	}
	return { path: raw, raw };
}

// Returns true when a candidate at `index` in `text` is part of a URL/email and
// should be skipped (preceded by "://" or "@" or sitting right after ":" or "/").
function isInsideUriOrEmail(text: string, index: number): boolean {
	const prev = index > 0 ? text[index - 1] : "";
	return prev === "@" || prev === ":" || prev === "/";
}

export function parseFilePathSegments(text: string): FilePathSegment[] {
	const segments: FilePathSegment[] = [];
	let lastIndex = 0;
	PATH_PATTERN.lastIndex = 0;
	for (let result = PATH_PATTERN.exec(text); result !== null; result = PATH_PATTERN.exec(text)) {
		const raw = result[0];
		const start = result.index;
		if (isInsideUriOrEmail(text, start)) {
			continue;
		}
		if (start > lastIndex) {
			segments.push({ kind: "text", value: text.slice(lastIndex, start) });
		}
		segments.push({ kind: "path", value: raw, match: toMatch(raw) });
		lastIndex = start + raw.length;
	}
	if (lastIndex < text.length) {
		segments.push({ kind: "text", value: text.slice(lastIndex) });
	}
	return segments;
}

// Whole-token check for inline code spans (e.g. an agent writes `src/foo.ts:12`).
export function parseFilePathToken(token: string): FilePathMatch | null {
	const trimmed = token.trim();
	if (trimmed.length === 0 || trimmed !== token) {
		return null;
	}
	const segments = parseFilePathSegments(trimmed);
	const first = segments[0];
	if (segments.length === 1 && first && first.kind === "path") {
		return first.match;
	}
	return null;
}
