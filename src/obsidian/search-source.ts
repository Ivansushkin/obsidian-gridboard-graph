import {
	getFrontMatterInfo,
	parseYaml,
	TFile,
	TFolder,
	type App,
	type FileSystemAdapter,
	type TAbstractFile,
} from "obsidian";
import { SearchCache } from "../search/cache";
import { SearchClient } from "../search/client";
import { extractFields, hasSearchText } from "../search/extract";
import {
	isSearchExcluded,
	type SearchDocument,
	type SearchHit,
	type SearchMatch,
	type SearchSource,
	type VerifiedResult,
} from "../search/types";

const IDLE_TIMEOUT = 60_000;
const INDEX_VERSION = 2;
const BATCH_SIZE = 32;
const UPDATE_DEBOUNCE = 100;
const CHECKPOINT_DELAY = 30_000;
const MAX_READS = 4;

/** Differentiate folders, files and replacements when restoring a saved index. */
function stamp(file: TAbstractFile): string {
	return file instanceof TFile
		? `${file.stat.mtime}:${file.stat.ctime}:${file.stat.size}`
		: "folder";
}

/** A successful read clears only failures from the same operation. */
function recordRead(
	failures: Set<string>,
	path: string,
	failed: boolean,
): void {
	if (failed) {
		failures.add(path);
	} else {
		failures.delete(path);
	}
}

/** One active vault session. Replacing the session invalidates all pending reads. */
class IndexSession {
	readonly client = new SearchClient();
	stamps = new Map<string, string>();
	readonly dirty = new Set<string>();
	readonly journal = new Set<string>();
	readonly failures = new Set<string>();
	readonly detailFailures = new Set<string>();
	version = 0;
	pending = true;
	ready = false;
	timer?: number;
	saveTimer?: number;
	stop?: () => void;

	dispose(): void {
		this.stop?.();
		window.clearTimeout(this.timer);
		window.clearTimeout(this.saveTimer);
		this.client.dispose();
	}
}

/** Read vault files on demand and share a compressed search index across board views. */
export class VaultSearchSource implements SearchSource {
	private readonly listeners = new Set<() => void>();
	private enabled = false;
	private excluded: readonly string[] = [];
	private requestedPolicy?: string;
	private appliedPolicy?: string;
	private clearPending = false;
	private cache?: SearchCache;
	private preparing = Promise.resolve();
	private cacheFailed = false;
	private workerFailed = false;
	private session?: IndexSession;
	private releaseTimer?: number;
	private disposed = false;

	constructor(
		private readonly app: App,
		private readonly onStorageError?: (clearing: boolean) => void,
	) {}

	get pending(): boolean {
		return this.session?.pending ?? false;
	}

	get storageError(): boolean {
		return this.cacheFailed;
	}

	get error(): boolean {
		return (
			this.workerFailed ||
			!!this.session?.failures.size ||
			!!this.session?.detailFailures.size
		);
	}

	/** Rules are canonicalized by the settings store before delivery. */
	configure(
		enabled: boolean,
		excluded: readonly string[],
		scopeRevision = 0,
		searchRevision = 0,
	): void {
		const policy = JSON.stringify([
			INDEX_VERSION,
			scopeRevision,
			searchRevision,
			enabled,
			excluded,
		]);
		if (
			this.disposed ||
			(this.requestedPolicy === policy && !this.cacheFailed)
		) {
			return;
		}
		this.clearPending ||= !enabled || this.requestedPolicy !== undefined;
		this.requestedPolicy = policy;
		this.enabled = enabled;
		this.excluded = excluded;
		this.reset(false);
	}

	rebuild(): void {
		if (!this.disposed && this.enabled) {
			this.reset(true);
		}
	}

