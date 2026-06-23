// Dispatches a realtime model tool-call: validate → (gate, if destructive) →
// run the handler → return the result to the model → ask it to speak the
// outcome. It also emits a transcript "action row" for every call.
//
// DESTRUCTIVE GATE (browser-side and AUTHORITATIVE — the model's own output is
// never trusted on its own):
//   - `allowDestructiveActions` is a default-ON kill switch. If it is off, every
//     destructive tool is HARD DISABLED: refused without side effects.
//   - Otherwise a destructive dispatch requires a spoken user confirmation
//     IMMEDIATELY before it: Jarvis announces the action, the user says "yes",
//     and the dispatcher consumes that single-use confirmation. A destructive
//     call with no fresh spoken "yes" (e.g. a hallucinated tool call) is refused,
//     so the model cannot fire a destructive action on its own.
import type { JarvisRealtimeToolCall, JarvisRealtimeTransport } from "../realtime/jarvis-realtime-transport";
import type { JarvisToolContext } from "./jarvis-tool-context";
import { getJarvisToolDefinition, JarvisToolArgumentError, type JarvisToolDefinition } from "./jarvis-tool-registry";

export type JarvisToolActionStatus = "executed" | "proposed" | "refused" | "error";

/** A row appended to the Jarvis transcript describing what a tool call did. */
export interface JarvisToolActionRow {
	tool: string;
	status: JarvisToolActionStatus;
	taskId?: string;
	title?: string;
	message: string;
	at: number;
}

export interface CreateJarvisToolDispatcherOptions {
	transport: Pick<JarvisRealtimeTransport, "sendToolResult" | "requestResponse">;
	onToolAction?: (row: JarvisToolActionRow) => void;
	now?: () => number;
	/**
	 * Consume a single-use spoken confirmation. Returns true when the user has
	 * just verbally confirmed (and clears it). Defaults to "no confirmation", so
	 * an unwired dispatcher fails safe and refuses every destructive action.
	 */
	consumeSpokenConfirmation?: () => boolean;
}

export interface JarvisToolDispatcher {
	dispatch: (call: JarvisRealtimeToolCall, context: JarvisToolContext) => Promise<JarvisToolActionRow>;
	/** Reset transient dispatch state (kept for lifecycle parity; e.g. on disconnect). */
	reset: () => void;
}

function readString(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function createJarvisToolDispatcher(options: CreateJarvisToolDispatcherOptions): JarvisToolDispatcher {
	const { transport, onToolAction } = options;
	const now = options.now ?? Date.now;
	const consumeSpokenConfirmation = options.consumeSpokenConfirmation ?? (() => false);

	const reply = (
		call: JarvisRealtimeToolCall,
		response: Record<string, unknown>,
		row: Omit<JarvisToolActionRow, "at">,
	): JarvisToolActionRow => {
		transport.sendToolResult({ id: call.id, name: call.name, response });
		transport.requestResponse();
		const actionRow: JarvisToolActionRow = { ...row, at: now() };
		onToolAction?.(actionRow);
		return actionRow;
	};

	const runHandler = async (
		definition: JarvisToolDefinition,
		call: JarvisRealtimeToolCall,
		context: JarvisToolContext,
	): Promise<JarvisToolActionRow> => {
		try {
			const response = await definition.handler(call.args, context);
			const taskId = readString(response.taskId) ?? readString(call.args.taskId);
			const title = readString(response.title);
			return reply(call, response, {
				tool: call.name,
				status: "executed",
				taskId,
				title,
				message: title ? `${call.name} → ${title}` : `${call.name} completed`,
			});
		} catch (error) {
			const message =
				error instanceof JarvisToolArgumentError
					? error.message
					: error instanceof Error
						? error.message
						: String(error);
			return reply(
				call,
				{ ok: false, error: message },
				{
					tool: call.name,
					status: "error",
					taskId: readString(call.args.taskId),
					message,
				},
			);
		}
	};

	const dispatch = async (call: JarvisRealtimeToolCall, context: JarvisToolContext): Promise<JarvisToolActionRow> => {
		const definition = getJarvisToolDefinition(call.name);
		if (!definition) {
			return reply(
				call,
				{ ok: false, error: `Unknown tool "${call.name}".` },
				{
					tool: call.name,
					status: "error",
					message: `Unknown tool "${call.name}".`,
				},
			);
		}

		if (definition.classification !== "destructive") {
			return runHandler(definition, call, context);
		}

		// ── Destructive gate ────────────────────────────────────────────────
		// Kill switch: off → hard refuse, no side effects.
		if (!context.allowDestructiveActions) {
			return reply(
				call,
				{
					ok: false,
					refused: true,
					reason: "Destructive actions are disabled. Tell the user to enable them in Jarvis settings.",
				},
				{
					tool: call.name,
					status: "refused",
					taskId: readString(call.args.taskId),
					message: `Refused ${call.name}: destructive actions are disabled.`,
				},
			);
		}

		// Authoritative safety check: only run if the user just verbally confirmed.
		if (!consumeSpokenConfirmation()) {
			return reply(
				call,
				{
					ok: false,
					awaitingConfirmation: true,
					message:
						"No spoken confirmation. Say exactly what you are about to do and which task, ask the user to confirm out loud, and only call this tool again after they say yes.",
				},
				{
					tool: call.name,
					status: "proposed",
					taskId: readString(call.args.taskId),
					message: `Held ${call.name} — awaiting spoken confirmation.`,
				},
			);
		}

		return runHandler(definition, call, context);
	};

	return {
		dispatch,
		reset: () => {
			// No persistent dispatch state remains; the spoken-confirmation lifecycle
			// is owned by the session (it resets the tracker on disconnect).
		},
	};
}
