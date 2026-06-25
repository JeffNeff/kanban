import { describe, expect, it } from "vitest";

import {
	renderAppendSystemPrompt,
	resolveAppendSystemPromptCommandPrefix,
	resolveHomeAgentAppendSystemPrompt,
} from "../../src/prompts/append-system-prompt";

describe("resolveAppendSystemPromptCommandPrefix", () => {
	it("returns npx prefix for npx transient installs", () => {
		const prefix = resolveAppendSystemPromptCommandPrefix({
			currentVersion: "0.1.10",
			cwd: "/Users/example/repo",
			argv: ["node", "/Users/example/.npm/_npx/593b71878a7c70f2/node_modules/kanban/dist/cli.js"],
			resolveRealPath: (path) => path,
		});
		expect(prefix).toBe("npx -y kanban");
	});

	it("returns bun x prefix for bun x transient installs", () => {
		const prefix = resolveAppendSystemPromptCommandPrefix({
			currentVersion: "0.1.10",
			cwd: "/Users/example/repo",
			argv: ["node", "/private/tmp/bunx-501-kanban@1.0.0/node_modules/kanban/dist/cli.js"],
			resolveRealPath: (path) => path,
		});
		expect(prefix).toBe("bun x kanban");
	});

	it("falls back to the current runnable invocation for local entrypoints", () => {
		const prefix = resolveAppendSystemPromptCommandPrefix({
			currentVersion: "0.1.10",
			cwd: "/Users/example/repo",
			execPath: "/usr/local/bin/node",
			execArgv: [],
			argv: ["node", "/Users/example/repo/dist/cli.js"],
			resolveRealPath: (path) => path,
		});
		expect(prefix).toBe("'/usr/local/bin/node' '/Users/example/repo/dist/cli.js'");
	});

	it("falls back to the current runnable invocation when realpath resolution fails", () => {
		const prefix = resolveAppendSystemPromptCommandPrefix({
			currentVersion: "0.1.10",
			cwd: "/Users/example/repo",
			execPath: "/usr/local/bin/node",
			execArgv: [],
			argv: ["node", "/tmp/missing-kanban-cli.js"],
			resolveRealPath: () => {
				throw new Error("missing");
			},
		});
		expect(prefix).toBe("'/usr/local/bin/node' '/tmp/missing-kanban-cli.js'");
	});
});

