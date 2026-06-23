import { describe, expect, it } from "vitest";

import { LruMap } from "../../../src/cline-sdk/lru-map";

describe("LruMap", () => {
	it("evicts the least-recently-used entry once capacity is exceeded", () => {
		const map = new LruMap<string, number>(2);
		map.set("a", 1);
		map.set("b", 2);
		map.set("c", 3);

		expect(map.has("a")).toBe(false);
		expect(map.get("b")).toBe(2);
		expect(map.get("c")).toBe(3);
		expect(map.size).toBe(2);
	});

	it("treats a read as a use, protecting the touched key from eviction", () => {
		const map = new LruMap<string, number>(2);
		map.set("a", 1);
		map.set("b", 2);
		// Touch "a" so "b" becomes the least-recently-used entry.
		expect(map.get("a")).toBe(1);
		map.set("c", 3);

		expect(map.has("a")).toBe(true);
		expect(map.has("b")).toBe(false);
		expect(map.has("c")).toBe(true);
	});

	it("refreshes recency when an existing key is re-set", () => {
		const map = new LruMap<string, number>(2);
		map.set("a", 1);
		map.set("b", 2);
		map.set("a", 11);
		map.set("c", 3);

		expect(map.get("a")).toBe(11);
		expect(map.has("b")).toBe(false);
		expect(map.has("c")).toBe(true);
	});

	it("supports deletion and rejects a non-positive capacity", () => {
		const map = new LruMap<string, number>(2);
		map.set("a", 1);
		expect(map.delete("a")).toBe(true);
		expect(map.has("a")).toBe(false);
		expect(() => new LruMap<string, number>(0)).toThrow();
	});
});
