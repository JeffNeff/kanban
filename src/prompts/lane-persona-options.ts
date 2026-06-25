// Corpus-free persona metadata — the browser-safe half of the lane-persona
// registry. Everything here is plain data and small pure helpers; crucially it
// does NOT import the curated prompt `section`s (which pull in the ~180KB bundled
// compliance corpus). The full server-side registry (`./lane-personas.ts`) layers
// the `section`s on top of these bases.
//
// The web-ui imports this module (aliased `@runtime-lane-personas`) for the
// lane-creation picker and the live rename chip, so it must stay corpus-free —
// never add an import that reaches the compliance corpus here.

import type { CompactLanePersona } from "../core/api-contract";

// The corpus-free fields of a curated lane persona: identity, compact UI bits, and
// the name aliases used for resolution. The full `LanePersona` extends this with
// the heavy prompt `section`.
export interface LanePersonaBase {
	/** Stable identifier for the persona. */
	key: string;
	/** Human-readable specialty label, used in headings and voice identities. */
	title: string;
	/** Short tagline (≤ ~60 chars) for compact UI surfaces (badges, tabs). */
	tagline: string;
	/**
	 * One-to-two sentence elevator summary of the specialty, distinct from the long
	 * `section`. Used for richer-but-still-compact identity text (e.g. voice).
	 */
	summary: string;
	/** Lucide icon NAME (e.g. "Server"); mapped to a component in the web-ui. */
	icon: string;
	/** Design-token name (e.g. "status-blue") for theme-aware styling. */
	colorToken: string;
	/** Hex color matching the seed lane color, so existing boards render identically. */
	color: string;
	/** Normalized lane-name aliases (see `normalizeLaneName`) that resolve here. */
	aliases: readonly string[];
}

export const LANE_PERSONA_BASES: readonly LanePersonaBase[] = [
	{
		key: "devops",
		title: "DevOps & Infrastructure",
		tagline: "Infra-as-code, CI/CD, safe rollout.",
		summary:
			"Owns infrastructure, CI/CD, builds, deploys, and observability — declarative, reproducible, rollback-aware changes.",
		icon: "Server",
		colorToken: "status-blue",
		color: "#4C9AFF",
		aliases: [
			"devops",
			"devsecops",
			"infra",
			"infrastructure",
			"cicd",
			"platform",
			"sre",
			"releaseengineering",
			"deployment",
			"ops",
			"operations",
		],
	},
	{
		key: "qa",
		title: "QA & Test Engineering",
		tagline: "Verification-first: repro, cover, regress.",
		summary:
			"Owns test coverage and quality verification — reproduce bugs deterministically, cover the unhappy paths, keep the suite green.",
		icon: "FlaskConical",
		colorToken: "status-green",
		color: "#3FB950",
		aliases: ["qa", "qualityassurance", "quality", "testing", "test", "tests", "testengineering"],
	},
	{
		key: "documentation",
		title: "Documentation & Technical Writing",
		tagline: "Docs in lockstep with the code.",
		summary:
			"Owns docs, READMEs, API references, and guides — verified, example-driven, and kept in lockstep with the code.",
		icon: "BookText",
		colorToken: "status-purple",
		color: "#A371F7",
		aliases: ["documentation", "docs", "doc", "technicalwriting", "techwriting", "writing"],
	},
	{
		key: "compliance-audit",
		title: "Compliance & Security Audit",
		tagline: "Evidence-backed security & compliance.",
		summary:
			"Owns security review and regulatory/license compliance — every finding backed by file:line evidence, severity, and remediation.",
		icon: "ShieldCheck",
		colorToken: "status-orange",
		color: "#D29922",
		aliases: [
			"complianceaudit",
			"compliance",
			"audit",
			"securityaudit",
			"securitycompliance",
			"compliancesecurity",
			"securityandcompliance",
			"security",
			"governance",
		],
	},
];

// Lowercase and strip every non-alphanumeric character so cosmetic variations in
// a lane name ("Dev Ops", "DevOps", "CI/CD", "Q/A") collapse to a single key.
export function normalizeLaneName(name: string): string {
	return name.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

const baseByAlias = new Map<string, LanePersonaBase>();
for (const persona of LANE_PERSONA_BASES) {
	for (const alias of persona.aliases) {
		baseByAlias.set(alias, persona);
	}
}

const baseByKey = new Map<string, LanePersonaBase>(LANE_PERSONA_BASES.map((persona) => [persona.key, persona]));

// Project a persona (full or base) down to the browser-safe compact wire shape
// (no `section`, no compliance corpus). The wire schema lives in api-contract.
export function toCompactPersona(persona: LanePersonaBase): CompactLanePersona {
	return {
		key: persona.key,
		title: persona.title,
		tagline: persona.tagline,
		icon: persona.icon,
		colorToken: persona.colorToken,
		color: persona.color,
	};
}

// Compact persona options for the lane-creation picker. Corpus-free by
// construction (it carries no `section`), so the browser can import it directly.
export const LANE_PERSONA_OPTIONS: readonly CompactLanePersona[] = LANE_PERSONA_BASES.map(toCompactPersona);

// Resolve a compact persona by lane display name (alias match), or null. The
// corpus-free counterpart to the server's `resolveLanePersona`; used by the web-ui
// rename input to preview the persona a typed name would bind to.
export function resolveLanePersonaOption(laneName: string): CompactLanePersona | null {
	const normalized = normalizeLaneName(laneName);
	if (!normalized) {
		return null;
	}
	const base = baseByAlias.get(normalized);
	return base ? toCompactPersona(base) : null;
}

// Internal lookups shared with the full registry so resolution logic is not
// duplicated. Not part of the public web-ui surface.
export function getLanePersonaBaseByKey(key: string | null | undefined): LanePersonaBase | null {
	if (!key) {
		return null;
	}
	return baseByKey.get(key) ?? null;
}

export function getLanePersonaBaseByName(laneName: string): LanePersonaBase | null {
	const normalized = normalizeLaneName(laneName);
	if (!normalized) {
		return null;
	}
	return baseByAlias.get(normalized) ?? null;
}
