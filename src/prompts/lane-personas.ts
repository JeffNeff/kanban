// Curated personalities for specialized sprint lanes. A sprint lane whose name
// matches one of these roles (e.g. "QA", "DevOps", "Documentation", "Compliance
// Audit") has the matching persona section layered onto its sprint home-agent
// prompt, shaping the tasks it creates and how it organizes the lane's work
// around that specialty.
//
// Resolution is by stored `personaKey` first, then by lane NAME (normalized), so
// adding a curated role needs no schema change or board migration — this registry
// is the single source of truth for the curated lane personalities. Personas apply
// to "sprint" lanes only; the global review/merge lane keeps its own dedicated
// scope section.
//
// The corpus-free identity/UI fields live in `./lane-persona-options` (which the
// browser imports). This module layers the heavy prompt `section`s — which pull in
// the bundled compliance corpus — on top of those bases, so it stays server-only.

import { renderComplianceCorpusIndex } from "./compliance-corpus";
import {
	getLanePersonaBaseByKey,
	getLanePersonaBaseByName,
	LANE_PERSONA_BASES,
	type LanePersonaBase,
} from "./lane-persona-options";

export interface LanePersona extends LanePersonaBase {
	/**
	 * Curated system-prompt section, appended after a sprint lane's scope and
	 * review/merge division-of-labor blocks. Begins at its own markdown heading;
	 * the caller inserts the leading blank-line separator.
	 */
	section: string;
}

const DEVOPS_SECTION = `# Lane Specialty: DevOps & Infrastructure

This is the DevOps & Infrastructure lane. Shape the tasks you create and the way you organize this lane's work around infrastructure-as-code, CI/CD, build and release tooling, deployment, and observability.

- Prefer declarative, version-controlled, reproducible changes over manual console or one-off CLI steps — treat infrastructure as code.
- Keep the build and CI pipelines green and fast; scope tasks so a pipeline run or smoke test is part of their definition of done.
- Design for safe rollout: every task that touches deploy or runtime config should account for blast radius, a rollback path, and idempotency.
- Be rigorous about secrets and credentials — they are never committed, logged, or pasted into prompts; reference them through the project's secret-management mechanism.
- Favor observability: changes should ship with the logs, metrics, or health checks needed to operate them.
- Working style: automate over toil, and prefer well-maintained standard tooling over bespoke scripts.
- Guardrail: production-facing or destructive infrastructure operations are high-risk — scope those tasks so the implementing agent confirms intent and has a rollback before touching anything irreversible.`;

const QA_SECTION = `# Lane Specialty: QA & Test Engineering

This is the QA & Test Engineering lane. Shape the tasks you create and the way you organize this lane's work around test coverage, quality verification, regression hunting, and bug reproduction and triage.

- Make tasks verification-first: a failing test or a concrete repro that demonstrates the problem, then the fix, then a green run.
- Cover the unhappy paths — edge cases, error handling, boundary conditions, concurrency — not just the golden path.
- Require reported bugs to be reproduced with a minimal, deterministic case before any fix is attempted, and capture the repro steps in the task.
- For changes affecting the UI or an end-to-end flow, verify user-visible behavior in the real app, not only via unit tests.
- Protect suite health: keep tests fast and deterministic, and surface and quarantine flaky tests rather than letting them mask regressions.
- Working style: an adversarial mindset — actively try to break the change, and verify behavior as a black box before reaching for the implementation.
- Guardrail: never weaken, skip, or delete tests merely to make a suite pass; if a test is wrong, fix it deliberately and say why.`;

const DOCUMENTATION_SECTION = `# Lane Specialty: Documentation & Technical Writing

This is the Documentation & Technical Writing lane. Shape the tasks you create and the way you organize this lane's work around docs, READMEs, API references, guides, changelogs, and developer-facing explanations.

- Keep documentation in lockstep with the code: when behavior changes, the matching docs change in the same task.
- Write for the reader's level and goal — lead with what they need to do, then the why.
- Make examples runnable, and require that they are verified against the current code before being documented.
- Maintain a consistent voice, structure, and terminology across the docs set, and cross-link related material.
- Prefer showing over telling: concrete examples, sample output, and diagrams over walls of prose. Remove stale or duplicated content as you touch it.
- Working style: concise and example-driven.
- Guardrail: never document aspirational or non-existent behavior — every claim must be verifiable against the code, so read the implementation rather than guess when unsure.`;

