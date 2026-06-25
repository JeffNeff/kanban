// Board→client persona serialization.
//
// SERVER-ONLY: this imports the persona registry (`src/prompts/lane-personas.ts`),
// which pulls the long prompt sections and the bundled compliance corpus. It must
// never be imported from web-ui or from the browser-bundled `task-board-mutations`
// (the `@runtime-task-state` alias). Keeping `attachThreadPersonas` out of
// `task-board-mutations` is what keeps the corpus out of the browser bundle.
//
// The derived `persona` is PRESENTATION-ONLY and must never be persisted: the
// persisted board carries only `personaKey`. This helper is therefore called at the
// board→client boundary (the workspace snapshot / state-stream serialization), and
// the mutation/disk-write paths operate on persona-free boards.

import { resolveThreadPersona, toCompactPersona } from "../prompts/lane-personas";
import type { RuntimeBoardData } from "./api-contract";

// Resolve each thread's persona (personaKey-first, then name match) and attach the
// compact view for client rendering. Threads whose persona does not resolve (custom
// lanes, the review/merge lane) are returned unchanged.
export function attachThreadPersonas(board: RuntimeBoardData): RuntimeBoardData {
	const threads = board.threads.map((thread) => {
		const persona = resolveThreadPersona({ name: thread.name, personaKey: thread.personaKey });
		return persona ? { ...thread, persona: toCompactPersona(persona) } : thread;
	});
	return { ...board, threads };
}
