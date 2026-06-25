import { describe, expect, it } from "vitest";

import {
	COMPLIANCE_CORPUS,
	COMPLIANCE_CORPUS_SOURCE,
	getComplianceDoc,
	listComplianceDocs,
	renderComplianceCorpusIndex,
} from "../../src/prompts/compliance-corpus";

describe("compliance corpus", () => {
	it("bundles the a4mr Nevada-gaming gap-analysis docs with full markdown", () => {
		expect(COMPLIANCE_CORPUS.length).toBeGreaterThanOrEqual(8);
		expect(COMPLIANCE_CORPUS_SOURCE.repo).toBe("a4mr");
		for (const doc of COMPLIANCE_CORPUS) {
			expect(doc.key).toMatch(/^[a-z0-9-]+$/);
			expect(doc.title.length).toBeGreaterThan(0);
			expect(doc.domains.length).toBeGreaterThan(0);
			expect(doc.summary.length).toBeGreaterThan(0);
			expect(doc.source).toContain("Documentation/docs/compliance/");
			expect(doc.markdown).toContain("#");
		}
	});

	it("includes the well-known domain docs", () => {
		const keys = COMPLIANCE_CORPUS.map((doc) => doc.key);
		expect(keys).toEqual(
			expect.arrayContaining([
				"nevada",
				"slot-monitoring",
				"tito-kiosk",
				"progressives-djt",
				"accounting",
				"event-logging",
				"it-security",
				"verify-scope-gates",
			]),
		);
	});

	it("getComplianceDoc resolves a doc case-insensitively and returns its body", () => {
		const doc = getComplianceDoc("Slot-Monitoring");
		expect(doc?.key).toBe("slot-monitoring");
		expect(doc?.markdown).toContain("Slot");
		expect(doc?.markdown.length).toBeGreaterThan(1000);
	});

	it("getComplianceDoc returns null for an unknown key", () => {
		expect(getComplianceDoc("does-not-exist")).toBeNull();
		expect(getComplianceDoc("")).toBeNull();
	});

	it("listComplianceDocs omits the heavy markdown bodies", () => {
		const list = listComplianceDocs();
		expect(list).toHaveLength(COMPLIANCE_CORPUS.length);
		for (const entry of list) {
			expect(entry).not.toHaveProperty("markdown");
			expect(entry.key.length).toBeGreaterThan(0);
		}
	});

	it("renderComplianceCorpusIndex is compact and lists every doc by key + domains", () => {
		const index = renderComplianceCorpusIndex();
		for (const doc of COMPLIANCE_CORPUS) {
			expect(index).toContain(`\`${doc.key}\``);
			expect(index).toContain(doc.title);
		}
		// Compact: the index must be a tiny fraction of the full corpus.
		const corpusBytes = COMPLIANCE_CORPUS.reduce((n, doc) => n + doc.markdown.length, 0);
		expect(index.length).toBeLessThan(corpusBytes / 10);
		expect(index).not.toContain("file:line"); // no full bodies leaked into the index
	});
});
