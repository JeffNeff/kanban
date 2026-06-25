// Snapshot the a4mr Nevada-gaming compliance corpus into a bundled JSON module.
//
// The "Compliance Audit" sprint-lane persona grounds its findings in this corpus
// (see src/prompts/lane-personas.ts + src/prompts/compliance-corpus.ts). The docs
// live in the a4mr repo; we bake a snapshot into the Kanban deployment so the
// corpus is available to the agent regardless of which project Kanban runs in.
//
// We embed via a JSON module (not raw .md files) because the CLI is shipped as a
// single esbuild bundle (`packages: "bundle"`) that does NOT copy loose assets
// into dist — a JSON import is inlined into the bundle and needs no runtime fs.
//
// Usage:
//   node scripts/sync-compliance-corpus.mjs [--repo <path>] [--ref <git-ref>]
// Defaults: --repo ~/a4mr  --ref origin/feature/loyalty-ple-v1
//
// Re-run this when the upstream corpus changes, then commit the regenerated
// src/prompts/compliance-corpus.json.

import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
function flag(name, fallback) {
	const i = args.indexOf(name);
	return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const repo = flag("--repo", join(homedir(), "a4mr"));
const ref = flag("--ref", "origin/feature/loyalty-ple-v1");
const dir = "Documentation/docs/compliance";

// Curated metadata. `markdown` is filled from the repo; everything else is the
// stable index surface injected into prompts and exposed by `kanban compliance`.
const DOCS = [
	{
		key: "nevada",
		file: "nevada-gap-analysis.md",
		domains: ["index", "nevada", "ngcb", "overview"],
		summary:
			"Overarching index of the NGCB gap analysis: the gate list, scope, and cross-references to every domain doc. Start here.",
	},
	{
		key: "slot-monitoring",
		file: "slot-monitoring-gap-analysis.md",
		domains: ["slot-monitoring", "metering", "coin-in", "egm", "online-slot-system", "sas"],
		summary:
			"On-line slot-monitoring system: EGM metering / coin-in capture, SAS data integrity, and required slot-system reporting.",
	},
	{
		key: "tito-kiosk",
		file: "tito-kiosk-gap-analysis.md",
		domains: ["tito", "vouchers", "cashless", "kiosk", "eft", "aft", "daily-limits"],
		summary:
			"TITO / voucher and cashless-kiosk controls: voucher issuance/redemption, EFT/AFT credit transfers, daily limits, and reconciliation.",
	},
	{
		key: "progressives-djt",
		file: "progressives-djt-gap-analysis.md",
		domains: ["progressives", "jackpots", "djt", "handpay"],
		summary:
			"Progressive jackpots and DJT: meter integrity, increment/reset accounting, and jackpot/handpay recording.",
	},
	{
		key: "accounting",
		file: "accounting-gap-analysis.md",
		domains: ["cage", "accounting", "financial-reporting", "revenue-audit"],
		summary:
			"Cage/accounting and financial-reporting controls: CAGE accountability, revenue reconciliation, and statistical reporting gaps.",
	},
	{
		key: "event-logging",
		file: "event-logging-gap-analysis.md",
		domains: ["significant-events", "error-logging", "device-status", "audit-trail"],
		summary:
			"Significant-event, error, and device-status logging: which events must be recorded, retained, and made tamper-evident.",
	},
	{
		key: "it-security",
		file: "it-security-gap-analysis.md",
		domains: ["it-security", "rbac", "access-control", "audit", "surveillance", "mics"],
		summary:
			"IT-security / MICS controls: RBAC and least-privilege, access/audit logging, and surveillance/recordkeeping obligations.",
	},
	{
		key: "verify-scope-gates",
		file: "verify-scope-gates.md",
		domains: ["scope-gates", "pin-security", "encryption", "data-residency", "verification"],
		summary:
			"Read-only verification of the five scope-gating facts (plaintext PIN, cleartext comms, debit-instrument EFT, data residency, txn-id device designation) that size compliance scope.",
	},
];

function git(...gitArgs) {
	return execFileSync("git", ["-C", repo, ...gitArgs], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

const commit = git("rev-parse", "--short", ref).trim();

function firstHeading(markdown) {
	const line = markdown.split("\n").find((l) => l.startsWith("# "));
	return line ? line.slice(2).trim() : "";
}

const docs = DOCS.map((meta) => {
	const path = `${dir}/${meta.file}`;
	const markdown = git("show", `${ref}:${path}`);
	return {
		key: meta.key,
		title: firstHeading(markdown),
		domains: meta.domains,
		summary: meta.summary,
		source: `a4mr:${path}`,
		markdown,
	};
});

const payload = {
	source: { repo: "a4mr", ref, commit, dir },
	docs,
};

const outPath = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "prompts", "compliance-corpus.json");
writeFileSync(outPath, `${JSON.stringify(payload, null, "\t")}\n`);
const bytes = docs.reduce((n, d) => n + d.markdown.length, 0);
console.log(`compliance corpus: ${docs.length} docs (${bytes} md bytes) from ${repo}@${commit} -> ${outPath}`);
