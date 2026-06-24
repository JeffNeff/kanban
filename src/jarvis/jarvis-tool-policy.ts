// Single source of truth for classifying Jarvis voice tools as safe vs.
// destructive. Imported by both the backend realtime token/proxy layer and the
// browser tool dispatcher so the destructive-action gate cannot drift between
// the two sides. A tool is "destructive" when invoking it can lose work or
// interrupt an agent without an easy undo: archiving a finished task
// (mark_task_done), stopping a running agent mid-task (stop_task), or
// permanently deleting a task and its workspace (delete_task).
//
// Every name here MUST have a matching handler in the browser tool registry and
// vice-versa — the model must never be advertised a tool that has no handler.
// That invariant is asserted by the registry/policy consistency test, so do not
// add a name here without also adding its registry definition.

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
	"ask_kanban_agent",
	"list_threads",
	"ask_thread_agent",
	"review_merge_task",
	"mark_task_done",
	"stop_task",
	"delete_task",
	"approve_merge",
] as const;

export type JarvisToolName = (typeof JARVIS_TOOL_NAMES)[number];

export type JarvisToolClassification = "safe" | "destructive";

// Destructive tools are enabled by default but require a spoken user confirmation
// immediately before dispatch (enforced by the browser tool dispatcher), and stay
// behind the `jarvisAllowDestructiveActions` kill switch. Listed here as the
// authoritative set; everything else in JARVIS_TOOL_NAMES is treated as safe.
const DESTRUCTIVE_TOOL_NAMES: ReadonlySet<JarvisToolName> = new Set<JarvisToolName>([
	"mark_task_done",
	"stop_task",
	"delete_task",
	"approve_merge",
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