	/** Invalidate old results synchronously, including while no search tab is open. */
	private reset(force: boolean): void {
		this.stop();
		this.workerFailed = false;
		this.cacheFailed = false;
		const adapter = this.app.vault?.adapter as
			Partial<FileSystemAdapter> | undefined;
		const root = adapter?.getBasePath?.();
		if (root) {
			this.cache ??= new SearchCache(root);
		}
		this.appliedPolicy = undefined;
		this.clearPending ||= force;
		const policy = this.requestedPolicy;
		const cache = this.cache;
		if (cache && policy) {
			// A later transition must wait for an in-flight transaction, even for A → off → A.
			const preparing = this.preparing.then(async () => {
				if (this.disposed || preparing !== this.preparing) {
					return;
				}
				try {
					await cache.configure(policy, this.clearPending);
				} catch {
					if (!this.disposed && preparing === this.preparing) {
						this.cacheFailed = true;
						this.onStorageError?.(this.clearPending);
						this.notify();
					}
					return;
				}
				if (!this.disposed && preparing === this.preparing) {
					this.appliedPolicy = policy;
					this.clearPending = false;
				}
			});
			this.preparing = preparing;
		}
		if (this.enabled && (this.listeners.size || force)) {
			this.start();
			this.releaseWhenIdle();
		}
		this.notify();
	}

	subscribe(listener: () => void): () => void {
		if (this.disposed) {
			return () => {};
		}
		window.clearTimeout(this.releaseTimer);
		this.listeners.add(listener);
		if (this.enabled && !this.session && !this.workerFailed) {
			this.start();
		}
		return () => {
			this.listeners.delete(listener);
			this.releaseWhenIdle();
		};
	}

	private releaseWhenIdle(): void {
		if (!this.listeners.size && this.session && !this.disposed) {
			window.clearTimeout(this.releaseTimer);
			this.releaseTimer = window.setTimeout(() => {
				if (this.pending) {
					this.releaseWhenIdle();
				} else {
					this.stop();
				}
			}, IDLE_TIMEOUT);
		}
	}

	private notify(): void {
		for (const listener of this.listeners) {
			listener();
		}
	}

	private stop(): void {
		if (this.releaseTimer !== undefined) {
			window.clearTimeout(this.releaseTimer);
			this.releaseTimer = undefined;
		}
		this.session?.dispose();
		this.session = undefined;
	}

	dispose(): void {
		this.disposed = true;
		this.stop();
		this.listeners.clear();
		this.cache?.dispose();
	}

	private fail(session: IndexSession): void {
		if (session === this.session) {
			this.stop();
			this.workerFailed = true;
			this.notify();
		}
	}

	private allowed(path: string): boolean {
		return !!path && path !== "/" && !isSearchExcluded(path, this.excluded);
	}

	/** Cache faults must not fail the in-memory search or leak errors from vault data. */
	private async persist<T>(
		session: IndexSession,
		action: (cache: SearchCache, policy: string) => Promise<T>,
	): Promise<T | undefined> {
		await this.preparing;
		if (
			!this.cache ||
			!this.appliedPolicy ||
			this.cacheFailed ||
			session !== this.session
		) {
			return;
		}
		try {
			return await action(this.cache, this.appliedPolicy);
		} catch {
			if (this.session === session) {
				this.cacheFailed = true;
				this.notify();
			}
			return undefined;
		}
	}

	private start(): void {
		let session: IndexSession;
		try {
			session = new IndexSession();
		} catch {
			this.workerFailed = true;
			return;
		}
		this.session = session;
		const { vault, metadataCache } = this.app;
		const changed = (file: TAbstractFile, oldPath?: string) => {
			const paths = [file.path];
			if (oldPath !== undefined) {
				paths.push(oldPath);
			}
			const affected = paths.filter((path) => this.allowed(path));
			if (!affected.length || this.session !== session) {
				return;
			}
			if (!session.journal.size) {
				queueMicrotask(() => {
					const paths = [...session.journal];
					session.journal.clear();
					void this.persist(session, (cache, policy) =>
						cache.mark(policy, paths),
					);
				});
			}
			for (const path of affected) {
				session.dirty.add(path);
				session.journal.add(path);
			}
			session.version++;
			window.clearTimeout(session.saveTimer);
			if (!session.pending) {
				session.pending = true;
				session.timer = window.setTimeout(
					() => this.run(session),
					UPDATE_DEBOUNCE,
				);
				this.notify();
			}
		};
		const refs = [
			vault.on("create", changed),
			vault.on("delete", changed),
			vault.on("modify", changed),
			vault.on("rename", changed),
		];
		const metadata = metadataCache.on("changed", (file) => changed(file));
		session.stop = () => {
			for (const ref of refs) {
				vault.offref(ref);
			}
			metadataCache.offref(metadata);
		};
		this.run(session);
	}

