// Single source of truth for classifying Jarvis voice tools as safe vs.
// destructive. Imported by both the backend realtime token/proxy layer and the
// browser tool dispatcher so the destructive-action gate cannot drift between
// the two sides. A tool is "destructive" when invoking it can lose work or move
// a task out of an active column without an easy undo (done/trash, delete,
// mass-column operations, discarding uncommitted changes).

/** Every Jarvis voice tool the realtime model is allowed to call. */
export const JARVIS_TOOL_NAMES = [
	"get_board_state",
	"list_tasks",
	"get_work_status",
	"get_task_activity",
	"create_task",
	"start_task",
	"move_task",
	"link_tasks",
	"unlink_tasks",
	"send_agent_message",
	"mark_task_done",
	"trash_task",
	"delete_task",
	"clear_column",
	"discard_task_changes",
] as const;

export type JarvisToolName = (typeof JARVIS_TOOL_NAMES)[number];

export type JarvisToolClassification = "safe" | "destructive";

// Destructive tools require `jarvisAllowDestructiveActions` to be enabled AND an
// explicit confirmed action at dispatch time. Listed here as the authoritative
// set; everything else in JARVIS_TOOL_NAMES is treated as safe.
const DESTRUCTIVE_TOOL_NAMES: ReadonlySet<JarvisToolName> = new Set<JarvisToolName>([
	"mark_task_done",
	"trash_task",
	"delete_task",
	"clear_column",
	"discard_task_changes",
]);

export function isJarvisToolName(value: string): value is JarvisToolName {
	return (JARVIS_TOOL_NAMES as readonly string[]).includes(value);
}

export function isDestructiveJarvisTool(toolName: JarvisToolName): boolean {
	return DESTRUCTIVE_TOOL_NAMES.has(toolName);
}

export function classifyJarvisTool(toolName: JarvisToolName): JarvisToolClassification {
	return isDestructiveJarvisTool(toolName) ? "destructive" : "safe";
}

/** The destructive tool names, materialized for UI/registry consumers. */
export function listDestructiveJarvisTools(): JarvisToolName[] {
	return JARVIS_TOOL_NAMES.filter((name) => isDestructiveJarvisTool(name));
}

/** The safe tool names, materialized for UI/registry consumers. */
export function listSafeJarvisTools(): JarvisToolName[] {
	return JARVIS_TOOL_NAMES.filter((name) => !isDestructiveJarvisTool(name));
}