describe("renderAppendSystemPrompt", () => {
	it("renders Kanban sidebar guidance and command reference", () => {
		const rendered = renderAppendSystemPrompt("kanban");
		expect(rendered).toContain("Kanban sidebar agent");
		expect(rendered).toContain("kanban task create");
		expect(rendered).toContain("kanban task done");
		expect(rendered).toContain("kanban task delete");
		expect(rendered).toContain("--column backlog|in_progress|review|done");
		expect(rendered).toContain("Provide exactly one of");
		expect(rendered).toContain("task delete --column done");
		expect(rendered).toContain("kanban task link");
		expect(rendered).toContain("If a task command fails because the runtime is unavailable");
		expect(rendered).toContain("If the user asks for GitHub work");
		expect(rendered).toContain("gh issue view");
		expect(rendered).toContain("If the user references Linear");
		expect(rendered).toContain("Current home agent: `unknown`");
		expect(rendered).not.toContain("claude mcp add --transport http --scope user linear https://mcp.linear.app/mcp");
		expect(rendered).not.toContain("codex mcp add linear --url https://mcp.linear.app/mcp");
	});

	it("renders only the active-agent Linear MCP guidance when an agent is provided", () => {
		const rendered = renderAppendSystemPrompt("kanban", {
			agentId: "codex",
		});

		expect(rendered).toContain("Current home agent: `codex`");
		expect(rendered).toContain("codex mcp add linear --url https://mcp.linear.app/mcp");
		expect(rendered).not.toContain("claude mcp add --transport http --scope user linear https://mcp.linear.app/mcp");
		expect(rendered).not.toContain("droid mcp add linear https://mcp.linear.app/mcp --type http");
	});

	it("renders no lane scope section by default", () => {
		const rendered = renderAppendSystemPrompt("kanban");
		expect(rendered).not.toContain("Sprint Lane Scope");
		expect(rendered).not.toContain("Global Review / Merge Scope");
		expect(rendered).not.toContain("Review & Merge Division of Labor");
	});

	it("appends a sprint lane hard-scope section with lane name and task ids", () => {
		const rendered = renderAppendSystemPrompt("kanban", {
			role: "sprint",
			scope: {
				role: "sprint",
				threadId: "sprint-alpha",
				name: "Alpha Sprint",
				taskIds: ["task-1", "task-2"],
			},
		});
		expect(rendered).toContain("Sprint Lane Scope (hard boundary)");
		expect(rendered).toContain('sprint lane "Alpha Sprint"');
		expect(rendered).toContain("--thread-id sprint-alpha");
		expect(rendered).toContain("KANBAN_THREAD_SCOPE");
		expect(rendered).toContain("`task-1`, `task-2`");
		expect(rendered).not.toContain("Global Review / Merge Scope");
	});

	it("tells sprint lane agents to leave reviewing and merging to the Review / Merge agent", () => {
		const rendered = renderAppendSystemPrompt("kanban", {
			role: "sprint",
			scope: {
				role: "sprint",
				threadId: "sprint-alpha",
				name: "Alpha Sprint",
				taskIds: ["task-1"],
			},
		});
		expect(rendered).toContain("Review & Merge Division of Labor");
		expect(rendered).toContain("This board has a global Review / Merge agent.");
		expect(rendered).toContain(
			"Do NOT review, cherry-pick, merge, or push your own finished tasks onto the base branch yourself",
		);
		expect(rendered).toContain("do not review other lanes' work");
	});

	it("renders a sibling-lane roster from scope.siblings with titles and taglines", () => {
		const rendered = renderAppendSystemPrompt("kanban", {
			role: "sprint",
			scope: {
				role: "sprint",
				threadId: "sprint-1",
				name: "Sprint 1",
				taskIds: [],
				siblings: [
					{
						threadId: "sprint-qa",
						name: "Hardening Crew",
						persona: {
							key: "qa",
							title: "QA & Test Engineering",
							tagline: "Verification-first: repro, cover, regress.",
						},
					},
					{ threadId: "sprint-misc", name: "Sprint 5" },
				],
			},
		});
		expect(rendered).toContain("# Sibling Lanes (consult, don't touch)");
		// A persona-bound sibling shows its title + tagline and is consulted by persona key.
		expect(rendered).toContain("Hardening Crew — QA & Test Engineering: Verification-first: repro, cover, regress.");
		expect(rendered).toContain("agent message --thread-id qa");
		// A persona-less sibling degrades to its name for descriptor and consult target.
		expect(rendered).toContain("Sprint 5 — no specialty");
		expect(rendered).toContain("agent message --thread-id Sprint 5");
		// It NEVER leaks the heavy persona section into the roster.
		expect(rendered).not.toContain("# Lane Specialty: QA & Test Engineering");
	});

	it("omits the sibling-lane roster when the lane has no siblings", () => {
		const rendered = renderAppendSystemPrompt("kanban", {
			role: "sprint",
			scope: { role: "sprint", threadId: "sprint-solo", name: "Sprint Solo", taskIds: [] },
		});
		expect(rendered).toContain("Sprint Lane Scope (hard boundary)");
		expect(rendered).not.toContain("# Sibling Lanes");
	});

	it("layers a curated persona section onto a sprint lane whose name matches a role", () => {
		const rendered = renderAppendSystemPrompt("kanban", {
			role: "sprint",
			scope: {
				role: "sprint",
				threadId: "sprint-qa",
				name: "QA",
				taskIds: ["task-1"],
			},
		});
		// The generic sprint scope still renders...
		expect(rendered).toContain("Sprint Lane Scope (hard boundary)");
		expect(rendered).toContain("Review & Merge Division of Labor");
		// ...with the QA persona layered after the division-of-labor block.
		expect(rendered).toContain("# Lane Specialty: QA & Test Engineering");
		expect(rendered).toContain("verification-first");
		// The persona comes after the division-of-labor block, not before it.
		expect(rendered.indexOf("Review & Merge Division of Labor")).toBeLessThan(
			rendered.indexOf("# Lane Specialty: QA & Test Engineering"),
		);
	});

	it.each([
		["DevOps", "# Lane Specialty: DevOps & Infrastructure"],
		["Documentation", "# Lane Specialty: Documentation & Technical Writing"],
		["Compliance Audit", "# Lane Specialty: Compliance & Security Audit"],
	])("renders the curated persona for the %s lane", (name, heading) => {
		const rendered = renderAppendSystemPrompt("kanban", {
			role: "sprint",
			scope: { role: "sprint", threadId: "lane", name, taskIds: [] },
		});
		expect(rendered).toContain(heading);
	});

	it("injects the compliance corpus index and documents the compliance command for a Compliance Audit lane", () => {
		const rendered = renderAppendSystemPrompt("kanban", {
			role: "sprint",
			scope: { role: "sprint", threadId: "lane-ca", name: "Compliance Audit", taskIds: [] },
		});
		// Persona injects the corpus index + grounding discipline.
		expect(rendered).toContain("Compliance corpus");
		expect(rendered).toContain("`slot-monitoring`");
		// The compliance command is documented in the CLI Reference with the prefix.
		expect(rendered).toContain("kanban compliance show --doc <key>");
		expect(rendered).toContain("kanban compliance list");
	});

	it("does not document the compliance command's corpus index for a generic lane", () => {
		const rendered = renderAppendSystemPrompt("kanban", {
			role: "sprint",
			scope: { role: "sprint", threadId: "sprint-1", name: "Sprint 1", taskIds: [] },
		});
		// The CLI Reference still lists the command for every home agent...
		expect(rendered).toContain("kanban compliance list");
		// ...but the heavy corpus index is only injected for the compliance lane.
		expect(rendered).not.toContain("Compliance corpus (ground every finding in it)");
	});

	it("renders no persona section for a generic sprint lane", () => {
		const rendered = renderAppendSystemPrompt("kanban", {
			role: "sprint",
			scope: { role: "sprint", threadId: "sprint-1", name: "Sprint 1", taskIds: [] },
		});
		expect(rendered).toContain("Sprint Lane Scope (hard boundary)");
		expect(rendered).not.toContain("# Lane Specialty:");
	});

	it("does not layer a persona onto the review/merge lane even if named like a role", () => {
		const rendered = renderAppendSystemPrompt("kanban", {
			role: "review_merge",
			scope: { role: "review_merge", threadId: "review-merge", name: "Compliance Audit", taskIds: [] },
		});
		expect(rendered).toContain("Global Review / Merge Scope");
		expect(rendered).not.toContain("# Lane Specialty:");
	});

	it("renders 'none yet' when a sprint lane has no tasks", () => {
		const rendered = renderAppendSystemPrompt("kanban", {
			scope: {
				role: "sprint",
				threadId: "sprint-empty",
				name: "Empty Sprint",
				taskIds: [],
			},
		});
		expect(rendered).toContain("Tasks currently in your lane: none yet.");
	});

	it("appends the global review/merge scope variant", () => {
		const rendered = renderAppendSystemPrompt("kanban", {
			role: "review_merge",
			scope: {
				role: "review_merge",
				threadId: "review-merge",
				name: "Review / Merge",
				taskIds: ["task-9"],
			},
		});
		expect(rendered).toContain("Global Review / Merge Scope");
		expect(rendered).toContain("across ALL sprint lanes");
		expect(rendered).toContain("responsible for REVIEWING finished tasks and MERGING clean work");
		expect(rendered).toContain("Sprint lane agents do NOT review or merge their own completed work");
		expect(rendered).not.toContain("Sprint Lane Scope (hard boundary)");
		expect(rendered).not.toContain("Review & Merge Division of Labor");
	});
});

