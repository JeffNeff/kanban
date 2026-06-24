import {
	type RuntimeReviewEscalationSignal,
	type RuntimeReviewMergedSignal,
	runtimeReviewEscalationSignalSchema,
	runtimeReviewMergedSignalSchema,
} from "./api-contract";

// The global review/merge agent emits exactly one fenced sentinel block per
// review: a clean merge or an escalation. We parse the LAST such block in the
// message (the agent's final word) and strictly validate its JSON; anything
// malformed yields null so a chatty agent never trips automation by accident.
export type ReviewSignal =
	| { kind: "merged"; signal: RuntimeReviewMergedSignal }
	| { kind: "escalation"; record: RuntimeReviewEscalationSignal };

const MERGED_FENCE = "kanban:review-merged";
const ESCALATION_FENCE = "kanban:review-escalation";

// Match ```kanban:review-merged\n{...}\n``` (and the escalation variant), where
// the info string may carry trailing whitespace. Non-greedy body, dot-all.
function buildFenceRegex(fence: string): RegExp {
	return new RegExp("```" + fence + "[^\\n]*\\n([\\s\\S]*?)```", "g");
}

function extractLastFencedJson(text: string, fence: string): string | null {
	const regex = buildFenceRegex(fence);
	let lastBody: string | null = null;
	for (const match of text.matchAll(regex)) {
		lastBody = match[1] ?? null;
	}
	return lastBody === null ? null : lastBody.trim();
}

function parseJson(body: string): unknown {
	try {
		return JSON.parse(body);
	} catch {
		return null;
	}
}

export function parseReviewSignalFromText(text: string): ReviewSignal | null {
	if (typeof text !== "string" || text.length === 0) {
		return null;
	}

	const mergedBody = extractLastFencedJson(text, MERGED_FENCE);
	if (mergedBody !== null) {
		const parsed = runtimeReviewMergedSignalSchema.safeParse(parseJson(mergedBody));
		if (parsed.success) {
			return { kind: "merged", signal: parsed.data };
		}
	}

	const escalationBody = extractLastFencedJson(text, ESCALATION_FENCE);
	if (escalationBody !== null) {
		const parsed = runtimeReviewEscalationSignalSchema.safeParse(parseJson(escalationBody));
		if (parsed.success) {
			return { kind: "escalation", record: parsed.data };
		}
	}

	return null;
}
