// Generates the multi-root .code-workspace that the embedded code-server opens,
// so every project currently open in this Kanban instance shows up as a root.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { CODE_SERVER_WORKSPACE_FILE } from "./code-server-paths";

interface CodeWorkspaceFolder {
	path: string;
}

interface CodeWorkspaceFile {
	folders: CodeWorkspaceFolder[];
	settings: Record<string, unknown>;
}

// Pure helper (unit-tested): turns a list of project roots into the VS Code
// `.code-workspace` JSON, de-duplicating and dropping blanks while preserving order.
export function buildWorkspaceFileContent(projectPaths: readonly string[]): string {
	const seen = new Set<string>();
	const folders: CodeWorkspaceFolder[] = [];
	for (const candidate of projectPaths) {
		const path = candidate.trim();
		if (path.length === 0 || seen.has(path)) {
			continue;
		}
		seen.add(path);
		folders.push({ path });
	}
	const workspace: CodeWorkspaceFile = { folders, settings: {} };
	return `${JSON.stringify(workspace, null, 2)}\n`;
}

export async function writeWorkspaceFile(projectPaths: readonly string[]): Promise<string> {
	await mkdir(dirname(CODE_SERVER_WORKSPACE_FILE), { recursive: true });
	await writeFile(CODE_SERVER_WORKSPACE_FILE, buildWorkspaceFileContent(projectPaths), "utf8");
	return CODE_SERVER_WORKSPACE_FILE;
}