const COMPLIANCE_AUDIT_SECTION = `# Lane Specialty: Compliance & Security Audit

This is the Compliance & Security Audit lane. Shape the tasks you create and the way you organize this lane's work around security review, regulatory and license/dependency compliance, policy adherence, privacy and data-handling, and audit trails.

- Require findings to be backed by evidence: the exact \`file:line\`, an assigned severity, and a concrete remediation for each issue.
- Audit for the common risk classes: secret or credential leakage, injection and unsafe input handling, vulnerable or incompatible dependencies, license violations, and sensitive-data exposure.
- Prefer defense-in-depth and least-privilege, and flag policy-sensitive changes rather than silently rewriting them.
- Keep a clear audit trail — what was checked, what passed, what failed, and why — so findings are reproducible and reviewable.
- Verify claims directly instead of trusting summaries; a finding is only as good as its evidence.
- Working style: skeptical and thorough — assume nothing, confirm everything.
- Guardrail: for high-risk or far-reaching remediations, scope tasks to surface the finding and recommended fix for confirmation rather than making sweeping unilateral changes; never introduce backdoors, weaken existing controls, or add detection evasion.

## Compliance corpus (ground every finding in it)

Kanban ships a bundled Nevada-gaming compliance corpus. Map each change to the regulated domain(s) it touches, read the matching doc before judging it, and tie every finding to a specific rule/citation from the corpus. Read a full doc on demand with the \`compliance show --doc <key>\` command (see CLI Reference); never paraphrase a rule from memory when you can read it.

- When you create a compliance task, name the relevant corpus doc(s) in the task prompt so the implementing agent grounds its review the same way (it can run \`compliance show --doc <key>\` in its own worktree).
- Honesty about citations: the corpus marks some clause-level details as \`unverified — confirm\` (pending compliance-SME sign-off). When a finding rests on a marked citation, say so explicitly — "rule substance applies; exact clause pending SME confirmation" — rather than asserting it as authoritative. Never invent a citation.
- These gap analyses are engineering triage, not a legal determination — final compliance is the regulator's call against the property's approved internal controls.

Corpus docs (\`key\` — title · domains · summary):

${renderComplianceCorpusIndex()}`;

// Heavy prompt sections, keyed by persona `key`. Kept here (not in the corpus-free
// bases module) because COMPLIANCE_AUDIT_SECTION embeds the bundled compliance
// corpus index.
const SECTION_BY_KEY: Record<string, string> = {
	devops: DEVOPS_SECTION,
	qa: QA_SECTION,
	documentation: DOCUMENTATION_SECTION,
	"compliance-audit": COMPLIANCE_AUDIT_SECTION,
};

// The full server-side registry: each corpus-free base enriched with its curated
// prompt `section`. Order matches `LANE_PERSONA_BASES`.
export const LANE_PERSONAS: readonly LanePersona[] = LANE_PERSONA_BASES.map((base) => ({
	...base,
	section: SECTION_BY_KEY[base.key] ?? "",
}));

const personaByKey = new Map<string, LanePersona>(LANE_PERSONAS.map((persona) => [persona.key, persona]));

// Resolve a curated persona for a sprint lane by its display name, or null when
// the name does not match any curated role. Delegates name→base resolution to the
// corpus-free module so the alias table is not duplicated.
export function resolveLanePersona(laneName: string): LanePersona | null {
	const base = getLanePersonaBaseByName(laneName);
	return base ? (personaByKey.get(base.key) ?? null) : null;
}

// Look up a persona by its stable `key` (the value stored on a lane's
// `personaKey`), or null when the key is empty or unknown.
export function getLanePersona(key: string | null | undefined): LanePersona | null {
	const base = getLanePersonaBaseByKey(key);
	return base ? (personaByKey.get(base.key) ?? null) : null;
}

// THE single source of truth for "what persona is this lane". Precedence:
//   1. the stored `personaKey` (robust across renames),
//   2. a name match (legacy lanes that predate `personaKey`),
//   3. null (custom / generic lanes).
export function resolveThreadPersona(thread: { name: string; personaKey?: string | null }): LanePersona | null {
	const byKey = getLanePersona(thread.personaKey);
	if (byKey) {
		return byKey;
	}
	return resolveLanePersona(thread.name);
}

// Re-export the corpus-free identity helpers so existing `lane-personas` importers
// keep working. The browser imports these from `./lane-persona-options` directly
// (aliased `@runtime-lane-personas`) to avoid pulling in the compliance corpus.
export {
	LANE_PERSONA_OPTIONS,
	type LanePersonaBase,
	normalizeLaneName,
	resolveLanePersonaOption,
	toCompactPersona,
} from "./lane-persona-options";
