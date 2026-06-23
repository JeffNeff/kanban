// Time-bounded memoization for async, single-string-keyed functions.
//
// Wraps a function so concurrent calls for the same key share one in-flight
// promise and a successful result is reused for `ttlMs`. Rejections are never
// cached: the entry is evicted so the next caller retries. This collapses bursts
// of identical work — e.g. the per-repo ignored-path and turbopack scans that
// otherwise re-run for every task worktree created in a simultaneous burst.

interface AsyncTtlCacheEntry<T> {
	value: Promise<T>;
	expiresAt: number;
}

export function memoizeAsyncWithTtl<T>(fn: (key: string) => Promise<T>, ttlMs: number): (key: string) => Promise<T> {
	const cache = new Map<string, AsyncTtlCacheEntry<T>>();
	return (key: string): Promise<T> => {
		const nowMs = Date.now();
		const existing = cache.get(key);
		if (existing && existing.expiresAt > nowMs) {
			return existing.value;
		}
		const entry: AsyncTtlCacheEntry<T> = {
			expiresAt: nowMs + ttlMs,
			value: fn(key).catch((error: unknown) => {
				// Only evict if this entry is still the cached one, so a newer call's
				// result is never dropped by an older call's failure.
				if (cache.get(key) === entry) {
					cache.delete(key);
				}
				throw error;
			}),
		};
		cache.set(key, entry);
		return entry.value;
	};
}
