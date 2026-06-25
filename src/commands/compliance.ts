// `kanban compliance`: read the bundled Nevada-gaming compliance corpus.
//
// The corpus is a snapshot of the a4mr `Documentation/docs/compliance/` gap
// analyses, baked into the CLI bundle (see src/prompts/compliance-corpus.ts).
// The Compliance Audit sprint-lane persona grounds findings in it; this command
// is how an agent (the orchestrator OR a review task agent in its worktree)
// reads a full doc on demand. It is fully self-contained — no runtime server,
// no workspace, no network — so it works from any directory.

import type { Command } from "commander";

import { COMPLIANCE_CORPUS_SOURCE, getComplianceDoc, listComplianceDocs } from "../prompts/compliance-corpus";
import { printJson } from "./runtime-cli";

export function registerComplianceCommand(program: Command): void {
	const compliance = program
		.command("compliance")
		.description("Read the bundled Nevada-gaming compliance corpus (read-only).");

	compliance
		.command("list")
		.description("List the compliance corpus docs (key, title, domains, summary) as JSON.")
		.action(() => {
			printJson({ ok: true, source: COMPLIANCE_CORPUS_SOURCE, docs: listComplianceDocs() });
		});

	compliance
		.command("show")
		.description("Print one compliance doc by key. Raw markdown by default; --json wraps it.")
		.requiredOption("--doc <key>", "Corpus doc key, e.g. slot-monitoring (see `compliance list`).")
		.option("--json", "Emit { key, title, source, markdown } JSON instead of raw markdown.")
		.action((options: { doc: string; json?: boolean }) => {
			const doc = getComplianceDoc(options.doc);
			if (!doc) {
				const keys = listComplianceDocs()
					.map((entry) => entry.key)
					.join(", ");
				printJson({ ok: false, error: `Unknown compliance doc "${options.doc}". Available keys: ${keys}.` });
				process.exitCode = 1;
				return;
			}
			if (options.json) {
				printJson({ ok: true, key: doc.key, title: doc.title, source: doc.source, markdown: doc.markdown });
				return;
			}
			process.stdout.write(doc.markdown.endsWith("\n") ? doc.markdown : `${doc.markdown}\n`);
		});
}
