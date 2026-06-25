import { describe, expect, it } from "vitest";

import {
	getLanePersona,
	LANE_PERSONA_OPTIONS,
	LANE_PERSONAS,
	normalizeLaneName,
	resolveLanePersona,
	resolveThreadPersona,
	toCompactPersona,
} from "../../src/prompts/lane-personas";

describe("normalizeLaneName", () => {
	it("lowercases and strips non-alphanumeric characters", () => {
		expect(normalizeLaneName("Dev Ops")).toBe("devops");
		expect(normalizeLaneName("CI/CD")).toBe("cicd");
		expect(normalizeLaneName("Q/A")).toBe("qa");
		expect(normalizeLaneName("  Compliance  Audit ")).toBe("complianceaudit");
	});

	it("returns an empty string for names with no alphanumerics", () => {
		expect(normalizeLaneName("  ///  ")).toBe("");
	});
});

describe("resolveLanePersona", () => {
	it("matches the four curated roles by their canonical names", () => {
		expect(resolveLanePersona("DevOps")?.key).toBe("devops");
		expect(resolveLanePersona("QA")?.key).toBe("qa");
		expect(resolveLanePersona("Documentation")?.key).toBe("documentation");
		expect(resolveLanePersona("Compliance Audit")?.key).toBe("compliance-audit");
	});

	it("matches case-insensitively and ignores spacing and punctuation", () => {
		expect(resolveLanePersona("dev ops")?.key).toBe("devops");
		expect(resolveLanePersona("q/a")?.key).toBe("qa");
		expect(resolveLanePersona("DOCS")?.key).toBe("documentation");
		expect(resolveLanePersona("compliance & audit")?.key).toBe("compliance-audit");
	});

	it("matches curated aliases for each role", () => {
		expect(resolveLanePersona("Infrastructure")?.key).toBe("devops");
		expect(resolveLanePersona("Quality Assurance")?.key).toBe("qa");
		expect(resolveLanePersona("Technical Writing")?.key).toBe("documentation");
		expect(resolveLanePersona("Security")?.key).toBe("compliance-audit");
	});

	it("returns null for generic or unknown lane names", () => {
		expect(resolveLanePersona("Sprint 1")).toBeNull();
		expect(resolveLanePersona("Sprint 2")).toBeNull();
		expect(resolveLanePersona("Review / Merge")).toBeNull();
		expect(resolveLanePersona("Frontend")).toBeNull();
		expect(resolveLanePersona("")).toBeNull();
	});

	it("exposes a distinct title and section for every persona", () => {
		const keys = LANE_PERSONAS.map((persona) => persona.key);
		expect(new Set(keys).size).toBe(keys.length);
		for (const persona of LANE_PERSONAS) {
			expect(persona.title.length).toBeGreaterThan(0);
			expect(persona.section).toContain("# Lane Specialty:");
		}
	});

	it("grounds the Compliance Audit persona in the bundled compliance corpus", () => {
		const persona = resolveLanePersona("Compliance Audit");
		expect(persona?.key).toBe("compliance-audit");
		const section = persona?.section ?? "";
		// Grounding discipline + how to read full docs on demand.
		expect(section).toContain("Compliance corpus");
		expect(section).toContain("compliance show --doc <key>");
		expect(section).toContain("unverified — confirm");
		// The injected index names corpus doc keys.
		expect(section).toContain("`slot-monitoring`");
		expect(section).toContain("`nevada`");
	});

	it("does not map the same alias to two personas", () => {
		const seen = new Map<string, string>();
		for (const persona of LANE_PERSONAS) {
			for (const alias of persona.aliases) {
				expect(seen.has(alias)).toBe(false);
				seen.set(alias, persona.key);
			}
		}
	});
});

