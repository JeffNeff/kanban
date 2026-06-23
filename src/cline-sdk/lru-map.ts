// Minimal insertion-ordered LRU map.
// Used to bound how many finished tasks' hydrated chat transcripts the message
// repository keeps resident in the server heap. A plain Map already preserves
// insertion order, so "least recently used" is just the first key; reads and
// writes re-insert the touched key to move it to the most-recent position.
export class LruMap<K, V> {
	private readonly store = new Map<K, V>();

	constructor(private readonly maxEntries: number) {
		if (!Number.isInteger(maxEntries) || maxEntries <= 0) {
			throw new Error(`LruMap maxEntries must be a positive integer, received ${maxEntries}.`);
		}
	}

	get size(): number {
		return this.store.size;
	}

	has(key: K): boolean {
		return this.store.has(key);
	}

	get(key: K): V | undefined {
		const value = this.store.get(key);
		if (value === undefined || !this.store.has(key)) {
			return value;
		}
		// Touch: move to the most-recently-used position.
		this.store.delete(key);
		this.store.set(key, value);
		return value;
	}

	set(key: K, value: V): void {
		if (this.store.has(key)) {
			this.store.delete(key);
		}
		this.store.set(key, value);
		while (this.store.size > this.maxEntries) {
			const oldestKey = this.store.keys().next().value;
			if (oldestKey === undefined) {
				break;
			}
			this.store.delete(oldestKey);
		}
	}

	delete(key: K): boolean {
		return this.store.delete(key);
	}

	clear(): void {
		this.store.clear();
	}
}
