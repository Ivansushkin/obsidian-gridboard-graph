/** Share a foreground budget across views and isolated analysis workers in a vault. */
export class AnalysisScheduler {
	private queries = 0;
	private until = 0;
	private lastYield = 0;
	private queue = Promise.resolve();

	/** Serialize heavy background batches across the search and property workers.
	 * Interactive queries can still interrupt a long document between windows. */
	modelBatch<T>(run: () => Promise<T>) {
		const result = this.queue.then(run);
		this.queue = result.then(
			() => {},
			() => {},
		);
		return result;
	}

	foreground() {
		this.queries++;
		return () => {
			this.queries--;
			this.until = performance.now() + 40;
		};
	}
	/** Yield between batches. Continuous input may slow background work but cannot starve it. */
	async background(signal: AbortSignal) {
		signal.throwIfAborted();
		const start = performance.now();
		if (
			start - this.lastYield < 12 &&
			!this.queries &&
			start >= this.until
		) {
			return;
		}
		do {
			await new Promise<void>((resolve) =>
				window.setTimeout(
					resolve,
					this.queries || performance.now() < this.until ? 12 : 0,
				),
			);
			signal.throwIfAborted();
			this.lastYield = performance.now();
		} while (
			(this.queries || this.lastYield < this.until) &&
			this.lastYield - start < 120
		);
	}
}
