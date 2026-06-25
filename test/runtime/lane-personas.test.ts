import { describe, expect, it } from "vitest";

import { LANE_PERSONAS, normalizeLaneName, resolveLanePersona } from "../../src/prompts/lane-personas";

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
