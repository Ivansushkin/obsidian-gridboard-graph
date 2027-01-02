import {
	getFrontMatterInfo,
	parseYaml,
	TFile,
	TFolder,
	type App,
	type FileSystemAdapter,
	type TAbstractFile,
} from "obsidian";
import type { AiManager } from "../ai/manager";
import { SemanticCache } from "../ai/cache";
import { modelCatalog, modelKeys } from "../ai/features";
import type { ModelKey } from "../ai/manifest";
import { isSemanticFile } from "../ai/documents";
import { SemanticIndex } from "../ai/index";
import type { SemanticHit } from "../search/types";
import { hybridMatches, locateExcerpt } from "../search/hybrid";
import { SearchCache } from "../search/cache";
import { SearchClient } from "../search/client";
import { extractFields, hasSearchText } from "../search/extract";
import {
	isSearchExcluded,
	type ReadStatus,
	type SearchDocument,
	type SearchHit,
	type SearchMatch,
	type SearchSource,
	type SearchUpdate,
	type ModelState,
	type VerifiedResult,
} from "../search/types";

const IDLE_TIMEOUT = 60_000;
const INDEX_VERSION = 5;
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

/** Metadata alone cannot distinguish replacements made while the vault was closed. */
function matchesStamp(file: TAbstractFile, revision: string | undefined) {
	const prefix = stamp(file);
	return revision === prefix || revision?.startsWith(prefix + ":");
}
async function fingerprint(text: string) {
	const bytes = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(text),
	);
	return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

const RETRY_DELAYS = [1000, 5000, 30000];

/** One timer per operation and vault. An unrelated edit never replenishes a path's budget. */
class MissingFiles {
	private timer?: number;
	private readonly jobs = new Map<
		string,
		{ stamp: string; attempt: number; due: number }
	>();
	drop(path: string) {
		this.jobs.delete(path);
	}
	clear() {
		window.clearTimeout(this.timer);
		this.jobs.clear();
	}
	schedule(
		stamps: ReadonlyMap<string, string>,
		missing: Iterable<string>,
		retry: (paths: string[]) => void,
	) {
		window.clearTimeout(this.timer);
		const paths = new Set(missing);
		for (const path of this.jobs.keys()) {
			if (!paths.has(path)) {
				this.jobs.delete(path);
			}
		}
		let next = Infinity;
		const now = performance.now();
		for (const path of paths) {
			const stamp = stamps.get(path);
			if (!stamp) {
				continue;
			}
			let job = this.jobs.get(path);
			if (!job || job.stamp !== stamp) {
				job = { stamp, attempt: 0, due: Infinity };
				this.jobs.set(path, job);
			}
			const delay = RETRY_DELAYS[job.attempt];
			if (job.due === Infinity && delay !== undefined) {
				job.due = now + delay;
			}
			next = Math.min(next, job.due);
		}
		if (next === Infinity) {
			return;
		}
		this.timer = window.setTimeout(
			() => {
				const due: string[] = [];
				for (const [path, job] of this.jobs) {
					if (job.due <= next && stamps.get(path) === job.stamp) {
						job.attempt++;
						job.due = Infinity;
						due.push(path);
					}
				}
				if (due.length) {
					retry(due);
				} else {
					this.schedule(stamps, this.jobs.keys(), retry);
				}
			},
			Math.max(0, next - now),
		);
	}
}

type ReadResult =
	| {
			doc: SearchDocument;
			failed: boolean;
			sourceText?: string;
			digest?: string;
	  }
	| undefined;

/** A verified Markdown revision can be reconciled without parsing its fields. */
type CheckedRead =
	ReadResult | { failed: false; materialize: () => ReadResult };

/** One active vault session. Replacing the session invalidates all pending reads. */
class IndexSession {
	readonly client = new SearchClient();
	readonly lifetime = new AbortController();
	readonly reads = new Map<
		TAbstractFile,
		{
			path: string;
			revision: string;
			version: number;
			result: Promise<CheckedRead>;
		}
	>();
	deepQueue = Promise.resolve();
	readonly indexes: Partial<Record<ModelKey, SemanticIndex>> = {};
	readonly vectorStorageErrors = new Set<ModelKey>();
	readonly buffer = new Map<string, SearchDocument>();
	stamps = new Map<string, string>();
	readonly dirty = new Set<string>();
	readonly revisions = new Map<string, number>();
	readonly removed = new Set<string>();
	readonly deleted = new Set<string>();
	scan = false;
	readonly tickets = new WeakMap<
		SearchHit | SemanticHit,
		{ version: number; generation: number; role: ModelKey }
	>();
	readonly journal = new Set<string>();
	readonly expected = new Map<string, TAbstractFile>();
	readonly retries = {
		text: new MissingFiles(),
		blink: new MissingFiles(),
		bge: new MissingFiles(),
	};
	recheck?: (path: string, retry?: boolean) => void;
	readonly failures = new Set<string>();
	version = 0;
	pending = true;
	ready = false;
	timer?: number;
	saveTimer?: number;
	stop?: () => void;

	dispose(): void {
		this.lifetime.abort();
		for (const queue of Object.values(this.retries)) {
			queue.clear();
		}
		this.stop?.();
		window.clearTimeout(this.timer);
		window.clearTimeout(this.saveTimer);
		for (const index of Object.values(this.indexes)) {
			index.dispose();
		}
		this.buffer.clear();
		this.client.dispose();
	}
}

