import type { FeatureModel } from "./features";
import { isSemanticFile } from "./documents";
import type { SearchDocument } from "../search/types";
import type { SemanticClient, VectorEntry } from "./client";
import type { SemanticCache } from "./cache";
import type { AiManager } from "./manager";

type Reader = (
	path: string,
	stamp: string,
) => Promise<SearchDocument | undefined>;
interface Preparation {
	version: number;
	stamps: Map<string, string>;
	buffer: Map<string, SearchDocument>;
	read: Reader;
	current: () => boolean;
}

function compatible(entry: VectorEntry, dimensions: number) {
	const { vector, passages, scales } = entry;
	return (
		Object.hasOwn(entry, "vector") &&
		(vector === undefined ||
			(vector instanceof Float32Array &&
				vector.length === dimensions &&
				vector.every(Number.isFinite))) &&
		((passages === undefined && scales === undefined) ||
			(passages instanceof Int8Array &&
				scales instanceof Float32Array &&
				scales.length > 1 &&
				scales.length * dimensions === passages.length &&
				scales.every((x) => Number.isFinite(x) && x >= 0)))
	);
}

/** A session owns preparation. Views may query the confirmed portion while new data arrives. */
export class SemanticIndex {
	readonly client: SemanticClient;
	private readonly model: FeatureModel;
	private readonly owner = crypto.randomUUID();
	private readonly indexed = new Map<string, string>();
	private readonly lifetime = new AbortController();
	private loading?: Promise<void>;
	private canRestore = false;
	private queued?: Preparation;
	private active?: Preparation;
	private version = -1;
	private incomplete = false;
	private readonly invalid = new Set<string>();
	private readonly inFlight = new Set<string>();
	private lastUpdate = -Infinity;
	constructor(
		private readonly manager: AiManager,
		private readonly id: string,
		private cache: SemanticCache | undefined,
		private readonly policy: string,
		private readonly failed: (index: SemanticIndex) => void,
		private readonly notify: () => void = () => {},
	) {
		this.model = manager.models.search;
		this.client = this.model.createClient(manager, id, () => failed(this));
	}

	ready(version: number) {
		return (
			!this.pendingFor(version) &&
			!this.incomplete &&
			!this.lifetime.signal.aborted
		);
	}
	partial() {
		return this.incomplete;
	}
	pendingFor(version: number) {
		return !!this.active || version !== this.version;
	}

	private async load() {
		const profile = JSON.stringify([
			this.model.revision,
			this.model.encoding,
		]);
		const [, restore] = await Promise.all([
			this.model.load(this.manager, this.id).then((bundle) => {
				if (!this.lifetime.signal.aborted) {
					return this.client.load(bundle);
				}
				return undefined;
			}),
			this.cache
				?.open(this.id, this.policy, this.owner, profile)
				.catch(() => {
					this.cache = undefined;
					return false;
				}),
		]);
		this.canRestore = !!restore;
	}

	invalidate(paths: string[]) {
		for (const path of paths) {
			if (this.cache) {
				this.invalid.add(path);
			}
			this.inFlight.delete(path);
			this.indexed.delete(path);
		}
		this.version = -1;
		void this.client.remove(paths).catch(() => {
			if (!this.lifetime.signal.aborted) {
				this.failed(this);
			}
		});
	}

	/** Wait only for model readiness. An update during a pass replaces the queued snapshot. */
	async sync(
		version: number,
		stamps: Map<string, string>,
		buffer: Map<string, SearchDocument>,
		read: Reader,
		current: () => boolean,
		signal: AbortSignal,
	) {
		if (
			signal.aborted ||
			!current() ||
			this.lifetime.signal.aborted ||
			this.ready(version)
		) {
			return;
		}
		await (this.loading ??= this.load());
		if (!current() || this.lifetime.signal.aborted || this.ready(version)) {
			return;
		}
		const next = { version, stamps, buffer, read, current };
		if (this.active) {
			if (this.active.version !== version) {
				this.queued = next;
			}
			return;
		}
		void this.run(next).catch(() => {
			if (!this.lifetime.signal.aborted && current()) {
				this.failed(this);
			}
		});
	}

