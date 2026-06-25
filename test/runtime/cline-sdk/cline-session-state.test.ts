import { describe, expect, it } from "vitest";
import { isCreditLimitError, isRateLimitError } from "../../../src/cline-sdk/cline-session-state";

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
	])("detects rate-limit / overload message: %s", (message) => {
		expect(isRateLimitError(message)).toBe(true);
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
});