/** Read vault files on demand and share a compressed search index across board views. */
export class VaultSearchSource implements SearchSource {
	private ai?: AiManager;
	private readonly roles: Record<
		ModelKey,
		{
			installation?: string;
			failed: boolean;
			allowed: boolean;
			generation: number;
		}
	> = {
		blink: { failed: false, allowed: false, generation: 0 },
		bge: { failed: false, allowed: false, generation: 0 },
	};
	private unsubscribeAi?: () => void;
	private vectorCaches?: Record<ModelKey, SemanticCache>;
	private vectorCleanup = Promise.resolve(true);
	private modelAbsent = false;
	private readonly listeners = new Set<(update?: SearchUpdate) => void>();
	private enabled = false;
	private excluded: readonly string[] = [];
	private requestedPolicy?: string;
	private appliedPolicy?: string;
	private vectorPolicy?: string;
	private clearPending = false;
	private cache?: SearchCache;
	private preparing = Promise.resolve();
	private textCacheFailed = false;
	private workerFailed = false;
	private session?: IndexSession;
	private releaseTimer?: number;
	private boards = 0;
	private preparationScheduled = false;
	private disposed = false;

	constructor(
		private readonly app: App,
		private readonly onStorageError?: (clearing: boolean) => void,
	) {}

	bindAi(manager: AiManager) {
		this.unsubscribeAi?.();
		this.ai = manager;
		this.unsubscribeAi = manager.subscribe((state) => {
			this.modelAbsent = Object.values(state.catalog ?? [state]).every(
				(item) =>
					item.phase === "initial" && item.error !== "aiStorage",
			);
			for (const key of modelKeys) {
				const item =
					state.catalog?.[key] ??
					(key === "blink" ? state : undefined);
				const id = item?.phase === "enabled" ? item.id : undefined;
				if (this.roles[key].installation !== id) {
					this.roles[key].installation = id;
					this.resetSemantic(key);
				}
			}
		});
	}
	enableSemantic(blink: boolean, bge: boolean) {
		for (const key of modelKeys) {
			const enabled = key === "blink" ? blink : bge;
			const role = this.roles[key];
			if (role.allowed !== enabled) {
				role.allowed = enabled;
				this.resetSemantic(key);
			}
		}
		if (!blink && !bge) {
			this.session?.buffer.clear();
		}
	}
	private resetSemantic(key: ModelKey) {
		const role = this.roles[key];
		role.generation++;
		if (this.session) {
			this.session.retries[key].clear();
			this.session.indexes[key]?.dispose();
			delete this.session.indexes[key];
			if (key === "bge") {
				this.session.deepQueue = Promise.resolve();
			}
			if (
				this.session.vectorStorageErrors.delete(key) &&
				!this.storageError
			) {
				this.notify({ kind: "storage" });
			}
		}
		role.failed = false;
		this.ai?.progress(
			this.enabled && role.allowed ? "idle" : "off",
			undefined,
			key,
		);
		this.notify({ kind: key === "blink" ? "reset" : "deep" });
		this.schedulePreparation();
	}
	modelState(key: ModelKey): ModelState {
		const role = this.roles[key];
		if (role.allowed && role.failed) {
			return "failed";
		}
		if (!this.available(key)) {
			return "off";
		}
		const session = this.session;
		const index = session?.indexes[key];
		if (
			!session ||
			session.pending ||
			!index ||
			index.pendingFor(session.version)
		) {
			return "preparing";
		}
		return index.emptyFailure()
			? "failed"
			: index.partial()
				? "partial"
				: "ready";
	}
	modelCoverage(key: ModelKey) {
		const session = this.session;
		return session?.indexes[key]?.coverage(session.expected.size);
	}
	retryModel(key: ModelKey) {
		const session = this.session;
		const index = session?.indexes[key];
		if (!session || !index) {
			if (this.roles[key].failed) {
				this.resetSemantic(key);
			}
			return;
		}
		if (session.pending || index.pendingFor(session.version)) {
			return;
		}
		if (index.partial() || index.emptyFailure()) {
			session.retries[key].clear();
			this.retryPaths(
				session,
				key,
				index,
				[...index.missingPaths()],
				true,
			);
		}
	}
	private retryPaths(
		session: IndexSession,
		key: ModelKey,
		index: SemanticIndex,
		paths: string[],
		manual = false,
	) {
		if (
			this.session !== session ||
			session.indexes[key] !== index ||
			!this.available(key)
		) {
			return;
		}
		const missing = paths.filter((path) => !session.failures.has(path));
		if (manual) {
			for (const path of paths) {
				if (session.failures.has(path)) {
					session.retries.text.drop(path);
					session.recheck?.(path, true);
				}
			}
		}
		if (!missing.length) {
			return;
		}
		index.retryMissing(missing);
		if (!session.pending) {
			this.ai?.progress("preparing", undefined, key);
			void this.runSemantic(key, session.lifetime.signal).catch(() => {});
		}
	}
	/** Publish coverage only for the current model and completed snapshot. */
	private finishPass(
		session: IndexSession,
		key: ModelKey,
		index: SemanticIndex,
	) {
		const state = this.modelState(key);
		if (state !== "preparing") {
			const incomplete = state === "partial" || state === "failed";
			this.ai?.progress(
				state,
				incomplete ? () => this.retryModel(key) : undefined,
				key,
				incomplete ? this.modelCoverage(key) : undefined,
			);
			session.retries[key].schedule(
				session.stamps,
				[...index.missingPaths()].filter(
					(path) => !session.failures.has(path),
				),
				(paths) => this.retryPaths(session, key, index, paths),
			);
		}
		this.notify({
			kind:
				key === "blink"
					? "semantic"
					: state === "preparing"
						? "deepProgress"
						: state === "ready"
							? "deepReady"
							: "deepIncomplete",
		});
	}
	semanticProgress() {
		return this.session?.indexes.blink?.progress;
	}
	deepProgress() {
		return this.session?.indexes.bge?.progressSteps;
	}
	private available(key: ModelKey) {
		const role = this.roles[key];
		return (
			!this.workerFailed &&
			!!role.installation &&
			role.allowed &&
			this.enabled &&
			!role.failed
		);
	}
	private failSemantic(
		session: IndexSession,
		index: SemanticIndex | undefined,
		key: ModelKey,
	) {
		const role = this.roles[key];
		if (
			session !== this.session ||
			session.indexes[key] !== index ||
			role.failed
		) {
			return;
		}
		session.retries[key].clear();
		index?.dispose();
		delete session.indexes[key];
		role.failed = true;
		role.generation++;
		this.ai?.progress("failed", () => this.resetSemantic(key), key);
		this.notify({ kind: key === "bge" ? "deep" : "semantic" });
		this.releaseWhenIdle();
	}
	/** Let a running GPU call complete, dropping stale input before sending another command. */
	deep(query: string, signal: AbortSignal, candidates: readonly SearchHit[]) {
		const session = this.session;
		if (!session) {
			return Promise.resolve([]);
		}
		const generation = this.roles.bge.generation;
		const run = session.deepQueue.then(() => {
			signal.throwIfAborted();
			if (
				session !== this.session ||
				generation !== this.roles.bge.generation
			) {
				return [];
			}
			return this.runSemantic("bge", signal, { query, candidates });
		});
		session.deepQueue = run.then(
			() => {},
			() => {},
		);
		return run;
	}
	semantic(query: string, signal: AbortSignal) {
		return this.runSemantic("blink", signal, { query });
	}
	/** Loading and synchronizing are shared with interactive queries. Preparation never encodes a query. */
	private async runSemantic(
		key: ModelKey,
		signal: AbortSignal,
		request?: {
			query: string;
			candidates?: readonly SearchHit[];
		},
	) {
		const session = this.session,
			role = this.roles[key],
			id = role.installation,
			manager = this.ai;
		if (!session || !manager || !id || !this.available(key)) {
			throw new Error("Semantic search unavailable");
		}
		if (!session.ready) {
			return [];
		}
		const generation = role.generation;
		const current = () =>
			generation === role.generation && session === this.session;
		let index = session.indexes[key];
		try {
			const clean = await this.vectorCleanup;
			signal.throwIfAborted();
			if (!current() || !this.available(key)) {
				throw new Error("Stale search");
			}
			index = session.indexes[key] ??= new SemanticIndex(
				manager,
				id,
				clean && !this.textCacheFailed
					? this.vectorCaches?.[key]
					: undefined,
				this.vectorPolicy ?? "",
				(failed) => this.failSemantic(session, failed, key),
				() => {
					if (
						!current() ||
						!index ||
						session.indexes[key] !== index ||
						!this.available(key) ||
						session.pending
					) {
						return;
					}
					this.finishPass(session, key, index);
				},
				modelCatalog[key],
				() => {
					if (!current()) {
						return;
					}
					// Only the failing index stops persisting. The text journal must stay live.
					const report = !this.storageError;
					session.vectorStorageErrors.add(key);
					if (report) {
						this.onStorageError?.(false);
						this.notify({ kind: "storage" });
					}
				},
				(path, revision) => this.currentFile(session, path, revision),
			);
			await index.sync(
				session.version,
				session.stamps,
				session.buffer,
				async (path, revision) => {
					if (
						session.failures.has(path) ||
						session.stamps.get(path) !== revision ||
						!this.currentFile(session, path, revision)
					) {
						return;
					}
					const file = session.expected.get(path);
					if (!file) {
						return;
					}
					const data = await this.read(session, file, revision, true);
					return data && !data.failed ? data.doc : undefined;
				},
				current,
				signal,
				request?.candidates,
			);
			signal.throwIfAborted();
			if (!current() || index !== session.indexes[key]) {
				throw new Error("Stale search");
			}
			if (!request || !index.usable(session.version)) {
				return [];
			}
			const version = session.version;
			const results = await index.client.search(request.query);
			signal.throwIfAborted();
			if (!current() || index !== session.indexes[key]) {
				throw new Error("Stale search");
			}
			return results.filter(
				(hit) =>
					index?.confirmed(hit.path, hit.stamp) &&
					this.track(session, hit, version, key),
			);
		} catch (error) {
			if (current() && !signal.aborted) {
				this.failSemantic(session, index, key);
			}
			throw error;
		}
	}
	deepDetails(
		query: string,
		hit: SearchHit,
		item: SemanticHit,
		hasTextHit: boolean,
		signal: AbortSignal,
		status?: ReadStatus,
	) {
		return this.hybridDetails(
			query,
			hit,
			item,
			hasTextHit,
			signal,
			status,
			"bge",
		);
	}
	/** Reuse one revision for lexical highlights, the passage anchor and the final verbatim slice. */
	async hybridDetails(
		query: string,
		hit: SearchHit,
		item: SemanticHit | undefined,
		hasTextHit: boolean,
		signal: AbortSignal,
		status?: ReadStatus,
		key: ModelKey = "blink",
	): Promise<SearchMatch[] | undefined> {
		const session = this.session;
		const index = session?.indexes[key];
		const generation = this.roles[key].generation;
		const revision = session?.stamps.get(hit.path);
		const file = this.app.vault.getAbstractFileByPath(hit.path);
		if (!session || !index || !revision || !file) {
			return;
		}
		const current = () =>
			!signal.aborted &&
			this.session === session &&
			session.indexes[key] === index &&
			generation === this.roles[key].generation &&
			this.app.vault.getAbstractFileByPath(hit.path) === file &&
			session.stamps.get(hit.path) === revision &&
			(!hasTextHit || this.isCurrent(hit)) &&
			(!item || this.isCurrent(item));
		if (!current()) {
			return;
		}
		const data = await this.read(session, file, revision);
		if (!data || !current()) {
			return;
		}
		status?.(hit.path, data.failed);
		if (data.failed || data.sourceText === undefined) {
			return;
		}
		const matches = await hybridMatches({
			query,
			hit,
			item,
			hasTextHit,
			current,
			doc: data.doc,
			sourceText: data.sourceText,
			client: session.client,
			ai: index.client,
		});
		if (key !== "bge") {
			return matches;
		}
		if (!current()) {
			return;
		}
		for (const candidate of matches ?? []) {
			const match = locateExcerpt(candidate, data.sourceText);
			if (!match) {
				continue;
			}
			const at = match.offset;
			const start = (match.focusOffset ?? at) - at;
			const ranges = match.ranges.filter(
				([from, to]) =>
					Number.isInteger(from) &&
					Number.isInteger(to) &&
					from >= 0 &&
					to > from &&
					to <= match.text.length,
			);
			const end = at + match.text.length;
			return [
				{
					...match,
					offset: at,
					truncated:
						!/[.!?…。！？][»”"')\]]*\s*$/u.test(match.text) &&
						/^[^\S\r\n]*\S/u.test(data.sourceText.slice(end)),
					ranges: ranges.length
						? ranges
						: [[start, match.text.length]],
					semantic: true,
				},
			];
		}
		return;
	}
	async semanticDetails(
		query: string,
		item: SemanticHit,
		signal: AbortSignal,
		status?: ReadStatus,
	): Promise<SearchMatch | undefined> {
		const session = this.session;
		const index = session?.indexes.blink;
		if (!session || !index || signal.aborted || !this.isCurrent(item)) {
			return;
		}
		const file = this.app.vault.getAbstractFileByPath(item.path);
		if (!file) {
			return;
		}
		const data = await this.read(session, file, item.stamp);
		if (data && !signal.aborted && this.isCurrent(item)) {
			status?.(item.path, data.failed);
		}
		if (
			!data ||
			data.failed ||
			signal.aborted ||
			!this.isCurrent(item) ||
			session.indexes.blink !== index
		) {
			return;
		}
		const match = await index.client.excerptAnchor(
			query,
			data.doc,
			item.passage,
		);
		if (
			signal.aborted ||
			this.session !== session ||
			session.indexes.blink !== index ||
			!this.isCurrent(item)
		) {
			return;
		}
		return match?.kind === "text" && data.sourceText !== undefined
			? locateExcerpt(match, data.sourceText)
			: match;
	}
	/** A query spans multiple worker turns. Only edited paths lose their tickets. */
	private track(
		session: IndexSession,
		hit: SearchHit | SemanticHit,
		version: number,
		role: ModelKey = "blink",
	) {
		session.tickets.set(hit, {
			version,
			generation: this.roles[role].generation,
			role,
		});
		return this.isCurrent(hit);
	}

	isNameCurrent(hit: SearchHit): boolean {
		if (!this.allowed(hit.path) || this.session?.dirty.has(hit.path)) {
			return false;
		}
		const file = this.app.vault.getAbstractFileByPath(hit.path);
		return hit.kind === "folder"
			? file instanceof TFolder
			: file instanceof TFile;
	}

	/** A rename or in-place write may precede the corresponding vault event. */
	private currentFile(
		session: IndexSession,
		path: string,
		revision: string,
	): boolean {
		if (session !== this.session || session.dirty.has(path)) {
			return false;
		}
		const file = this.app.vault.getAbstractFileByPath(path);
		const expected = session.expected.get(path);
		if (
			file &&
			file.path === path &&
			(!expected || expected === file) &&
			matchesStamp(file, revision)
		) {
			return true;
		}
		session.recheck?.(path);
		if (
			expected &&
			expected.path !== path &&
			this.app.vault.getAbstractFileByPath(expected.path) === expected
		) {
			session.recheck?.(expected.path);
		}
		return false;
	}

	isCurrent(hit: SearchHit | SemanticHit): boolean {
		const session = this.session;
		if (!session || !this.allowed(hit.path)) {
			return false;
		}
		const ticket = session.tickets.get(hit);
		if (
			!ticket ||
			(session.revisions.get(hit.path) ?? 0) > ticket.version
		) {
			return false;
		}
		const revision = session.stamps.get(hit.path);
		return (
			revision !== undefined &&
			this.currentFile(session, hit.path, revision) &&
			(!("stamp" in hit) ||
				(ticket.generation === this.roles[ticket.role].generation &&
					this.available(ticket.role) &&
					revision === hit.stamp))
		);
	}

	get pending(): boolean {
		return this.session?.pending ?? false;
	}

	get storageError(): boolean {
		return this.textCacheFailed || !!this.session?.vectorStorageErrors.size;
	}

	get error(): boolean {
		return this.workerFailed || !!this.session?.failures.size;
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
			(this.requestedPolicy === policy && !this.textCacheFailed)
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

	/** Serialize invalidations. A failed operation fences off old snapshots until a full clear succeeds. */
	private invalidateVectors(paths?: string[], retryOnly = false) {
		const caches = this.vectorCaches;
		if (!caches || this.disposed || (paths && !paths.length)) {
			return;
		}
		this.vectorCleanup = this.vectorCleanup.then(async (clean) => {
			if (this.disposed || this.modelAbsent || (retryOnly && clean)) {
				return clean;
			}
			try {
				// Excluded and changed notes must leave inactive indexes too.
				await Promise.all(
					Object.values(caches).map((cache) =>
						!paths || !clean
							? cache.clear()
							: cache.invalidate(paths),
					),
				);
				return true;
			} catch {
				if (clean && !this.disposed) {
					this.onStorageError?.(!paths);
					if (paths && this.session) {
						await this.persist(this.session, (store, policy) =>
							store.expireVectors(policy),
						);
					}
				}
				return false;
			}
		});
	}

	/** Invalidate old results synchronously, including while no search tab is open. */
	private reset(force: boolean): void {
		this.stop();
		this.workerFailed = false;
		this.textCacheFailed = false;
		const adapter = this.app.vault?.adapter as
			Partial<FileSystemAdapter> | undefined;
		const root = adapter?.getBasePath?.();
		if (root) {
			this.cache ??= new SearchCache(root);
			this.vectorCaches ??= {
				blink: new SemanticCache(root),
				bge: new SemanticCache(root, "bge"),
			};
			if (this.clearPending || force) {
				this.invalidateVectors();
			}
		}
		this.appliedPolicy = undefined;
		this.vectorPolicy = undefined;
		this.clearPending ||= force;
		const policy = this.requestedPolicy;
		const cache = this.cache;
		if (cache && policy) {
			// A later transition must wait for an in-flight transaction, even for A → off → A.
			const preparing = this.preparing.then(async () => {
				if (this.disposed || preparing !== this.preparing) {
					return;
				}
				let vectorPolicy: string;
				try {
					vectorPolicy = await cache.configure(
						policy,
						this.clearPending,
					);
				} catch {
					if (!this.disposed && preparing === this.preparing) {
						this.textCacheFailed = true;
						this.onStorageError?.(this.clearPending);
						this.notify();
					}
					return;
				}
				if (!this.disposed && preparing === this.preparing) {
					this.appliedPolicy = policy;
					this.vectorPolicy = vectorPolicy;
					this.clearPending = false;
				}
			});
			this.preparing = preparing;
		}
		if (this.enabled && (this.listeners.size || force)) {
			this.start();
			this.releaseWhenIdle();
		}
		this.notify({ kind: "reset" });
		this.schedulePreparation();
	}

	attachBoard(signal: AbortSignal) {
		if (signal.aborted || this.disposed) {
			return;
		}
		this.boards++;
		this.schedulePreparation();
		signal.addEventListener(
			"abort",
			() => {
				this.boards--;
				if (!this.boards && !this.listeners.size && !this.disposed) {
					for (const key of modelKeys) {
						if (this.available(key)) {
							this.resetSemantic(key);
						}
					}
					this.releaseWhenIdle();
				}
			},
			{ once: true },
		);
	}

	private keepWarm() {
		return this.boards > 0 && modelKeys.some((key) => this.available(key));
	}

	/** Coalesce catalog and policy changes. The text pass schedules the next step once stamps are current. */
	private schedulePreparation() {
		if (!this.boards || this.disposed || this.preparationScheduled) {
			return;
		}
		this.preparationScheduled = true;
		queueMicrotask(() => {
			this.preparationScheduled = false;
			if (this.disposed || !this.keepWarm()) {
				this.releaseWhenIdle();
				return;
			}
			window.clearTimeout(this.releaseTimer);
			if (!this.session) {
				this.invalidateVectors(undefined, true);
				this.start();
			}
			const session = this.session;
			if (!session) {
				return;
			}
			for (const key of modelKeys) {
				if (!this.available(key)) {
					continue;
				}
				const index = session.indexes[key];
				if (!index) {
					this.ai?.progress("preparing", undefined, key);
				}
				if (
					!session.pending &&
					(!index || index.pendingFor(session.version))
				) {
					// runSemantic reports failures through the per-model retry action.
					void this.runSemantic(key, session.lifetime.signal).catch(
						() => {},
					);
				}
			}
		});
	}

	subscribe(listener: (update?: SearchUpdate) => void): () => void {
		if (this.disposed) {
			return () => {};
		}
		window.clearTimeout(this.releaseTimer);
		this.listeners.add(listener);
		if (this.enabled && !this.session && !this.workerFailed) {
			this.invalidateVectors(undefined, true);
			this.start();
		}
		return () => {
			this.listeners.delete(listener);
			this.releaseWhenIdle();
		};
	}

	private releaseWhenIdle(): void {
		if (
			!this.listeners.size &&
			!this.keepWarm() &&
			this.session &&
			!this.disposed
		) {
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

	private notify(update?: SearchUpdate): void {
		for (const listener of this.listeners) {
			listener(update);
		}
	}

	private stop(): void {
		if (this.releaseTimer !== undefined) {
			window.clearTimeout(this.releaseTimer);
			this.releaseTimer = undefined;
		}
		this.session?.dispose();
		this.session = undefined;
		for (const key of modelKeys) {
			this.roles[key].failed = false;
			this.ai?.progress(
				this.enabled && this.roles[key].allowed ? "idle" : "off",
				undefined,
				key,
			);
		}
	}

	dispose(): void {
		this.disposed = true;
		this.stop();
		this.listeners.clear();
		this.unsubscribeAi?.();
		for (const cache of Object.values(this.vectorCaches ?? {})) {
			cache.dispose();
		}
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
			this.textCacheFailed ||
			session !== this.session
		) {
			return;
		}
		try {
			return await action(this.cache, this.appliedPolicy);
		} catch {
			if (this.session === session) {
				this.textCacheFailed = true;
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
		const changed = (
			file: TAbstractFile,
			oldPath?: string,
			deleted = false,
		) => {
			const paths = [file.path];
			if (oldPath !== undefined) {
				paths.push(oldPath);
			}
			if (file instanceof TFolder) {
				session.scan = true;
				const prefixes = paths.map((path) => path + "/");
				for (const path of session.stamps.keys()) {
					if (prefixes.some((prefix) => path.startsWith(prefix))) {
						paths.push(path);
					}
				}
			}
			invalidate(paths, deleted || oldPath !== undefined);
		};
		const invalidate = (
			paths: string[],
			removedPath: boolean,
			retry = false,
		) => {
			const affected = paths.filter((path) => this.allowed(path));
			if (!affected.length || this.session !== session) {
				return;
			}
			if (!session.journal.size) {
				queueMicrotask(() => {
					const paths = [...session.journal];
					session.journal.clear();
					if (session !== this.session) {
						return;
					}
					const removed = new Set(session.deleted);
					session.deleted.clear();
					this.notify({
						kind: "invalidate",
						removed,
						affected: new Set(paths),
					});
					this.invalidateVectors(paths);
					void this.persist(session, (cache, policy) =>
						cache.mark(policy, paths),
					);
				});
			}
			session.version++;
			for (const path of affected) {
				if (removedPath || !vault.getAbstractFileByPath(path)) {
					session.deleted.add(path);
					session.failures.delete(path);
				}
				if (!retry) {
					session.retries.text.drop(path);
				}
				session.retries.bge.drop(path);
				session.retries.blink.drop(path);
				if (session.stamps.delete(path)) {
					session.removed.add(path);
				}
				session.revisions.set(path, session.version);
				session.dirty.add(path);
				session.journal.add(path);
				session.buffer.delete(path);
			}
			for (const index of Object.values(session.indexes)) {
				index.invalidate(affected);
			}
			window.clearTimeout(session.saveTimer);
			if (!session.pending) {
				session.pending = true;
				for (const key of modelKeys) {
					if (session.indexes[key]) {
						this.ai?.progress("idle", undefined, key);
					}
				}
				session.timer = window.setTimeout(
					() => this.run(session),
					UPDATE_DEBOUNCE,
				);
			}
		};
		session.recheck = (path, retry) => invalidate([path], false, retry);
		const refs = [
			vault.on("create", changed),
			vault.on("delete", (file) => changed(file, undefined, true)),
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
			this.invalidateVectors(snapshot.dirty);
			for (const path of snapshot.dirty) {
				session.dirty.add(path);
			}
		} catch {
			await this.persist(session, (cache, policy) =>
				cache.configure(policy, true).then((vectorPolicy) => {
					if (session === this.session) {
						this.vectorPolicy = vectorPolicy;
					}
				}),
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
			session.scan ||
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
		// Once a path has gone, stale replies are fenced by its missing stamp.
		// Re-creation gets a new revision only after the worker acknowledges it.
		for (const path of dirty) {
			if (!files.has(path)) {
				session.revisions.delete(path);
			}
		}
		const removed: string[] = [...session.removed];
		session.removed.clear();
		session.scan = false;
		for (const path of scan ? session.stamps.keys() : dirty) {
			const file = files.get(path);
			const previous = session.expected.get(path);
			if (
				!file ||
				(previous && previous !== file) ||
				dirty.has(path) ||
				!matchesStamp(file, session.stamps.get(path))
			) {
				if (session.stamps.delete(path)) {
					session.buffer.delete(path);
					removed.push(path);
				}
				if (!file) {
					session.failures.delete(path);
				}
			}
		}
		// Count expected Markdown paths before any read, including failures.
		if (scan) {
			session.expected.clear();
		} else {
			for (const path of dirty) {
				session.expected.delete(path);
			}
		}
		for (const [path, file] of files) {
			if (isSemanticFile(path, file instanceof TFile)) {
				session.expected.set(path, file);
			}
		}
		// The event handler and restored journal have already invalidated dirty paths.
		const discovered = removed.filter((path) => !dirty.has(path));
		if (discovered.length) {
			session.version++;
			for (const path of discovered) {
				session.revisions.set(path, session.version);
			}
			for (const index of Object.values(session.indexes)) {
				index.invalidate(discovered);
			}
			this.invalidateVectors(discovered);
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
		for (let i = 0; i < files.length; i += BATCH_SIZE) {
			if (this.ai) {
				await this.ai.scheduler.background(session.lifetime.signal);
			}
			const batch: {
				file: TAbstractFile;
				doc: SearchDocument;
				revision: string;
				failed: boolean;
				digest?: string;
			}[] = [];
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
								true,
							);
							if (result && !session.dirty.has(path)) {
								return { ...result, file, revision };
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
				await session.client.upsert(batch.map(({ doc }) => doc));
				if (this.session !== session) {
					return;
				}
				session.version++;
				for (const { doc, file, revision, failed, digest } of batch) {
					// A folder can move while this upsert is in flight, before its
					// children have ever had a published stamp.
					if (
						session.dirty.has(doc.path) ||
						file.path !== doc.path ||
						this.app.vault.getAbstractFileByPath(doc.path) !==
							file ||
						stamp(file) !== revision
					) {
						session.dirty.add(doc.path);
						if (file.path !== doc.path && this.allowed(file.path)) {
							session.dirty.add(file.path);
						}
						session.removed.add(doc.path);
						continue;
					}
					session.revisions.set(doc.path, session.version);
					session.stamps.set(
						doc.path,
						digest ? revision + ":" + digest : revision,
					);
					recordRead(session.failures, doc.path, failed);
					if (
						(this.available("blink") || this.available("bge")) &&
						session.buffer.size < 64 &&
						isSemanticFile(doc.path, doc.kind === "file") &&
						!failed
					) {
						session.buffer.set(doc.path, doc);
					}
				}
			}
		}
	}

	private async update(session: IndexSession): Promise<void> {
		const startup = !session.ready;
		if (startup) {
			await this.restore(session);
		}
		const restored = startup ? new Map(session.stamps) : undefined;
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
			if (!session.ready) {
				session.ready = true;
			}
			await this.add(session, added);
		} while (session.dirty.size);

		if (this.session !== session) {
			return;
		}
		session.pending = false;
		session.retries.text.schedule(
			session.stamps,
			session.failures,
			(paths) => {
				for (const path of paths) {
					if (
						session === this.session &&
						session.failures.has(path)
					) {
						session.recheck?.(path, true);
					}
				}
			},
		);
		this.notify();
		this.schedulePreparation();
		if (restored?.size) {
			void this.reconcile(session, restored).catch(() => {
				if (session === this.session) {
					this.onStorageError?.(false);
				}
			});
		}
		if (modified && !this.textCacheFailed && this.session === session) {
			session.saveTimer = window.setTimeout(
				() => this.checkpoint(session),
				startup ? 1000 : CHECKPOINT_DELAY,
			);
		}
	}

	/** Discover new terms even when a replacement kept all three filesystem metadata values. */
	private async reconcile(
		session: IndexSession,
		restored: ReadonlyMap<string, string>,
	) {
		const entries = [...restored].filter(([path]) =>
			session.expected.has(path),
		);
		for (
			let i = 0;
			i < entries.length && session === this.session;
			i += MAX_READS
		) {
			if (i % BATCH_SIZE === 0) {
				await this.ai?.scheduler.background(session.lifetime.signal);
				await new Promise<void>((resolve) =>
					window.setTimeout(resolve, 0),
				);
			}
			if (session !== this.session) {
				return;
			}
			await Promise.all(
				entries
					.slice(i, i + MAX_READS)
					.map(async ([path, revision]) => {
						if (
							session.stamps.get(path) !== revision ||
							!this.currentFile(session, path, revision)
						) {
							return;
						}
						const file = session.expected.get(path);
						if (!file) {
							return;
						}
						const result = await this.checkedRead(
							session,
							file,
							revision,
							true,
						);
						if (
							result?.failed &&
							session.stamps.get(path) === revision
						) {
							session.recheck?.(path);
						}
					}),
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

	private activeReads = 0;
	private readonly foreground: Array<() => void> = [];
	private readonly background: Array<() => void> = [];

	private async read(
		session: IndexSession,
		file: TAbstractFile,
		revision: string,
		background = false,
	): Promise<ReadResult> {
		const result = await this.checkedRead(
			session,
			file,
			revision,
			background,
		);
		return result && "materialize" in result
			? result.materialize()
			: result;
	}

	/** Share only concurrent reads of the same revision. A cancelled view does not own the read. */
	private checkedRead(
		session: IndexSession,
		file: TAbstractFile,
		revision: string,
		background: boolean,
	) {
		const path = file.path;
		const version = session.revisions.get(path) ?? 0;
		const pending = session.reads.get(file);
		if (
			pending &&
			pending.version === version &&
			pending.path === path &&
			pending.revision === revision
		) {
			return pending.result;
		}
		const result = this.readWithLimit(
			session,
			file,
			path,
			revision,
			version,
			background,
		).finally(() => {
			if (session.reads.get(file)?.result === result) {
				session.reads.delete(file);
			}
		});
		session.reads.set(file, { version, path, revision, result });
		return result;
	}

	private async readWithLimit(
		session: IndexSession,
		file: TAbstractFile,
		path: string,
		revision: string,
		version: number,
		background: boolean,
	): Promise<CheckedRead> {
		if (this.activeReads >= MAX_READS) {
			const queue = background ? this.background : this.foreground;
			await new Promise<void>((resolve) => queue.push(resolve));
		} else {
			this.activeReads++;
		}
		try {
			return await this.readDocument(
				session,
				file,
				path,
				revision,
				version,
			);
		} finally {
			// Hand the slot directly to a waiter before accepting new requests.
			const next = this.foreground.shift() ?? this.background.shift();
			if (next) {
				next();
			} else {
				this.activeReads--;
			}
		}
	}

	/** Reject stale reads after replacements, moves, exclusion changes or teardown. */
	private async readDocument(
		session: IndexSession,
		file: TAbstractFile,
		path: string,
		revision: string,
		version: number,
	): Promise<CheckedRead> {
		const { vault } = this.app;
		const current = () => {
			if (
				this.session !== session ||
				!this.allowed(path) ||
				session.dirty.has(path) ||
				(session.revisions.get(path) ?? 0) !== version
			) {
				return false;
			}
			if (
				file.path !== path ||
				vault.getAbstractFileByPath(path) !== file ||
				!matchesStamp(file, revision)
			) {
				session.recheck?.(path);
				if (
					file.path !== path &&
					vault.getAbstractFileByPath(file.path) === file
				) {
					session.recheck?.(file.path);
				}
				return false;
			}
			return true;
		};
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
				const text =
					extension === "md"
						? await vault.read(file)
						: await vault.cachedRead(file);
				if (!current()) {
					return;
				}
				if (extension === "md") {
					const digest = await fingerprint(text);
					if (!current()) {
						return;
					}
					const metadata = stamp(file);
					if (
						revision !== metadata &&
						revision !== metadata + ":" + digest
					) {
						session.recheck?.(path);
						return;
					}
					let result: ReadResult;
					return {
						failed: false,
						materialize: () => {
							if (!current()) {
								return;
							}
							return (result ??= this.markdownDocument(
								file,
								doc,
								text,
								digest,
							));
						},
					};
				}
				doc.fields = extractFields(path, text, undefined, extension);
			} catch {
				if (!current()) {
					return;
				}
				return { doc, failed: true };
			}
		}
		return { doc, failed: false };
	}

	/** Parse one shared Markdown read only when a consumer needs the document. */
	private markdownDocument(
		file: TFile,
		doc: SearchDocument,
		text: string,
		digest: string,
	): ReadResult {
		try {
			const info = getFrontMatterInfo(text);
			const cached = this.app.metadataCache.getFileCache(file);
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
				doc.path,
				text,
				{
					contentStart: info.contentStart,
					frontmatter,
					yaml: info.frontmatter,
					parseYaml,
					headings: cached?.headings,
				},
				"md",
			);
			return { doc, failed: false, sourceText: text, digest };
		} catch {
			return { doc, failed: true };
		}
	}

	async search(query: string): Promise<SearchHit[]> {
		const session = this.session;
		if (!session?.ready) {
			return [];
		}
		const version = session.version;
		const finish = this.ai?.scheduler.foreground();
		try {
			const hits = await session.client.search(query);
			return hits.filter((hit) => this.track(session, hit, version));
		} catch {
			this.fail(session);
			return [];
		} finally {
			finish?.();
		}
	}

	async numberedPaths(tokens: string[], signal: AbortSignal) {
		const session = this.session;
		signal.throwIfAborted();
		if (!session?.ready) {
			throw new Error("Index not ready");
		}
		const version = session.version;
		const paths = await session.client.numberedPaths(tokens);
		signal.throwIfAborted();
		if (this.session !== session || session.version !== version) {
			throw new Error("Stale search");
		}
		return paths;
	}
	async details(
		query: string,
		hit: SearchHit,
		status?: ReadStatus,
	): Promise<SearchMatch[]> {
		return (
			(await this.withDocument(hit, status, (client, doc, failed) =>
				failed ? Promise.resolve([]) : client.details(query, doc),
			)) ?? []
		);
	}

	async verify(
		query: string,
		hit: SearchHit,
		status?: ReadStatus,
	): Promise<VerifiedResult | undefined> {
		const session = this.session;
		const result = await this.withDocument(hit, status, (client, doc) =>
			client.verify(query, doc),
		);
		if (result && session && this.isCurrent(hit)) {
			this.track(session, result.hit, session.version);
			return result;
		}
		return undefined;
	}

	/** Read a current document without changing indexing failures or triggering a new query. */
	private async withDocument<T>(
		hit: SearchHit,
		status: ReadStatus | undefined,
		action: (
			client: SearchClient,
			doc: SearchDocument,
			failed: boolean,
		) => Promise<T>,
	): Promise<T | undefined> {
		const session = this.session;
		const revision = session?.stamps.get(hit.path);
		const file = this.app.vault.getAbstractFileByPath(hit.path);
		if (!session?.ready || !revision || !file || !this.isCurrent(hit)) {
			return;
		}
		const current = () =>
			this.isCurrent(hit) &&
			this.app.vault.getAbstractFileByPath(hit.path) === file;
		const result = await this.read(session, file, revision);
		if (!result || !current()) {
			return;
		}
		status?.(hit.path, result.failed);
		try {
			const results = await action(
				session.client,
				result.doc,
				result.failed,
			);
			return current() ? results : undefined;
		} catch {
			this.fail(session);
			return;
		}
	}
}