describe("LanePersona enriched UI/identity fields", () => {
	it("fills the canonical icon, color token, and seed hex for every persona", () => {
		const byKey = new Map(LANE_PERSONAS.map((persona) => [persona.key, persona]));
		// Canonical icon set + the exact seed colors so existing boards render identically.
		expect(byKey.get("devops")).toMatchObject({ icon: "Server", colorToken: "status-blue", color: "#4C9AFF" });
		expect(byKey.get("qa")).toMatchObject({ icon: "FlaskConical", colorToken: "status-green", color: "#3FB950" });
		expect(byKey.get("documentation")).toMatchObject({
			icon: "BookText",
			colorToken: "status-purple",
			color: "#A371F7",
		});
		expect(byKey.get("compliance-audit")).toMatchObject({
			icon: "ShieldCheck",
			colorToken: "status-orange",
			color: "#D29922",
		});
	});

	it("gives every persona a short tagline and a summary distinct from its section", () => {
		for (const persona of LANE_PERSONAS) {
			expect(persona.tagline.length).toBeGreaterThan(0);
			expect(persona.tagline.length).toBeLessThanOrEqual(60);
			expect(persona.summary.length).toBeGreaterThan(0);
			expect(persona.summary).not.toBe(persona.section);
		}
	});
});

describe("getLanePersona", () => {
	it("looks up a persona by its stored key", () => {
		expect(getLanePersona("qa")?.title).toBe("QA & Test Engineering");
		expect(getLanePersona("compliance-audit")?.key).toBe("compliance-audit");
	});

	it("returns null for an unknown, empty, or nullish key", () => {
		expect(getLanePersona("nope")).toBeNull();
		expect(getLanePersona("")).toBeNull();
		expect(getLanePersona(null)).toBeNull();
		expect(getLanePersona(undefined)).toBeNull();
		// A display name is not a key — keys are looked up exactly.
		expect(getLanePersona("QA")).toBeNull();
	});
});

describe("resolveThreadPersona — precedence", () => {
	it("prefers an explicit personaKey over the lane name", () => {
		// Renamed lane whose name no longer matches, but the stored key still resolves.
		expect(resolveThreadPersona({ name: "Hardening Crew", personaKey: "qa" })?.key).toBe("qa");
		// An explicit key wins even when the name would match a DIFFERENT persona.
		expect(resolveThreadPersona({ name: "DevOps", personaKey: "qa" })?.key).toBe("qa");
	});

	it("falls back to a name match when no key is set", () => {
		expect(resolveThreadPersona({ name: "DevOps" })?.key).toBe("devops");
		expect(resolveThreadPersona({ name: "Documentation", personaKey: undefined })?.key).toBe("documentation");
	});

	it("falls back to the name when the key is unknown", () => {
		expect(resolveThreadPersona({ name: "Compliance Audit", personaKey: "bogus" })?.key).toBe("compliance-audit");
	});

	it("returns null when neither the key nor the name resolves", () => {
		expect(resolveThreadPersona({ name: "Sprint 1" })).toBeNull();
		expect(resolveThreadPersona({ name: "Sprint 1", personaKey: "bogus" })).toBeNull();
	});
});

describe("toCompactPersona / LANE_PERSONA_OPTIONS", () => {
	it("projects the registry down to the compact wire shape (no section)", () => {
		const qa = getLanePersona("qa");
		if (!qa) {
			throw new Error("Expected the qa persona to resolve.");
		}
		const compact = toCompactPersona(qa);
		expect(compact).toEqual({
			key: "qa",
			title: "QA & Test Engineering",
			tagline: "Verification-first: repro, cover, regress.",
			icon: "FlaskConical",
			colorToken: "status-green",
			color: "#3FB950",
		});
		expect("section" in compact).toBe(false);
	});

	it("offers one corpus-free compact option per persona", () => {
		expect(LANE_PERSONA_OPTIONS.map((option) => option.key)).toEqual(LANE_PERSONAS.map((persona) => persona.key));
		for (const option of LANE_PERSONA_OPTIONS) {
			expect("section" in option).toBe(false);
		}
	});
});
