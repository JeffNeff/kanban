import { LANE_PERSONA_OPTIONS } from "@runtime-lane-personas";
import { BookText, FlaskConical, Server, ShieldCheck, Tag } from "lucide-react";
import { describe, expect, it } from "vitest";

import { personaIcon } from "@/components/persona-icon";

describe("personaIcon", () => {
	it("maps every registered persona icon name to a non-fallback component", () => {
		// The allowlist must cover the registry's canonical icon set; a new persona
		// whose icon is missing here would silently fall back, which this catches.
		expect(LANE_PERSONA_OPTIONS.length).toBeGreaterThan(0);
		for (const option of LANE_PERSONA_OPTIONS) {
			expect(personaIcon(option.icon)).not.toBe(Tag);
		}
	});

	it("resolves the canonical persona icon names to their lucide components", () => {
		expect(personaIcon("Server")).toBe(Server);
		expect(personaIcon("FlaskConical")).toBe(FlaskConical);
		expect(personaIcon("BookText")).toBe(BookText);
		expect(personaIcon("ShieldCheck")).toBe(ShieldCheck);
	});

	it("falls back to a stable icon for unknown or missing names", () => {
		expect(personaIcon("NotARealIcon")).toBe(Tag);
		expect(personaIcon("")).toBe(Tag);
		expect(personaIcon(null)).toBe(Tag);
		expect(personaIcon(undefined)).toBe(Tag);
	});
});
