import type { FeatureModel } from "./features";
import { isSemanticFile } from "./documents";
import { SENTENCE_BUDGET, usablePack } from "./sentence-cache";
import type {
	IndexCoverage,
	SearchDocument,
	SearchHit,
	SemanticProgress,
} from "../search/types";
import { validVector, type SemanticClient, type VectorEntry } from "./client";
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

/** Prepare one adapter independently from other search roles and optional excerpt warming. */
export class SemanticIndex {
	readonly client: SemanticClient;
	private readonly owner = crypto.randomUUID();
	private readonly indexed = new Map<string, string>();
	private readonly warmed = new Map<string, number>();
	private remaining = SENTENCE_BUDGET;
	private readonly lifetime = new AbortController();
	private loading?: Promise<void>;
	private canRestore = false;
	private queued?: Preparation;
	private active?: Preparation;
	private version = -1;
	/** A missing path with no stamp changed during the pass and has not been tried yet. */
	private readonly missing = new Map<string, string | undefined>();
	private readonly invalid = new Set<string>();
	private readonly inFlight = new Map<string, string>();
	private priority: string[] = [];
	private lastUpdate = -Infinity;
	private total = 0;
	private fragments = 0;
	constructor(
		private readonly manager: AiManager,
		private readonly id: string,
		private cache: SemanticCache | undefined,
		private readonly policy: string,
		private readonly failed: (index: SemanticIndex) => void,
		private readonly notify: () => void = () => {},
		private readonly model: FeatureModel = manager.models.search,
		private readonly onStorageError: () => void = () => {},
		private readonly currentFile?: (path: string, stamp: string) => boolean,
	) {
		this.client = this.model.createClient(manager, id, () => failed(this));
		if (this.model.encoding.adapter === "bge") {
			this.client.onProgress = (size) => {
				if (this.active) {
					this.fragments += size;
					this.publish();
				}
			};
		}
	}

	/** A single long BGE note may require several batches before its file counter changes. */
	get progressSteps() {
		return this.fragments + this.indexed.size;
	}

	get progress(): SemanticProgress | undefined {
		if (this.active && this.total && !this.lifetime.signal.aborted) {
			return { done: this.indexed.size, total: this.total };
		}
		return undefined;
	}

	coverage(total: number): IndexCoverage {
		const done = Math.min(total, this.indexed.size);
		return { done, total, missing: total - done };
	}

	confirmed(path: string, stamp: string) {
		return (
			!this.lifetime.signal.aborted && this.indexed.get(path) === stamp
		);
	}

	ready(version: number) {
		return !this.pendingFor(version) && !this.missing.size;
	}
	/** Partial Blink would reorder the primary list. Only BGE can serve a subset. */
	usable(version: number) {
		return (
			!this.pendingFor(version) &&
			(!this.missing.size ||
				(this.model.encoding.adapter === "bge" &&
					this.indexed.size > 0))
		);
	}
	private get settled() {
		return (
			this.version >= 0 && !this.active && !this.lifetime.signal.aborted
		);
	}
	partial() {
		return this.settled && this.indexed.size > 0 && this.missing.size > 0;
	}
	emptyFailure() {
		return this.settled && !this.indexed.size && this.missing.size > 0;
	}
	missingPaths() {
		return this.missing.keys();
	}
	/** Only an explicit retry or a new file revision can consume another attempt. */
	retryMissing(paths: Iterable<string> = this.missingPaths()) {
		for (const path of paths) {
			if (this.missing.delete(path)) {
				this.version = -1;
				this.queued ??= this.active;
			}
		}
	}
	pendingFor(version: number) {
		return !this.settled || version !== this.version;
	}

