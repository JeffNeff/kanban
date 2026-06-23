import { describe, expect, it } from "vitest";

import { AsyncSemaphore } from "../../../src/cline-sdk/async-semaphore";

describe("AsyncSemaphore", () => {
	it("rejects non-positive permit counts", () => {
		expect(() => new AsyncSemaphore(0)).toThrow();
		expect(() => new AsyncSemaphore(-1)).toThrow();
		expect(() => new AsyncSemaphore(1.5)).toThrow();
	});

	it("tryAcquire hands out up to the permit count, then returns null", () => {
		const semaphore = new AsyncSemaphore(2);
		const first = semaphore.tryAcquire();
		const second = semaphore.tryAcquire();
		expect(first).not.toBeNull();
		expect(second).not.toBeNull();
		expect(semaphore.availablePermits).toBe(0);
		expect(semaphore.tryAcquire()).toBeNull();

		first?.();
		expect(semaphore.availablePermits).toBe(1);
	});

	it("queues acquire() calls beyond the limit and resolves them FIFO on release", async () => {
		const semaphore = new AsyncSemaphore(1);
		const order: number[] = [];

		const release1 = await semaphore.acquire();
		expect(semaphore.pendingCount).toBe(0);

		const waiter2 = semaphore.acquire().then((release) => {
			order.push(2);
			return release;
		});
		const waiter3 = semaphore.acquire().then((release) => {
			order.push(3);
			return release;
		});
		// Both are queued behind the single permit.
		await Promise.resolve();
		expect(semaphore.pendingCount).toBe(2);
		expect(order).toEqual([]);

		release1();
		const release2 = await waiter2;
		expect(order).toEqual([2]);
		expect(semaphore.pendingCount).toBe(1);

		release2();
		const release3 = await waiter3;
		expect(order).toEqual([2, 3]);

		release3();
		expect(semaphore.availablePermits).toBe(1);
	});

	it("treats extra release calls as no-ops so permits are never over-counted", async () => {
		const semaphore = new AsyncSemaphore(1);
		const release = await semaphore.acquire();
		release();
		release();
		expect(semaphore.availablePermits).toBe(1);
	});

	it("never exceeds the permit count under concurrent contention", async () => {
		const limit = 3;
		const semaphore = new AsyncSemaphore(limit);
		let active = 0;
		let peak = 0;

		const run = async (): Promise<void> => {
			const release = await semaphore.acquire();
			active += 1;
			peak = Math.max(peak, active);
			await new Promise((resolve) => setTimeout(resolve, 1));
			active -= 1;
			release();
		};

		await Promise.all(Array.from({ length: 20 }, () => run()));
		expect(peak).toBeLessThanOrEqual(limit);
		expect(semaphore.availablePermits).toBe(limit);
		expect(semaphore.pendingCount).toBe(0);
	});
});