	private run(session: IndexSession): void {
		if (session !== this.session) {
			return;
		}
		void this.update(session).catch(() => this.fail(session));
	}

	/** Do not expose a restored snapshot until removals and changed paths are reconciled. */
	private async restore(session: IndexSession): Promise<void> {
		const snapshot = await this.persist(session, (cache, policy) =>
			cache.load(policy),
		);
		if (this.session !== session || !snapshot) {
			return;
		}
		try {
			await session.client.load(snapshot.index);
			session.stamps = snapshot.stamps;
			for (const path of snapshot.dirty) {
				session.dirty.add(path);
			}
		} catch {
			await this.persist(session, (cache, policy) =>
				cache.configure(policy, true),
			);
		}
	}

	/** Reconcile the entire tree on startup and folder moves, otherwise only affected files. */
	private collect(session: IndexSession): {
		removed: string[];
		added: TAbstractFile[];
	} {
		const { vault } = this.app;
		const dirty = session.dirty;
		const scan =
			!session.ready ||
			[...dirty].some(
				(path) =>
					session.stamps.get(path) === "folder" ||
					vault.getAbstractFileByPath(path) instanceof TFolder,
			);
		const files = new Map<string, TAbstractFile>();
		if (scan) {
			for (const file of [
				...vault.getFiles(),
				...vault.getAllFolders(false),
			]) {
				if (this.allowed(file.path)) {
					files.set(file.path, file);
				}
			}
		} else {
			for (const path of dirty) {
				const file = vault.getAbstractFileByPath(path);
				if (file && this.allowed(path)) {
					files.set(path, file);
				}
			}
		}
		const removed: string[] = [];
		for (const path of scan ? session.stamps.keys() : dirty) {
			const file = files.get(path);
			if (
				!file ||
				dirty.has(path) ||
				stamp(file) !== session.stamps.get(path)
			) {
				if (session.stamps.delete(path)) {
					removed.push(path);
				}
				if (!file) {
					session.failures.delete(path);
				}
				session.detailFailures.delete(path);
			}
		}
		dirty.clear();
		return {
			removed,
			added: [...files.values()].filter(
				(file) => !session.stamps.has(file.path),
			),
		};
	}

	/** Bound concurrent reads, yielding to new search messages between batches. */
	private async add(
		session: IndexSession,
		files: TAbstractFile[],
	): Promise<void> {
		let progress = Date.now();
		for (let i = 0; i < files.length; i += BATCH_SIZE) {
			const batch: SearchDocument[] = [];
			const end = Math.min(files.length, i + BATCH_SIZE);
			for (let j = i; j < end; j += MAX_READS) {
				const docs = await Promise.all(
					files
						.slice(j, Math.min(j + MAX_READS, end))
						.map(async (file) => {
							const path = file.path;
							if (session.dirty.has(path)) {
								return;
							}
							const revision = stamp(file);
							const result = await this.read(
								session,
								file,
								revision,
							);
							if (result && !session.dirty.has(path)) {
								recordRead(
									session.failures,
									path,
									result.failed,
								);
								session.stamps.set(path, revision);
								return result.doc;
							}
							return undefined;
						}),
				);
				if (this.session !== session) {
					return;
				}
				for (const doc of docs) {
					if (doc) {
						batch.push(doc);
					}
				}
			}
			if (batch.length) {
				await session.client.upsert(batch);
			}
			if (this.session !== session) {
				return;
			}
			if (Date.now() - progress > 350) {
				progress = Date.now();
				this.notify();
			}
		}
	}

	private async update(session: IndexSession): Promise<void> {
		const startup = !session.ready;
		if (startup) {
			await this.restore(session);
		}
		let modified = false;
		do {
			if (this.session !== session) {
				return;
			}
			const { removed, added } = this.collect(session);
			modified ||= removed.length + added.length > 0;
			if (removed.length) {
				await session.client.remove(removed);
			}
			if (this.session !== session) {
				return;
			}
			session.ready = true;
			await this.add(session, added);
		} while (session.dirty.size);

		if (this.session !== session) {
			return;
		}
		session.pending = false;
		this.notify();
		if (modified && !this.cacheFailed && this.session === session) {
			session.saveTimer = window.setTimeout(
				() => this.checkpoint(session),
				startup ? 1000 : CHECKPOINT_DELAY,
			);
		}
	}

