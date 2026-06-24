import type { RuntimeTaskHookActivity } from "@/runtime/types";

/**
 * Condenses a task's latest hook activity into one human line for Jarvis: the
 * agent's final message if it finished, else what it is actively doing, else the
 * tool it is currently running. Returns null when there is nothing meaningful to
 * report. Shared by the board-context digest (at-a-glance "what is each agent
 * doing") and the `get_task_activity` read for terminal-backed agents.
 */
export function formatHookActivity(activity: RuntimeTaskHookActivity | null | undefined): string | null {
	if (!activity) {
		return null;
	}
	const finalMessage = activity.finalMessage?.trim();
	if (finalMessage) {
		return finalMessage;
	}
	const activityText = activity.activityText?.trim();
	if (activityText) {
		return activityText;
	}
	const toolName = activity.toolName?.trim();
	if (toolName) {
		const detail = activity.toolInputSummary?.trim();
		return detail ? `${toolName}: ${detail}` : toolName;
	}
	return null;
}
