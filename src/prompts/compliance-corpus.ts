// Typed accessor for the bundled Nevada-gaming compliance corpus.
//
// The corpus is a snapshot of the a4mr `Documentation/docs/compliance/` gap
// analyses (regenerate with `scripts/sync-compliance-corpus.mjs`). It is imported
// as a JSON module so esbuild inlines it into the single CLI bundle — no loose
// asset files, no runtime filesystem read, available regardless of which project
// Kanban runs in.
//
// The full corpus is ~180KB, far too large to inject into a system prompt. So the
// "Compliance Audit" lane persona injects only the COMPACT INDEX
// (`renderComplianceCorpusIndex`); the agent reads a full doc on demand via the
// `kanban compliance show --doc <key>` command, which is backed by
// `getComplianceDoc`.

import corpus from "./compliance-corpus.json" with { type: "json" };

export interface ComplianceDoc {
	/** Stable doc key, e.g. "slot-monitoring" — the `--doc` argument. */
	key: string;
	/** First-heading title of the source document. */
	title: string;
	/** Regulated domains this doc covers, used to route a diff to the right doc. */
	domains: string[];
	/** One-line description shown in the index. */
	summary: string;
	/** Provenance, e.g. "a4mr:Documentation/docs/compliance/<file>". */
	source: string;
	/** Full markdown body. */
	markdown: string;
}

export interface ComplianceCorpusSource {
	repo: string;
	ref: string;
	commit: string;
	dir: string;
}

interface ComplianceCorpusData {
	source: ComplianceCorpusSource;
	docs: ComplianceDoc[];
}

const data = corpus as unknown as ComplianceCorpusData;

export const COMPLIANCE_CORPUS_SOURCE: ComplianceCorpusSource = data.source;
export const COMPLIANCE_CORPUS: readonly ComplianceDoc[] = data.docs;

export type ComplianceDocIndexEntry = Omit<ComplianceDoc, "markdown">;

const byKey = new Map<string, ComplianceDoc>(data.docs.map((doc) => [doc.key.toLowerCase(), doc]));

// Lightweight index (no markdown bodies) for `kanban compliance list` and for
// callers that only need to enumerate the corpus.
export function listComplianceDocs(): ComplianceDocIndexEntry[] {
	return data.docs.map(({ markdown: _markdown, ...entry }) => entry);
}

// Resolve a single doc by key (case-insensitive), or null when unknown.
export function getComplianceDoc(key: string): ComplianceDoc | null {
	return byKey.get(key.trim().toLowerCase()) ?? null;
}

// Compact markdown index injected into the Compliance Audit persona: one block
// per doc (key, title, domains, summary). Deliberately omits the bodies so the
// prompt stays small; the agent pulls a full doc with `compliance show`.
export function renderComplianceCorpusIndex(): string {
	return data.docs
		.map((doc) => {
			return [`- \`${doc.key}\` — ${doc.title}`, `  domains: ${doc.domains.join(", ")}`, `  ${doc.summary}`].join(
				"\n",
			);
		})
		.join("\n");
}
