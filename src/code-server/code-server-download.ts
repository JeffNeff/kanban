// Auto-downloads a standalone code-server release into ~/.cline/kanban/code-server
// so the Editor tab works on a fresh host with nothing pre-installed.
//
// Integrity: code-server releases do NOT publish a separate checksums asset, so
// we rely on HTTPS (GitHub) for transport integrity, an optional caller-supplied
// sha256, and a post-extract `--version` sanity check in the manager. The shape
// is kept so a baked-in per-version/arch hash table can be added later.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { access, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { CODE_SERVER_RELEASES_DIR } from "./code-server-paths";

export interface CodeServerDownloadProgress {
	receivedBytes: number;
	totalBytes: number | null;
}

interface PlatformSlug {
	os: "linux" | "macos";
	arch: "amd64" | "arm64";
}

// code-server publishes standalone tarballs for linux/macos on amd64/arm64 only
// (no standalone windows build). Returns null for unsupported host platforms so
// callers can fall back to a binary-path override with a clear message.
export function resolvePlatformSlug(
	platform: NodeJS.Platform = process.platform,
	arch: string = process.arch,
): PlatformSlug | null {
	const os = platform === "linux" ? "linux" : platform === "darwin" ? "macos" : null;
	const archSlug = arch === "x64" ? "amd64" : arch === "arm64" ? "arm64" : null;
	if (!os || !archSlug) {
		return null;
	}
	return { os, arch: archSlug };
}

export function buildReleaseDirName(version: string, slug: PlatformSlug): string {
	return `code-server-${version}-${slug.os}-${slug.arch}`;
}

export function buildAssetName(version: string, slug: PlatformSlug): string {
	return `${buildReleaseDirName(version, slug)}.tar.gz`;
}

export function buildDownloadUrl(version: string, slug: PlatformSlug): string {
	return `https://github.com/coder/code-server/releases/download/v${version}/${buildAssetName(version, slug)}`;
}

// Where the `code-server` executable ends up after extraction. The tarball expands
// to <releaseDir>/bin/code-server.
export function resolveExtractedBinaryPath(
	version: string,
	platform: NodeJS.Platform = process.platform,
	arch: string = process.arch,
): string | null {
	const slug = resolvePlatformSlug(platform, arch);
	if (!slug) {
		return null;
	}
	return join(CODE_SERVER_RELEASES_DIR, version, buildReleaseDirName(version, slug), "bin", "code-server");
}

async function pathExists(path: string): Promise<boolean> {
	try {
		await access(path);
		return true;
	} catch {
		return false;
	}
}

async function computeSha256(filePath: string): Promise<string> {
	const hash = createHash("sha256");
	await new Promise<void>((resolve, reject) => {
		createReadStream(filePath)
			.on("data", (chunk) => hash.update(chunk))
			.on("end", () => resolve())
			.on("error", reject);
	});
	return hash.digest("hex");
}

async function extractTarball(tarPath: string, destDir: string): Promise<void> {
	await new Promise<void>((resolve, reject) => {
		const child = spawn("tar", ["-xzf", tarPath, "-C", destDir], { stdio: "ignore" });
		child.on("error", (error) => reject(new Error(`Failed to run \`tar\` to extract code-server: ${error.message}`)));
		child.on("exit", (code) => {
			if (code === 0) {
				resolve();
				return;
			}
			reject(new Error(`\`tar\` exited with code ${code} while extracting code-server.`));
		});
	});
}

export function unsupportedPlatformMessage(): string {
	return (
		`code-server has no standalone download for this host (${process.platform}/${process.arch}). ` +
		`Install code-server manually and set its path in the Editor settings.`
	);
}

// Downloads + extracts the pinned release if it is not already cached, returning
// the absolute path to the `code-server` binary. Idempotent: a cached binary is
// returned immediately.
export async function ensureCodeServerDownloaded(options: {
	version: string;
	sha256?: string | null;
	onProgress?: (progress: CodeServerDownloadProgress) => void;
}): Promise<string> {
	const slug = resolvePlatformSlug();
	const binaryPath = resolveExtractedBinaryPath(options.version);
	if (!slug || !binaryPath) {
		throw new Error(unsupportedPlatformMessage());
	}
	if (await pathExists(binaryPath)) {
		return binaryPath;
	}

	const versionDir = join(CODE_SERVER_RELEASES_DIR, options.version);
	await mkdir(versionDir, { recursive: true });
	const tarPath = join(versionDir, "code-server.tar.gz");
	const url = buildDownloadUrl(options.version, slug);

	const response = await fetch(url, { redirect: "follow" });
	if (!response.ok || !response.body) {
		throw new Error(`Failed to download code-server ${options.version} (HTTP ${response.status}) from ${url}.`);
	}
	const totalHeader = response.headers.get("content-length");
	const totalBytes = totalHeader ? Number.parseInt(totalHeader, 10) || null : null;

	let receivedBytes = 0;
	const source = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
	const writeStream = createWriteStream(tarPath);
	source.on("data", (chunk: Buffer) => {
		receivedBytes += chunk.length;
		options.onProgress?.({ receivedBytes, totalBytes });
	});
	await new Promise<void>((resolve, reject) => {
		source.on("error", reject);
		writeStream.on("error", reject);
		writeStream.on("finish", () => resolve());
		source.pipe(writeStream);
	});

	if (options.sha256) {
		const actual = await computeSha256(tarPath);
		if (actual.toLowerCase() !== options.sha256.toLowerCase()) {
			await rm(tarPath, { force: true });
			throw new Error(
				`code-server ${options.version} checksum mismatch (expected ${options.sha256}, got ${actual}).`,
			);
		}
	}

	await extractTarball(tarPath, versionDir);
	await rm(tarPath, { force: true });

	if (!(await pathExists(binaryPath))) {
		throw new Error(`code-server ${options.version} archive did not contain the expected binary at ${binaryPath}.`);
	}
	return binaryPath;
}
