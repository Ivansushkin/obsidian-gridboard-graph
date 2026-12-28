import { isSemanticFile } from "./documents";
import { DIMENSIONS } from "./manifest";
import type { SearchDocument } from "../search/types";
import { SemanticClient, type VectorEntry } from "./client";
import type { SemanticCache } from "./cache";
import type { AiManager } from "./manager";

type Reader = (
	path: string,
	stamp: string,
) => Promise<SearchDocument | undefined>;

/** Keep one worker per vault session. Only paths and file stamps survive a batch in the UI. */
export class SemanticIndex {
	readonly client: SemanticClient;
	private readonly owner = crypto.randomUUID();
	private readonly indexed = new Map<string, string>();
	private loaded = false;
	private pending?: Promise<void>;
	private stopped = false;
	private timer?: number;
	private showProgress = false;
	private restored: VectorEntry[] = [];
	private version = -1;
	private incomplete = false;
	private invalid: Set<string> | undefined = new Set();
	ready(version: number) {
		return this.version === version && !this.incomplete && !this.stopped;
	}

	constructor(
		private readonly manager: AiManager,
		private readonly id: string,
		private cache: SemanticCache | undefined,
		private readonly policy: string,
		private readonly failed: (index: SemanticIndex) => void,
	) {
		this.client = new SemanticClient(
			() => failed(this),
			(kind) =>
				this.stopped ? undefined : manager.beginActivity(kind, id),
		);
	}

	/** Preparation is serialized. Only a successful load can be reused by the next version. */
	private async load() {
		const [, entries] = await Promise.all([
			this.manager.loadVerified(this.id).then((bundle) => {
				if (!this.stopped) {
					return this.client.load(bundle);
				}
				return undefined;
			}),
			this.cache?.open(this.id, this.policy, this.owner).catch(() => {
				this.cache = undefined;
				return [];
			}),
		]);
		this.restored = entries ?? [];
		this.loaded = true;
	}

	invalidate(paths: string[]) {
		void this.client.remove(paths).catch(() => {
			this.version = -1;
		});
		for (const path of paths) {
			this.invalid?.add(path);
			this.indexed.delete(path);
		}
	}
	private report(done: number, total: number) {
		if (this.showProgress && !this.stopped) {
			this.manager.progress({ done, total });
		}
	}
	async sync(
		version: number,
		stamps: Map<string, string>,
		buffer: Map<string, SearchDocument>,
		read: Reader,
		current: () => boolean,
		signal: AbortSignal,
	) {
		// A tab may stop waiting, but the running preparation belongs to the vault.
		while (this.pending) {
			await this.pending;
			if (this.version === version || signal.aborted) {
				return;
			}
		}
		if (
			signal.aborted ||
			this.ready(version) ||
			!current() ||
			this.stopped
		) {
			return;
		}
		this.version = -1;
		this.timer = window.setTimeout(() => {
			if (this.stopped || !current()) {
				return;
			}
			this.showProgress = true;
			this.report(
				0,
				[...stamps].filter(([path, stamp]) =>
					isSemanticFile(path, stamp !== "folder"),
				).length,
			);
		}, 250);
		this.pending = this.prepare(stamps, buffer, read, current)
			.then(
				() => {
					if (!this.stopped && current()) {
						this.version = version;
						this.manager.progress(
							this.incomplete ? "partial" : "ready",
						);
					}
				},
				() => {
					if (!this.stopped && current()) {
						this.failed(this);
					}
				},
			)
			.finally(() => {
				window.clearTimeout(this.timer);
				this.pending = undefined;
				this.showProgress = false;
				if (!current() && !this.stopped) {
					this.manager.progress("idle");
				}
			});
		await this.pending;
	}
	private async prepare(
		stamps: Map<string, string>,
		buffer: Map<string, SearchDocument>,
		read: Reader,
		current: () => boolean,
	) {
		if (!this.loaded) {
			await this.load();
		}
		if (this.stopped || !current()) {
			return;
		}
		const valid = (path: string, stamp: string) =>
			isSemanticFile(path, stamp !== "folder") &&
			stamps.get(path) === stamp;
		const removed: string[] = [];
		const restored = this.restored.filter((entry) => {
			const { path, stamp, vector } = entry;
			if (this.invalid?.has(path)) {
				return false;
			}
			if (
				!valid(path, stamp) ||
				// A verified document with no encodable tokens has an explicit undefined vector.
				!Object.hasOwn(entry, "vector") ||
				(vector !== undefined &&
					(!(vector instanceof Float32Array) ||
						vector.length !== DIMENSIONS ||
						!vector.every(Number.isFinite)))
			) {
				removed.push(path);
				return false;
			}
			return true;
		});
		this.restored = [];
		this.invalid = undefined;
		if (restored.length) {
			await this.client.restore(restored);
			if (this.stopped || !current()) {
				return;
			}
			for (const { path, stamp } of restored) {
				this.indexed.set(path, stamp);
			}
		}
		for (const [path, stamp] of this.indexed) {
			if (!valid(path, stamp)) {
				this.indexed.delete(path);
				removed.push(path);
			}
		}
		if (removed.length) {
			await this.client.remove(removed);
			await this.cache?.invalidate(removed).catch(() => {
				this.cache = undefined;
			});
		}
		const missing: [string, string][] = [];
		let total = 0;
		for (const [path, stamp] of stamps) {
			if (!isSemanticFile(path, stamp !== "folder")) {
				continue;
			}
			total++;
			if (this.indexed.get(path) !== stamp) {
				missing.push([path, stamp]);
			}
		}
		for (let start = 0; start < missing.length; start += 32) {
			const batch: { doc: SearchDocument; stamp: string }[] = [];
			const end = Math.min(missing.length, start + 32);
			for (let i = start; i < end; i += 4) {
				if (this.stopped || !current()) {
					return;
				}
				const rows = await Promise.all(
					missing
						.slice(i, Math.min(end, i + 4))
						.map(async ([path, stamp]) => {
							const doc =
								buffer.get(path) ?? (await read(path, stamp));
							buffer.delete(path);
							return doc ? { doc, stamp } : undefined;
						}),
				);
				for (const row of rows) {
					if (row) {
						batch.push(row);
					}
				}
			}
			if (this.stopped || !current()) {
				return;
			}
			if (!batch.length) {
				continue;
			}
			const added = await this.client.add(batch);
			if (this.stopped || !current()) {
				return;
			}
			for (const { path, stamp } of added) {
				this.indexed.set(path, stamp);
			}
			await this.cache?.save(this.owner, added).catch(() => {
				this.cache = undefined;
			});
			if (this.stopped || !current()) {
				return;
			}
			this.report(this.indexed.size, total);
		}
		buffer.clear();
		if (!this.stopped && current()) {
			// Missing stamps remain eligible for the next query, even without a vault event.
			this.incomplete = this.indexed.size < total;
			if (this.incomplete && !this.indexed.size) {
				throw new Error(
					"No documents could be read for semantic search",
				);
			}
		}
	}
	dispose() {
		this.stopped = true;
		window.clearTimeout(this.timer);
		this.client.dispose();
	}
}