	private storageFailed() {
		this.cache = undefined;
		if (!this.lifetime.signal.aborted) {
			this.onStorageError();
		}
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
					this.storageFailed();
					return false;
				}),
		]);
		this.canRestore = !!restore;
	}

	private release(path: string) {
		this.remaining += this.warmed.get(path) ?? 0;
		this.warmed.delete(path);
	}

	invalidate(paths: string[]) {
		for (const path of paths) {
			this.release(path);
			this.missing.delete(path);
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
		candidates?: readonly SearchHit[],
	) {
		if (
			signal.aborted ||
			!current() ||
			this.lifetime.signal.aborted ||
			!this.pendingFor(version)
		) {
			return;
		}
		await (this.loading ??= this.load());
		if (
			!current() ||
			this.lifetime.signal.aborted ||
			!this.pendingFor(version)
		) {
			return;
		}
		// A later query can reprioritize the active pass. Text scores only
		// order work, they never qualify a result for semantic search.
		if (
			candidates &&
			!signal.aborted &&
			this.model.encoding.adapter !== "blink"
		) {
			this.priority = candidates.slice(0, 8).map((hit) => hit.path);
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
		let last = first;
		while (this.active) {
			const job: Preparation = this.active;
			last = job;
			if (!job.current() || this.lifetime.signal.aborted) {
				return;
			}
			await this.prepare(job);
			if (!job.current() || this.lifetime.signal.aborted) {
				return;
			}
			if (!this.queued) {
				// Include new and changed paths even if the vault delivered no second event.
				for (const [path] of this.unconfirmed(job.stamps)) {
					this.missing.set(path, undefined);
				}
			}
			this.version = job.version;
			this.active = this.queued;
			this.queued = undefined;
		}
		this.priority = [];
		if (this.model.encoding.adapter === "bge" && this.ready(last.version)) {
			// A quota error or a failed optional pass must leave the ready index usable.
			if (this.remaining > 0 && this.warmed.size < this.indexed.size) {
				const finish = this.manager.beginActivity("warm", this.id);
				void this.warm(last)
					.catch(() => {})
					.finally(finish);
			}
		}
		this.notify();
	}

	private retain(entry: VectorEntry) {
		const pack = entry.sentences;
		const slots = usablePack(pack) ? Math.max(1, pack.scales.length) : 0;
		if (
			!slots ||
			slots > this.remaining ||
			this.model.encoding.adapter !== "bge"
		) {
			delete entry.sentences;
			return;
		}
		this.remaining -= slots;
		this.warmed.set(entry.path, slots);
	}

	/** Prepare bounded, low-priority batches only after document search is ready. */
	private async warm(job: Preparation) {
		const current = () => this.ready(job.version) && job.current();
		const waiting = this.indexed.entries();
		while (current() && this.remaining > 0) {
			const needed: [string, string][] = [];
			while (needed.length < 4) {
				const next = waiting.next();
				if (next.done) {
					break;
				}
				if (!this.warmed.has(next.value[0])) {
					needed.push(next.value);
				}
			}
			if (!needed.length) {
				return;
			}
			await this.manager.scheduler.background(this.lifetime.signal);
			if (!current()) {
				return;
			}
			const rows = await Promise.all(
				needed.map(async ([path, stamp]) => {
					const doc = await job.read(path, stamp);
					return doc ? { doc, stamp } : undefined;
				}),
			);
			const docs = rows.filter((row) => row !== undefined);
			if (!current() || !docs.length) {
				continue;
			}
			const entries = await this.client.warm(docs, this.remaining);
			const valid = entries.filter(
				({ path, stamp }) =>
					this.indexed.get(path) === stamp && !this.warmed.has(path),
			);
			for (const entry of valid) {
				this.retain(entry);
			}
			if (!entries.length || !current()) {
				return;
			}
			if (valid.length) {
				await this.cache
					?.save(this.owner, valid)
					.catch(() => this.storageFailed());
			}
		}
	}

	private publish() {
		const now = performance.now();
		const progress = this.progress;
		if (progress && now - this.lastUpdate >= 300) {
			this.lastUpdate = now;
			this.manager.progress(
				progress,
				undefined,
				this.model.encoding.adapter,
			);
			this.notify();
		}
	}

	/** Drop stale revisions and yield only files that are not waiting for a retry. */
	private *unconfirmed(stamps: Map<string, string>) {
		const removed: string[] = [];
		for (const [path, stamp] of this.indexed) {
			if (stamps.get(path) !== stamp) {
				removed.push(path);
			}
		}
		if (removed.length) {
			this.invalidate(removed);
		}
		for (const [path, stamp] of this.missing) {
			if (stamp === undefined || stamps.get(path) !== stamp) {
				this.missing.delete(path);
			}
		}
		for (const [path, stamp] of stamps) {
			if (
				isSemanticFile(path, stamp !== "folder") &&
				stamp !== this.indexed.get(path) &&
				stamp !== this.missing.get(path)
			) {
				yield [path, stamp] as const;
			}
		}
	}

	private async prepare({ stamps, buffer, read, current }: Preparation) {
		const live = () => !this.lifetime.signal.aborted && current();
		this.inFlight.clear();
		for (const [path, stamp] of this.unconfirmed(stamps)) {
			this.inFlight.set(path, stamp);
		}
		this.total = this.indexed.size + this.inFlight.size + this.missing.size;
		const valid = (path: string, stamp: string) =>
			this.inFlight.get(path) === stamp && stamps.get(path) === stamp;
		const rejected: string[] = [];
		const finish = (path: string, stamp: string, accepted: boolean) => {
			const matches =
				valid(path, stamp) && this.currentFile?.(path, stamp) !== false;
			this.inFlight.delete(path);
			if (matches) {
				buffer.delete(path);
				if (accepted) {
					this.indexed.set(path, stamp);
					this.invalid.delete(path);
					return true;
				}
				this.missing.set(path, stamp);
			}
			this.release(path);
			rejected.push(path);
			return false;
		};

		// Recover all confirmed vectors before a slow cache miss can block them.
		if (this.canRestore && this.cache) {
			const paths = [...this.inFlight.keys()];
			for (
				let i = 0;
				i < paths.length && this.cache && live();
				i += 128
			) {
				const entries = await this.cache
					.read(this.owner, paths.slice(i, i + 128))
					.catch(() => {
						this.storageFailed();
						return [];
					});
				if (!live()) {
					return;
				}
				const restore = entries.filter(
					(entry) =>
						!this.invalid.has(entry.path) &&
						valid(entry.path, entry.stamp) &&
						validVector(entry, this.model.encoding),
				);
				if (!restore.length) {
					continue;
				}
				for (const entry of restore) {
					this.retain(entry);
				}
				const replies = await this.client.restore(restore);
				if (!live()) {
					return;
				}
				const accepted = new Map(
					replies?.map(({ path, stamp }) => [path, stamp]),
				);
				for (const { path, stamp } of restore) {
					finish(path, stamp, accepted.get(path) === stamp);
				}
				this.publish();
			}
		}

		const batched = this.model.encoding.adapter !== "blink";
		const cursor = this.inFlight.entries();
		const toSave: VectorEntry[] = [];
		while (this.inFlight.size && live()) {
			await this.manager.scheduler.background(this.lifetime.signal);
			const needed: [string, string][] = [];
			const preferred = this.priority.find((path) =>
				this.inFlight.has(path),
			);
			if (preferred !== undefined) {
				needed.push([preferred, this.inFlight.get(preferred)!]);
			} else {
				while (needed.length < (batched ? 1 : 4)) {
					const next = cursor.next();
					if (next.done) {
						break;
					}
					needed.push(next.value);
				}
			}
			const rows = await Promise.all(
				needed.map(async ([path, stamp]) => {
					if (!valid(path, stamp)) {
						return;
					}
					const doc =
						buffer.get(path) ??
						(await read(path, stamp).catch(() => undefined));
					if (!valid(path, stamp)) {
						return;
					}
					if (!doc || doc.path !== path) {
						this.missing.set(path, stamp);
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
			const result = batch.length ? await this.client.add(batch) : [];
			if (!live()) {
				return;
			}
			for (const { doc, stamp } of batch) {
				const path = doc.path;
				const entry = result?.find(
					(row) => row.path === path && row.stamp === stamp,
				);
				const accepted = finish(
					path,
					stamp,
					!!entry && validVector(entry, this.model.encoding),
				);
				if (entry && accepted && this.cache) {
					toSave.push(entry);
				}
			}
			for (const [path] of needed) {
				this.inFlight.delete(path);
			}
			// A page of neural embeddings can take minutes. Commit each completed note so a
			// closed view or a restart does not discard the entire page.
			if (
				this.cache &&
				toSave.length &&
				(batched || toSave.length >= 128 || !this.inFlight.size)
			) {
				await this.cache
					.save(
						this.owner,
						toSave.filter(
							({ path, stamp }) =>
								this.indexed.get(path) === stamp &&
								stamps.get(path) === stamp,
						),
					)
					.catch(() => this.storageFailed());
				toSave.length = 0;
			}
			if (!live()) {
				return;
			}
			this.publish();
			if (batched && this.queued) {
				break;
			}
		}
		this.inFlight.clear();
		if (rejected.length && live()) {
			await this.client.remove(rejected);
		}
	}

	dispose() {
		this.lifetime.abort();
		this.client.dispose();
	}
}
