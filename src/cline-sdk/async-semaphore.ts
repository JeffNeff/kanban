// Counting semaphore for bounding in-process concurrency.
//
// Used to cap how many Cline task sessions run their initial agent turn at once.
// All native Cline sessions execute in-process in the single runtime server, so an
// unbounded burst of task starts degrades every session simultaneously. A permit is
// held for the duration of a session's initial turn and handed to the next waiter
// (FIFO) on release, so excess starts queue instead of piling on.

export type AsyncSemaphoreReleaser = () => void;

export class AsyncSemaphore {
	private available: number;
	private readonly waiters: Array<() => void> = [];

	constructor(permits: number) {
		if (!Number.isInteger(permits) || permits < 1) {
			throw new Error(`AsyncSemaphore requires a positive integer permit count, received ${permits}.`);
		}
		this.available = permits;
	}

	/** Permits not currently held by an acquirer. */
	get availablePermits(): number {
		return this.available;
	}

	/** Number of acquirers currently waiting for a permit. */
	get pendingCount(): number {
		return this.waiters.length;
	}

	/**
	 * Acquire a permit synchronously if one is free, returning a release function.
	 * Returns null without waiting when all permits are held. The returned releaser
	 * is idempotent.
	 */
	tryAcquire(): AsyncSemaphoreReleaser | null {
		if (this.available > 0) {
			this.available -= 1;
			return this.createReleaser();
		}
		return null;
	}

	/**
	 * Acquire a permit, waiting (FIFO) until one is free. Resolves with a release
	 * function that must be called exactly once to return the permit; extra calls
	 * are no-ops.
	 */
	async acquire(): Promise<AsyncSemaphoreReleaser> {
		const immediate = this.tryAcquire();
		if (immediate) {
			return immediate;
		}
		await new Promise<void>((resolve) => {
			this.waiters.push(resolve);
		});
		// The releasing holder handed its permit directly to this waiter without
		// bumping `available`, so the permit count is already accounted for.
		return this.createReleaser();
	}

	private createReleaser(): AsyncSemaphoreReleaser {
		let released = false;
		return () => {
			if (released) {
				return;
			}
			released = true;
			const nextWaiter = this.waiters.shift();
			if (nextWaiter) {
				// Transfer the permit straight to the next waiter; the count stays "held".
				nextWaiter();
				return;
			}
			this.available += 1;
		};
	}
}