	/** A later edit invalidates an in-flight save and must keep its journal entry. */
	private checkpoint(session: IndexSession): void {
		const version = session.version;
		void this.persist(session, async (cache, policy) => {
			const index = await session.client.save();
			if (
				this.session !== session ||
				version !== session.version ||
				session.pending
			) {
				return;
			}
			const stamps = new Map(session.stamps);
			for (const path of session.failures) {
				stamps.set(path, "retry");
			}
			await cache.save(policy, { index, stamps });
		});
	}

	/** Reject stale reads after replacements, moves, exclusion changes or teardown. */
	private async read(
		session: IndexSession,
		file: TAbstractFile,
		revision: string,
	): Promise<{ doc: SearchDocument; failed: boolean } | undefined> {
		const path = file.path;
		const { vault, metadataCache } = this.app;
		const current = () =>
			this.session === session &&
			this.allowed(path) &&
			file.path === path &&
			vault.getAbstractFileByPath(path) === file &&
			stamp(file) === revision;
		if (!current()) {
			return;
		}
		const doc: SearchDocument = {
			kind: file instanceof TFolder ? "folder" : "file",
			path,
			fields: [],
		};
		const extension =
			file instanceof TFile ? file.extension.toLowerCase() : "";
		if (file instanceof TFile && hasSearchText(extension)) {
			try {
				const text = await vault.cachedRead(file);
				if (!current()) {
					return;
				}
				if (extension === "md") {
					const info = getFrontMatterInfo(text);
					const cached = metadataCache.getFileCache(file);
					let frontmatter: Record<string, unknown> | undefined;
					if (info.exists) {
						try {
							const parsed: unknown = parseYaml(info.frontmatter);
							if (
								parsed &&
								typeof parsed === "object" &&
								!Array.isArray(parsed)
							) {
								frontmatter = parsed as Record<string, unknown>;
							}
						} catch {
							// Invalid YAML is still searchable as raw text.
						}
					}
					doc.fields = extractFields(
						path,
						text,
						{
							contentStart: info.contentStart,
							frontmatter,
							yaml: info.frontmatter,
							parseYaml,
							headings: cached?.headings,
						},
						extension,
					);
				} else {
					doc.fields = extractFields(
						path,
						text,
						undefined,
						extension,
					);
				}
			} catch {
				if (!current()) {
					return;
				}
				return { doc, failed: true };
			}
		}
		return { doc, failed: false };
	}

	async search(query: string): Promise<SearchHit[]> {
		const session = this.session;
		if (!session?.ready) {
			return [];
		}
		const version = session.version;
		try {
			const hits = await session.client.search(query);
			if (session !== this.session || version !== session.version) {
				return [];
			}
			return hits.filter(
				(hit) =>
					this.allowed(hit.path) &&
					session.stamps.has(hit.path) &&
					!session.dirty.has(hit.path),
			);
		} catch {
			this.fail(session);
			return [];
		}
	}

	async details(query: string, hit: SearchHit): Promise<SearchMatch[]> {
		return (
			(await this.withDocument(hit, (client, doc) =>
				client.details(query, doc),
			)) ?? []
		);
	}

	verify(query: string, hit: SearchHit): Promise<VerifiedResult | undefined> {
		return this.withDocument(hit, (client, doc) =>
			client.verify(query, doc),
		);
	}

	/** Read a current document without changing indexing failures or triggering a new query. */
	private async withDocument<T>(
		hit: SearchHit,
		action: (client: SearchClient, doc: SearchDocument) => Promise<T>,
	): Promise<T | undefined> {
		const session = this.session;
		const revision = session?.stamps.get(hit.path);
		const file = this.app.vault.getAbstractFileByPath(hit.path);
		if (
			!session?.ready ||
			!revision ||
			!file ||
			session.dirty.has(hit.path)
		) {
			return;
		}
		const version = session.version;
		const current = () =>
			this.session === session && session.version === version;
		const result = await this.read(session, file, revision);
		if (!result || !current()) {
			return;
		}
		recordRead(session.detailFailures, hit.path, result.failed);
		try {
			const results = await action(session.client, result.doc);
			return current() ? results : undefined;
		} catch {
			this.fail(session);
			return;
		}
	}
}
