import { describe, expect, it } from "vitest";
import {
	isCreditLimitError,
	isRateLimitError,
	isSessionLimitMessage,
} from "../../../src/cline-sdk/cline-session-state";

describe("isRateLimitError", () => {
	it.each([
		"429 Too Many Requests",
		"Rate limit exceeded, please retry later",
		"rate_limit_error",
		"anthropic ratelimit hit",
		"too many requests",
		"overloaded_error: the model is overloaded",
		"The model is overloaded. Please try again.",
		"529 overloaded",
		// Claude Code session-limit banner: transient + time-based, so rate_limited.
		"You've hit your session limit · resets 3pm",
	])("detects rate-limit / overload message: %s", (message) => {
		expect(isRateLimitError(message)).toBe(true);
	});

	it("is case-insensitive for the session-limit banner", () => {
		expect(isRateLimitError("YOU'VE HIT YOUR SESSION LIMIT · RESETS 3PM")).toBe(true);
	});

	it.each([
		null,
		"",
		"401 unauthorized",
		"Missing API key for provider",
		"500 internal server error",
		"model stream failed",
		"402 Insufficient balance. Your Cline Credits balance is $0.00",
	])("does not flag non-rate-limit message: %s", (message) => {
		expect(isRateLimitError(message)).toBe(false);
	});

	it("is case-insensitive", () => {
		expect(isRateLimitError("RATE LIMIT EXCEEDED")).toBe(true);
		expect(isRateLimitError("OverLoaded")).toBe(true);
	});
});

describe("isCreditLimitError vs isRateLimitError precedence", () => {
	it("classifies a pure credit-limit error as credit, not rate limit", () => {
		const message = "402 Insufficient balance. Your Cline Credits balance is $0.00";
		expect(isCreditLimitError(message)).toBe(true);
		expect(isRateLimitError(message)).toBe(false);
	});

	it("classifies the session-limit banner as rate limit, NOT credit limit", () => {
		// A session limit resets on its own (transient), so it must take the
		// continue-indefinitely rate_limited path, not the terminal credit_limit path.
		const message = "You've hit your session limit · resets 3pm";
		expect(isRateLimitError(message)).toBe(true);
		expect(isCreditLimitError(message)).toBe(false);
	});
});

describe("isSessionLimitMessage", () => {
	it.each([
		"You've hit your session limit · resets 3pm",
		"you've hit your session limit",
		"  ⏵ You've hit your session limit · resets 11am  ",
	])("detects the Claude Code session-limit banner: %s", (text) => {
		expect(isSessionLimitMessage(text)).toBe(true);
	});

	it.each([
		null,
		"",
		// Broad rate-limit phrases must NOT trip the narrow terminal scanner — they
		// routinely appear in an agent's own output and are retried internally by the CLI.
		"429 Too Many Requests",
		"rate limit exceeded",
		"the model is overloaded",
		"I added handling for when the API returns a 429 rate limit",
	])("does not flag non-session-limit output: %s", (text) => {
		expect(isSessionLimitMessage(text)).toBe(false);
	});
});
