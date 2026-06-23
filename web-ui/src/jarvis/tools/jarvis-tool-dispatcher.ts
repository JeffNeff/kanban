// Dispatches a realtime model tool-call: validate → (gate, if destructive) →
// run the handler → return the result to the model → ask it to speak the
// outcome. It also emits a transcript "action row" for every call.
//
// DESTRUCTIVE GATE (browser-side and AUTHORITATIVE — the model's own output is
// never trusted on its own):
//   - If `allowDestructiveActions` is false, every destructive tool is HARD
//     DISABLED: refused without side effects, regardless of what the model sent.
//   - Otherwise a destructive tool follows propose → verbal-confirm → confirm:
//     the FIRST call for a given (tool, resource id) is only a PROPOSAL (no side
//     effect); the model is told to get an explicit spoken "yes"; a SECOND call
//     for the same just-proposed id (within a short TTL) is the CONFIRM that
//     actually runs. A confirm that references no live proposal is treated as a
//     fresh proposal, so a stray confirm can never execute on its own.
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
	/** How long a destructive proposal stays confirmable. */
	proposalTtlMs?: number;
}

export interface JarvisToolDispatcher {
	dispatch: (call: JarvisRealtimeToolCall, context: JarvisToolContext) => Promise<JarvisToolActionRow>;
	/** Drop any outstanding destructive proposals (e.g. on disconnect). */
	reset: () => void;
}

const DEFAULT_PROPOSAL_TTL_MS = 120_000;

function readString(value: unknown): string | undefined {
	return typeof value === "string" && value.length > 0 ? value : undefined;
}

function resourceKey(definition: JarvisToolDefinition, call: JarvisRealtimeToolCall): string {
	const resourceId = definition.destructiveResourceKey?.(call.args) ?? "";
	return `${definition.name}:${resourceId}`;
}

export function createJarvisToolDispatcher(options: CreateJarvisToolDispatcherOptions): JarvisToolDispatcher {
	const { transport, onToolAction } = options;
	const now = options.now ?? Date.now;
	const proposalTtlMs = options.proposalTtlMs ?? DEFAULT_PROPOSAL_TTL_MS;
	const pendingProposals = new Map<string, number>();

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

		const key = resourceKey(definition, call);
		const proposedAt = pendingProposals.get(key);
		const hasLiveProposal = proposedAt !== undefined && now() - proposedAt <= proposalTtlMs;
		if (hasLiveProposal) {
			pendingProposals.delete(key);
			return runHandler(definition, call, context);
		}

		pendingProposals.set(key, now());
		return reply(
			call,
			{
				ok: false,
				awaitingConfirmation: true,
				message:
					"Proposed. Ask the user to confirm out loud, then call this tool again with the same arguments to execute.",
			},
			{
				tool: call.name,
				status: "proposed",
				taskId: readString(call.args.taskId),
				message: `Proposed ${call.name} — awaiting spoken confirmation.`,
			},
		);
	};

	return {
		dispatch,
		reset: () => {
			pendingProposals.clear();
		},
	};
}
