// Single entry point for "open this file in the embedded VS Code". Switches the
// app to the Editor tab and drives the running code-server session to the file
// via the backend (`code-server --reuse-window`).
import { useCallback } from "react";
import { toast } from "sonner";
import { openFileInCodeServer } from "@/runtime/code-server-query";
import { requestEditorTab } from "@/stores/editor-tab-store";

export interface OpenInEditorTarget {
	path: string;
	line?: number;
	column?: number;
}

// Imperative variant usable outside React (e.g. module-level markdown renderers).
export async function openInEditorImperative(target: OpenInEditorTarget): Promise<void> {
	// Switch tabs first so the editor is visible while the open request resolves.
	requestEditorTab();
	try {
		const result = await openFileInCodeServer(target);
		if (!result.ok) {
			toast.error(result.error ?? "Could not open the file in the editor.");
		}
	} catch {
		toast.error("Could not open the file in the editor.");
	}
}

export function useOpenInEditor(): (target: OpenInEditorTarget) => Promise<void> {
	return useCallback((target: OpenInEditorTarget) => openInEditorImperative(target), []);
}
