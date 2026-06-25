import { describe, expect, it } from "vitest";
import { parseFilePathSegments, parseFilePathToken } from "./detect-file-paths";

describe("parseFilePathToken", () => {
	it("detects a workspace-relative path", () => {
		expect(parseFilePathToken("src/foo.ts")).toEqual({ path: "src/foo.ts", raw: "src/foo.ts" });
	});

	it("extracts line and column", () => {
		expect(parseFilePathToken("src/foo.ts:12:3")).toEqual({
			path: "src/foo.ts",
			line: 12,
			column: 3,
			raw: "src/foo.ts:12:3",
		});
		expect(parseFilePathToken("a/b/c.tsx:7")).toMatchObject({ path: "a/b/c.tsx", line: 7 });
	});

	it("ignores tokens that are not paths", () => {
		expect(parseFilePathToken("npm run build")).toBeNull();
		expect(parseFilePathToken("just-a-word")).toBeNull();
		// No directory slash → too ambiguous to link.
		expect(parseFilePathToken("package.json")).toBeNull();
		// URLs are not file paths.
		expect(parseFilePathToken("https://example.com/a/b.ts")).toBeNull();
	});
});

describe("parseFilePathSegments", () => {
	it("splits surrounding text from an embedded path", () => {
		const segments = parseFilePathSegments("see src/app/main.ts:42 for details");
		expect(segments).toEqual([
			{ kind: "text", value: "see " },
			{
				kind: "path",
				value: "src/app/main.ts:42",
				match: { path: "src/app/main.ts", line: 42, raw: "src/app/main.ts:42" },
			},
			{ kind: "text", value: " for details" },
		]);
	});

	it("returns a single text segment when there is no path", () => {
		expect(parseFilePathSegments("nothing to see here")).toEqual([{ kind: "text", value: "nothing to see here" }]);
	});

	it("does not linkify inside a URL", () => {
		const segments = parseFilePathSegments("visit https://example.com/docs/guide.md now");
		expect(segments.every((segment) => segment.kind === "text")).toBe(true);
	});
});