describe("resolveHomeAgentAppendSystemPrompt", () => {
	it("returns null for non-home task sessions", () => {
		expect(resolveHomeAgentAppendSystemPrompt("task-1")).toBeNull();
	});

	it("returns the appended prompt for current home sidebar sessions", () => {
		const prompt = resolveHomeAgentAppendSystemPrompt("__home_agent__:workspace-1:codex", {
			currentVersion: "0.1.10",
			cwd: "/Users/example/repo",
			execPath: "/usr/local/bin/node",
			execArgv: [],
			argv: ["node", "/Users/example/repo/dist/cli.js"],
			resolveRealPath: (path) => path,
		});
		expect(prompt).toContain("Kanban sidebar agent");
		expect(prompt).toContain("'/usr/local/bin/node' '/Users/example/repo/dist/cli.js' task list");
		expect(prompt).toContain("Current home agent: `codex`");
		expect(prompt).toContain("codex mcp add linear --url https://mcp.linear.app/mcp");
		expect(prompt).not.toContain("claude mcp add --transport http --scope user linear https://mcp.linear.app/mcp");
	});

	it("returns active-agent guidance for droid home sidebar sessions", () => {
		const prompt = resolveHomeAgentAppendSystemPrompt("__home_agent__:workspace-1:droid", {
			currentVersion: "0.1.10",
			cwd: "/Users/example/repo",
			execPath: "/usr/local/bin/node",
			execArgv: [],
			argv: ["node", "/Users/example/repo/dist/cli.js"],
			resolveRealPath: (path) => path,
		});
		expect(prompt).toContain("Current home agent: `droid`");
		expect(prompt).toContain("droid mcp add linear https://mcp.linear.app/mcp --type http");
	});

	it("threads a sprint lane scope into the home sidebar prompt", () => {
		const prompt = resolveHomeAgentAppendSystemPrompt("__home_agent__:workspace-1:sprint-alpha:codex", {
			currentVersion: "0.1.10",
			cwd: "/Users/example/repo",
			execPath: "/usr/local/bin/node",
			execArgv: [],
			argv: ["node", "/Users/example/repo/dist/cli.js"],
			resolveRealPath: (path) => path,
			scope: {
				role: "sprint",
				threadId: "sprint-alpha",
				name: "Alpha Sprint",
				taskIds: ["task-1"],
			},
		});
		expect(prompt).toContain("Sprint Lane Scope (hard boundary)");
		expect(prompt).toContain('sprint lane "Alpha Sprint"');
		expect(prompt).toContain("--thread-id sprint-alpha");
	});

	it("renders today's prompt for a default-thread home session without scope", () => {
		const prompt = resolveHomeAgentAppendSystemPrompt("__home_agent__:workspace-1:sprint-default:codex", {
			currentVersion: "0.1.10",
			cwd: "/Users/example/repo",
			execPath: "/usr/local/bin/node",
			execArgv: [],
			argv: ["node", "/Users/example/repo/dist/cli.js"],
			resolveRealPath: (path) => path,
		});
		expect(prompt).toContain("Kanban sidebar agent");
		expect(prompt).not.toContain("Sprint Lane Scope");
	});

	it("returns active-agent guidance for kiro home sidebar sessions", () => {
		const prompt = resolveHomeAgentAppendSystemPrompt("__home_agent__:workspace-1:kiro", {
			currentVersion: "0.1.10",
			cwd: "/Users/example/repo",
			execPath: "/usr/local/bin/node",
			execArgv: [],
			argv: ["node", "/Users/example/repo/dist/cli.js"],
			resolveRealPath: (path) => path,
		});
		expect(prompt).toContain("Current home agent: `kiro`");
		expect(prompt).toContain("kiro-cli mcp add --name linear --url https://mcp.linear.app/mcp --scope global");
		expect(prompt).not.toContain("--scope user");
	});
});
