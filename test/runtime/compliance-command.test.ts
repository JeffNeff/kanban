import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";

import { registerComplianceCommand } from "../../src/commands/compliance";

// Drive the registered `kanban compliance` command end-to-end through commander,
// capturing stdout and the process exit code the action sets.
async function runCompliance(args: string[]): Promise<{ stdout: string; exitCode: number | undefined }> {
	const program = new Command();
	program.exitOverride();
	registerComplianceCommand(program);

	let stdout = "";
	const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
		stdout += typeof chunk === "string" ? chunk : chunk.toString();
		return true;
	});
	process.exitCode = undefined;
	try {
		await program.parseAsync(["compliance", ...args], { from: "user" });
	} finally {
		writeSpy.mockRestore();
	}
	return { stdout, exitCode: process.exitCode };
}

afterEach(() => {
	process.exitCode = undefined;
});

describe("kanban compliance command", () => {
	it("list returns the corpus index as JSON without markdown bodies", async () => {
		const { stdout, exitCode } = await runCompliance(["list"]);
		const payload = JSON.parse(stdout);
		expect(exitCode).toBeUndefined();
		expect(payload.ok).toBe(true);
		expect(payload.source.repo).toBe("a4mr");
		expect(payload.docs.length).toBeGreaterThanOrEqual(8);
		expect(payload.docs[0]).not.toHaveProperty("markdown");
		expect(payload.docs.map((d: { key: string }) => d.key)).toContain("slot-monitoring");
	});

	it("show prints raw markdown for a known doc", async () => {
		const { stdout, exitCode } = await runCompliance(["show", "--doc", "slot-monitoring"]);
		expect(exitCode).toBeUndefined();
		expect(stdout).toContain("# Nevada Gaming Compliance");
		expect(stdout.endsWith("\n")).toBe(true);
	});

	it("show --json wraps the doc as structured output", async () => {
		const { stdout } = await runCompliance(["show", "--doc", "nevada", "--json"]);
		const payload = JSON.parse(stdout);
		expect(payload.ok).toBe(true);
		expect(payload.key).toBe("nevada");
		expect(payload.markdown).toContain("#");
	});

	it("show fails with a non-zero exit and the available keys for an unknown doc", async () => {
		const { stdout, exitCode } = await runCompliance(["show", "--doc", "bogus"]);
		const payload = JSON.parse(stdout);
		expect(exitCode).toBe(1);
		expect(payload.ok).toBe(false);
		expect(payload.error).toContain("bogus");
		expect(payload.error).toContain("slot-monitoring");
	});
});