	private async run(first: Preparation) {
		this.active = first;
		while (this.active) {
			const job: Preparation = this.active;
			if (!job.current() || this.lifetime.signal.aborted) {
				return;
			}
			this.incomplete = false;
			await this.prepare(job);
			if (!job.current() || this.lifetime.signal.aborted) {
				return;
			}
			this.version = job.version;
			this.active = this.queued;
			this.queued = undefined;
		}
		this.manager.progress(this.incomplete ? "partial" : "ready");
		this.notify();
	}

	private publish(total: number) {
		const now = performance.now();
		if (now - this.lastUpdate >= 300) {
			this.lastUpdate = now;
			this.manager.progress({ done: this.indexed.size, total });
			this.notify();
		}
	}

	private async prepare({ stamps, buffer, read, current }: Preparation) {
		const live = () => !this.lifetime.signal.aborted && current();
		const missing: [string, string][] = [];
		const removed: string[] = [];
		for (const [path, stamp] of this.indexed) {
			if (stamps.get(path) !== stamp) {
				removed.push(path);
			}
		}
		if (removed.length) {
			this.invalidate(removed);
		}
		for (const [path, stamp] of stamps) {
			if (
				isSemanticFile(path, stamp !== "folder") &&
				stamp !== this.indexed.get(path)
			) {
				missing.push([path, stamp]);
			}
		}
		const total = this.indexed.size + missing.length;
		const valid = (path: string, stamp: string) =>
			this.inFlight.has(path) && stamps.get(path) === stamp;
		for (let start = 0; start < missing.length && live(); start += 128) {
			const page = missing.slice(start, start + 128);
			for (const [path] of page) {
				this.inFlight.add(path);
			}
			if (this.canRestore && this.cache) {
				const entries = await this.cache
					.read(
						this.owner,
						page.map(([path]) => path),
					)
					.catch(() => {
						this.cache = undefined;
						return [];
					});
				if (!live()) {
					return;
				}
				const restore = entries.filter(
					(entry) =>
						!this.invalid.has(entry.path) &&
						valid(entry.path, entry.stamp) &&
						compatible(entry, this.model.encoding.dimensions),
				);
				if (restore.length) {
					await this.client.restore(restore);
					if (!live()) {
						return;
					}
					for (const { path, stamp } of restore) {
						if (valid(path, stamp)) {
							this.indexed.set(path, stamp);
							buffer.delete(path);
						}
					}
					this.publish(total);
				}
			}
			const toSave: VectorEntry[] = [];
			const needed = page.filter(
				([path, stamp]) =>
					valid(path, stamp) && this.indexed.get(path) !== stamp,
			);
			for (let i = 0; i < needed.length; i += 4) {
				if (!live()) {
					return;
				}
				await this.manager.scheduler.background(this.lifetime.signal);
				const rows = await Promise.all(
					needed.slice(i, i + 4).map(async ([path, stamp]) => {
						if (!valid(path, stamp)) {
							return;
						}
						const doc =
							buffer.get(path) ?? (await read(path, stamp));
						if (!valid(path, stamp)) {
							return;
						}
						buffer.delete(path);
						if (!doc) {
							this.incomplete = true;
							return;
						}
						return { doc, stamp };
					}),
				);
				if (!live()) {
					return;
				}
				const batch = rows
					.filter((row) => row !== undefined)
					.filter((row) => valid(row.doc.path, row.stamp));
				if (!batch.length) {
					continue;
				}
				const result = await this.client.add(batch);
				if (!live()) {
					return;
				}
				const added = result.filter(({ path, stamp }) =>
					valid(path, stamp),
				);
				for (const { path, stamp } of added) {
					this.indexed.set(path, stamp);
					this.invalid.delete(path);
				}
				this.publish(total);
				toSave.push(...added);
			}
			if (live() && this.cache && toSave.length) {
				await this.cache
					.save(
						this.owner,
						toSave.filter(({ path, stamp }) => valid(path, stamp)),
					)
					.catch(() => {
						this.cache = undefined;
					});
			}
			this.inFlight.clear();
		}
		if (this.incomplete && !this.indexed.size && !this.queued) {
			throw new Error("No documents could be read for semantic search");
		}
	}

	dispose() {
		this.lifetime.abort();
		this.client.dispose();
	}
}
