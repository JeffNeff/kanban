import { describe, expect, it, vi } from "vitest";

import { memoizeAsyncWithTtl } from "../../src/workspace/async-ttl-cache";

describe("memoizeAsyncWithTtl", () => {
	it("shares one in-flight call for concurrent identical keys", async () => {
		let calls = 0;
		const fn = vi.fn(async (key: string) => {
			calls += 1;
			return `${key}:${calls}`;
		});
		const memoized = memoizeAsyncWithTtl(fn, 1000);

		const [a, b] = await Promise.all([memoized("repo"), memoized("repo")]);

		expect(a).toBe("repo:1");
		expect(b).toBe("repo:1");
		expect(fn).toHaveBeenCalledTimes(1);
	});

	it("reuses the cached result within the TTL and refreshes after it", async () => {
		vi.useFakeTimers();
		try {
			let calls = 0;
			const fn = vi.fn(async (key: string) => {
				calls += 1;
				return `${key}:${calls}`;
			});
			const memoized = memoizeAsyncWithTtl(fn, 1000);

			expect(await memoized("repo")).toBe("repo:1");
			vi.advanceTimersByTime(999);
			expect(await memoized("repo")).toBe("repo:1");
			expect(fn).toHaveBeenCalledTimes(1);

			vi.advanceTimersByTime(2);
			expect(await memoized("repo")).toBe("repo:2");
			expect(fn).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it("keys cache entries independently", async () => {
		const fn = vi.fn(async (key: string) => key.toUpperCase());
		const memoized = memoizeAsyncWithTtl(fn, 1000);

		expect(await memoized("a")).toBe("A");
		expect(await memoized("b")).toBe("B");
		expect(fn).toHaveBeenCalledTimes(2);
	});

	it("does not cache rejections so the next call retries", async () => {
		let attempt = 0;
		const fn = vi.fn(async () => {
			attempt += 1;
			if (attempt === 1) {
				throw new Error("first fails");
			}
			return "ok";
		});
		const memoized = memoizeAsyncWithTtl(fn, 1000);

		await expect(memoized("repo")).rejects.toThrow("first fails");
		expect(await memoized("repo")).toBe("ok");
		expect(fn).toHaveBeenCalledTimes(2);
	});
});
