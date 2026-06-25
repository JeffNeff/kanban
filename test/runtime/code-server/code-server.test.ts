import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { normalizeCodeServerConfig } from "../../../src/code-server/code-server-config";
import {
	buildAssetName,
	buildDownloadUrl,
	resolveExtractedBinaryPath,
	resolvePlatformSlug,
} from "../../../src/code-server/code-server-download";
import { resolveFileWithinProjects } from "../../../src/code-server/code-server-manager";
import { stripProxyPrefix } from "../../../src/code-server/code-server-proxy";
import { buildWorkspaceFileContent } from "../../../src/code-server/code-server-workspace";
import { createTempDir } from "../../utilities/temp-dir";

describe("code-server download URL building", () => {
	it("maps node platform/arch to release slugs", () => {
		expect(resolvePlatformSlug("linux", "x64")).toEqual({ os: "linux", arch: "amd64" });
		expect(resolvePlatformSlug("linux", "arm64")).toEqual({ os: "linux", arch: "arm64" });
		expect(resolvePlatformSlug("darwin", "arm64")).toEqual({ os: "macos", arch: "arm64" });
		expect(resolvePlatformSlug("win32", "x64")).toBeNull();
		expect(resolvePlatformSlug("linux", "ia32")).toBeNull();
	});

	it("builds the asset name and GitHub download URL", () => {
		const slug = { os: "linux", arch: "amd64" } as const;
		expect(buildAssetName("4.126.0", slug)).toBe("code-server-4.126.0-linux-amd64.tar.gz");
		expect(buildDownloadUrl("4.126.0", slug)).toBe(
			"https://github.com/coder/code-server/releases/download/v4.126.0/code-server-4.126.0-linux-amd64.tar.gz",
		);
	});

	it("resolves the extracted binary path under the release dir", () => {
		const path = resolveExtractedBinaryPath("4.126.0", "linux", "arm64");
		expect(path).not.toBeNull();
		expect(path).toContain(join("4.126.0", "code-server-4.126.0-linux-arm64", "bin", "code-server"));
		expect(resolveExtractedBinaryPath("4.126.0", "win32", "x64")).toBeNull();
	});
});

describe("buildWorkspaceFileContent", () => {
	it("produces a multi-root workspace, de-duplicating and dropping blanks", () => {
		const content = buildWorkspaceFileContent(["/a/one", " /a/two ", "/a/one", "  ", "/a/three"]);
		const parsed = JSON.parse(content);
		expect(parsed.folders).toEqual([{ path: "/a/one" }, { path: "/a/two" }, { path: "/a/three" }]);
		expect(parsed.settings).toEqual({});
	});

	it("handles an empty project list", () => {
		expect(JSON.parse(buildWorkspaceFileContent([]))).toEqual({ folders: [], settings: {} });
	});
});

describe("stripProxyPrefix", () => {
	it("rewrites the /api/code-server prefix to root, preserving the rest", () => {
		expect(stripProxyPrefix("/api/code-server")).toBe("/");
		expect(stripProxyPrefix("/api/code-server/")).toBe("/");
		expect(stripProxyPrefix("/api/code-server/stable/foo.js")).toBe("/stable/foo.js");
		expect(stripProxyPrefix("/api/code-server?folder=/x")).toBe("/?folder=/x");
		expect(stripProxyPrefix("/api/code-server/?workspace=/x")).toBe("/?workspace=/x");
	});

	it("leaves non-matching paths untouched", () => {
		expect(stripProxyPrefix("/api/trpc/x")).toBe("/api/trpc/x");
		expect(stripProxyPrefix(undefined)).toBe("/");
	});
});

describe("normalizeCodeServerConfig", () => {
	it("applies defaults for missing/invalid fields", () => {
		expect(normalizeCodeServerConfig(null)).toEqual({ enabled: true, binaryPath: "", version: "4.126.0" });
		expect(
			normalizeCodeServerConfig({ enabled: false, binaryPath: "  /usr/bin/code-server  ", version: " 4.0.0 " }),
		).toEqual({ enabled: false, binaryPath: "/usr/bin/code-server", version: "4.0.0" });
		// Blank version falls back to the default.
		expect(normalizeCodeServerConfig({ version: "   " }).version).toBe("4.126.0");
	});
});

describe("resolveFileWithinProjects", () => {
	it("resolves a relative path against an open project root", async () => {
		const tmp = createTempDir("kanban-cs-");
		try {
			mkdirSync(join(tmp.path, "src"), { recursive: true });
			writeFileSync(join(tmp.path, "src", "index.ts"), "export {};\n");
			const resolved = await resolveFileWithinProjects("src/index.ts", [tmp.path]);
			expect(resolved).toBe(join(tmp.path, "src", "index.ts"));
		} finally {
			tmp.cleanup();
		}
	});

	it("returns null for a relative path not present in any root", async () => {
		const tmp = createTempDir("kanban-cs-");
		try {
			expect(await resolveFileWithinProjects("src/missing.ts", [tmp.path])).toBeNull();
		} finally {
			tmp.cleanup();
		}
	});

	it("accepts an absolute path inside a root and rejects one outside", async () => {
		const tmp = createTempDir("kanban-cs-");
		try {
			const inside = join(tmp.path, "pkg", "a.ts");
			expect(await resolveFileWithinProjects(inside, [tmp.path])).toBe(inside);
			expect(await resolveFileWithinProjects("/etc/passwd", [tmp.path])).toBeNull();
		} finally {
			tmp.cleanup();
		}
	});

	it("rejects path traversal escaping the root", async () => {
		const tmp = createTempDir("kanban-cs-");
		try {
			expect(await resolveFileWithinProjects("../../etc/passwd", [tmp.path])).toBeNull();
		} finally {
			tmp.cleanup();
		}
	});
});
