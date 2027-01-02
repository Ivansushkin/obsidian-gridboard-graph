import {
	allowSemantic,
	mergeHits,
	mergeExcerpts,
	EXCERPT_WINDOW,
	canRefineExcerpt,
} from "../search/hybrid";
import { modelState, ModelWait } from "../search/model-wait";
import {
	canQuote,
	deepRequest,
	deepIntent,
	type DeepRequest,
} from "../search/deep";
import {
	defaultAiSearch,
	type AiSearchPreferences,
} from "../settings/ai-search";
import {
	remapGraphTarget,
	type GraphData,
	type GraphEntityTarget,
	type GraphPathChange,
} from "../layout/model";
import {
	isSearchExcluded,
	type ReadStatus,
	type SearchSource,
	type SearchUpdate,
	type SemanticHit,
	type SearchHit,
	type SearchMatch,
	type SearchResults,
	type SearchTarget,
} from "../search/types";
import { rankTargets, nameDetails, compareHits } from "../search/engine-names";
import {
	parseQuery,
	requiredNumbers,
	type SearchTerm,
} from "../search/engine-query";
import { sameFolderPaths } from "../settings/model";
import type { GraphControls } from "./controls";
import type { SearchNavigationStep } from "./keyboard-navigation";
import type { LayoutSession } from "./layout-session";
import type { GraphScene } from "./svg-scene";
import type { GraphViewport } from "./viewport";

/** The host may finish a split open after the user has left this result. */
export interface SearchOpenContext {
	isCurrent: () => boolean;
	cardUnavailable: boolean;
}

const HIGHLIGHT_DELAY = 250;

type TextResults = SearchResults & { numbered?: Set<string> | null };

/** Independent snapshots share a lifetime, but neither channel cancels the other. */
class LiveQuery {
	readonly controller = new AbortController();
	readonly started = performance.now();
	published?: SearchResults;
	status?: ReadStatus;
	readError = false;
	highlightAfter = 0;
	highlightTimer?: number;
	textOnly = false;
	text?: TextResults;
	model?: SemanticHit[];
	textRunning = false;
	modelJob?: AbortController;
	modelWait?: ModelWait;
	deep?: DeepRequest;
	// A click belongs to the query and BGE installation, not an index pass.
	quoteActivation = { requested: false };
	deepFailed = false;
	deepConfirmed?: number;
	deepTimer?: number;
	refreshing = false;
	incomplete = false;
	textQueued = false;
	modelFailed = false;
	frame?: number;
	invalidated = false;
	dirty = false;

	stopModel() {
		this.modelWait?.stop();
		this.modelWait = undefined;
		this.modelJob?.abort();
		this.modelJob = undefined;
	}

	cancel() {
		this.stopModel();
		this.controller.abort();
		window.clearTimeout(this.deepTimer);
		window.clearTimeout(this.highlightTimer);
		if (this.frame !== undefined) {
			window.cancelAnimationFrame(this.frame);
		}
	}
}

interface OpenRequest {
	newLeaf: boolean;
	match?: SearchMatch;
}

function key({ kind, path }: GraphEntityTarget): string {
	return `${kind}:${path}`;
}

function foldedAncestors(path: string, folded: ReadonlySet<string>): string[] {
	const ancestors: string[] = [];
	for (let index = path.lastIndexOf("/"); index > 0;) {
		const ancestor = path.slice(0, index);
		if (folded.has(ancestor)) {
			ancestors.push(ancestor);
		}
		index = ancestor.lastIndexOf("/");
	}
	return ancestors.reverse();
}

/** Search the vault snapshot and materialize only the selected result's path. */
export class GraphSearch {
	private snapshot?: GraphData;
	private query = "";
	private indexed = false;
	private excluded: readonly string[] = [];
	private targets?: SearchTarget[];
	private names: SearchHit[] = [];
	private terms: SearchTerm[] = [];
	private numbers: string[] = [];
	private keys = new Set<string>();
	private order: readonly SearchHit[] = [];
	private selected?: SearchHit;
	private unsubscribe?: () => void;
	private active?: LiveQuery;
	private deepHit?: SearchHit;
	private deepMatch?: SearchMatch;
	private readonly nameHits = new WeakSet<SearchHit>();
	private readonly modelHits = new WeakMap<SearchHit, SemanticHit>();
	private options: AiSearchPreferences = defaultAiSearch;
	private timer?: number;
	private position = -1;
	private revision = 0;
	private pendingFocus?: AbortController;

	constructor(
		private readonly scene: GraphScene,
		private readonly layout: LayoutSession,
		private readonly viewport: GraphViewport,
		private readonly controls: GraphControls,
		private readonly signal: AbortSignal,
		private readonly openFile: (
			path: string,
			newLeaf: boolean,
			match: SearchMatch | undefined,
			search: SearchOpenContext,
		) => void,
		private readonly source?: SearchSource,
		private readonly menuOpen?: () => boolean,
	) {
		this.indexed = !!source;
		signal.addEventListener("abort", () => this.stop(), { once: true });
		source?.attachBoard?.(signal);
	}

	private stop(): void {
		this.active?.cancel();
		this.deepHit = undefined;
		this.controls.searchDropdown.deep.set(undefined);
		this.active = undefined;
		window.clearTimeout(this.timer);
		this.timer = undefined;
		this.unsubscribe?.();
		this.unsubscribe = undefined;
	}

	configure(
		enabled: boolean,
		excluded: readonly string[],
		options: AiSearchPreferences,
	): void {
		const changed =
			options.aiSearchMode !== this.options.aiSearchMode ||
			options.aiSearchPreferExact !== this.options.aiSearchPreferExact;
		const deepChanged = options.aiCardMode !== this.options.aiCardMode;
		this.options = options;
		if (
			this.indexed === enabled &&
			sameFolderPaths(this.excluded, excluded)
		) {
			if (changed && this.query) {
				this.updateMatches();
			} else if (deepChanged && this.active) {
				window.clearTimeout(this.active.deepTimer);
				this.active.deepTimer = undefined;
				this.active.deep = undefined;
				this.active.quoteActivation = { requested: false };
				this.active.deepFailed = false;
				this.active.refreshing = false;
				if (this.source) {
					this.updateDeepStatus(this.source, this.active);
				}
			}
			return;
		}
		this.stop();
		this.indexed = enabled;
		this.excluded = excluded;
		this.refreshTargets();
	}

	setSnapshot(
		snapshot: GraphData,
		changes: readonly GraphPathChange[],
	): void {
		if (changes.length) {
			this.invalidateSelection(
				(hit) => remapGraphTarget(hit, changes) !== hit,
			);
		}
		if (snapshot !== this.snapshot) {
			this.snapshot = snapshot;
			this.refreshTargets(true);
		}
	}

	private refreshTargets(refresh = false): void {
		const previous = this.targets;
		this.targets = undefined;
		this.keys.clear();
		if (this.query) {
			this.prepareTargets();
			// A newly admitted path may already have been filtered out of the index reply.
			if (
				refresh &&
				previous &&
				this.source?.isCurrent &&
				this.active &&
				previous.length === this.keys.size &&
				previous.every((hit) => this.keys.has(key(hit)))
			) {
				return;
			}
			this.updateMatches(refresh);
		}
	}

	private prepareTargets(): void {
		const snapshot = this.snapshot;
		if (!snapshot || this.targets) {
			return;
		}
		const targets: SearchTarget[] = [];
		const add = (target: SearchTarget) => {
			const identity = key(target);
			if (
				!isSearchExcluded(target.path, this.excluded) &&
				!this.keys.has(identity)
			) {
				this.keys.add(identity);
				targets.push(target);
			}
		};
		for (const { id, label } of snapshot.notes) {
			add({ kind: "file", path: id, label });
		}
		for (const path of snapshot.folders) {
			add({ kind: "folder", path });
		}
		this.targets = targets;
		this.invalidateSelection((hit) => !this.keys.has(key(hit)));
	}

	/** Removal and exclusion are conclusive even while the provider is unavailable. */
	private invalidateSelection(missing: (hit: SearchHit) => boolean): void {
		if (this.selected && missing(this.selected)) {
			this.loseSelection(this.selected);
		}
		this.controls.searchDropdown.invalidateChoice(missing);
	}

	setQuery(query: string): void {
		if (query === this.query) {
			return;
		}
		const pending = this.endNavigation();
		const revision = this.revision;
		this.query = query;
		this.terms = parseQuery(query);
		this.numbers = requiredNumbers(this.terms);
		this.updateMatches(false, true);
		if (!query) {
			if (pending) {
				void pending.then(() => {
					if (!this.signal.aborted && this.revision === revision) {
						this.viewport.finishSearchNavigation();
					}
				});
			} else {
				this.viewport.finishSearchNavigation();
			}
		}
	}

	/** Restore the folded view when leaving results and keep the query ready to edit. */
	returnToSearch(): void {
		this.controls.focusSearch();
		void this.endNavigation();
	}

	/** A fresh list choice can happen without focus ever leaving the search field. */
	resumeSearch(): void {
		if (this.pendingFocus) {
			void this.endNavigation();
		} else {
			this.revision++;
		}
	}

	/** Only rows from the currently published generation may initiate a transition. */
	open(hit: SearchHit, newLeaf: boolean, match?: SearchMatch): void {
		// An explicit deep result can be outside the primary navigation order.
		if (this.deepHit === hit) {
			this.activate(-1, { newLeaf, match }, hit);
			return;
		}
		const index = this.order.indexOf(hit);
		if (index >= 0) {
			this.activate(index, { newLeaf, match });
		}
	}

	openFocusedResult(path: string, newLeaf: boolean): void {
		const index = this.order.findIndex(
			(hit) => hit.kind === "file" && hit.path === path,
		);
		if (index >= 0) {
			this.activate(index, { newLeaf });
		}
	}

	navigate(step: SearchNavigationStep, focused: GraphEntityTarget): void {
		if (this.position < 0) {
			// An intermediate name-only response may omit a full-text match.
			return;
		}
		let index: number;
		if (step === "first" || step === "last") {
			index = step === "first" ? 0 : this.order.length - 1;
		} else {
			const position = this.pendingFocus
				? this.position
				: this.order.findIndex(
						({ kind, path }) =>
							kind === focused.kind && path === focused.path,
					);
			index = position < 0 ? 0 : position + (step === "next" ? 1 : -1);
		}
		if (index >= 0 && index < this.order.length) {
			this.activate(index);
		}
	}

	/** A direct Hide command takes precedence over the temporary search view. */
	closeRevealedPath(paths: readonly string[]): void {
		if (
			this.layout.searchReveals.some((revealed) =>
				paths.some(
					(path) =>
						revealed === path || revealed.startsWith(`${path}/`),
				),
			)
		) {
			void this.endNavigation();
		}
	}

	private updateMatches(refresh = false, input = false): void {
		const query = this.query;
		const source = this.indexed && query ? this.source : undefined;
		if (!source) {
			this.stop();
		} else if (!this.unsubscribe) {
			this.unsubscribe = source.subscribe((update) =>
				this.refresh(source, update),
			);
		}
		if (query) {
			this.prepareTargets();
		}
		const terms = this.terms;
		this.names = rankTargets(terms, this.targets ?? []);
		for (const hit of this.names) {
			this.nameHits.add(hit);
		}
		if (source?.isCurrent && refresh && this.active) {
			if (this.active.text?.pending) {
				this.active.text.hits = this.names;
			}
			this.refresh(source);
			this.display(source, this.active);
			return;
		}
		this.active?.cancel();
		this.deepHit = undefined;
		this.deepMatch = undefined;
		const live = (this.active = new LiveQuery());
		live.text = {
			query,
			hits: this.names,
			pending: !!source,
			details: (hit) => Promise.resolve(nameDetails(terms, hit)),
		};
		if (!source) {
			this.publish(live.text);
			return;
		}
		if (
			(this.usesModel(source) ||
				(this.options.aiCardMode !== "off" &&
					modelState(source, "bge") !== "off")) &&
			(!source.pending ||
				this.options.aiSearchMode === "semantic" ||
				(input &&
					(this.order.length ||
						this.controls.searchDropdown.holdingRows)))
		) {
			if (input) {
				this.order = [];
				live.highlightAfter = live.started + HIGHLIGHT_DELAY;
				this.controls.searchDropdown.beginPending(query);
			} else {
				// A scope or installation change invalidates the displayed snapshot immediately.
				this.publish({ ...live.text, hits: [] });
			}
		} else {
			this.display(source, live);
		}
		window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => {
			this.timer = undefined;
			void this.requestSearch(source, live);
		}, 55);
	}

	/** Debounce input only. Coalesce index updates without restarting a live query. */
	private refresh(source: SearchSource, update?: SearchUpdate): void {
		const live = this.active;
		if (!live || !this.query || !this.indexed || this.signal.aborted) {
			return;
		}
		if (update?.kind === "storage") {
			const result = live.published;
			if (result) {
				result.storageError = source.storageError;
				this.controls.searchDropdown.refreshStatus(result);
			}
			return;
		}
		if (update?.kind === "deepProgress") {
			this.controls.searchDropdown.deep.indexProgress();
			return;
		}
		if (update?.kind === "deepReady" && !live.incomplete) {
			if (live.deepTimer === undefined) {
				this.controls.searchDropdown.deep.indexReady();
			}
			return;
		}
		// A retry in one unchanged snapshot can only add confirmed files.
		// If it added none, leave the existing quote and keyboard focus alone.
		if (
			update?.kind === "deepIncomplete" &&
			live.deep &&
			live.deepConfirmed !== undefined &&
			live.deepConfirmed === source.modelCoverage?.("bge")?.done &&
			canQuote(source)
		) {
			this.controls.searchDropdown.deep.indexReady();
			return;
		}
		if (
			update?.kind === "deepIncomplete" ||
			update?.kind === "deep" ||
			update?.kind === "deepReady"
		) {
			live.incomplete = update.kind === "deepIncomplete";
			if (update.kind === "deep") {
				live.quoteActivation = { requested: false };
			}
			live.deepFailed = live.incomplete && !canQuote(source);
			if (live.deepTimer !== undefined && update.kind !== "deep") {
				return;
			}
			live.deep = undefined;
			if (!live.text?.pending) {
				this.updateDeepStatus(source, live);
			}
			return;
		}
		if (update?.kind === "reset") {
			this.updateMatches();
			return;
		}
		if (update?.kind === "invalidate") {
			// A batch in flight may finish, but no answer from that snapshot may replace the list.
			live.dirty = true;
			live.deepConfirmed = undefined;
			live.modelWait?.stop();
			const affected = update.affected;
			const keep =
				!!affected &&
				(!this.deepHit ||
					(!affected.has(this.deepHit.path) &&
						this.current(source, this.deepHit)));
			if (!keep) {
				live.deep = undefined;
				this.deepHit = undefined;
				this.deepMatch = undefined;
				this.controls.searchDropdown.deep.set(undefined);
			}
			// A burst of writes should cost one fresh deep search, not one per index pass.
			if (
				affected &&
				this.options.aiCardMode !== "off" &&
				modelState(source, "bge") !== "off"
			) {
				live.refreshing = live.deepTimer !== undefined;
				window.clearTimeout(live.deepTimer);
				live.deepTimer = window.setTimeout(() => {
					live.deepTimer = undefined;
					live.refreshing = false;
					if (this.active !== live) {
						return;
					}
					live.deep = undefined;
					if (live.published) {
						live.published.refreshing = false;
						this.controls.searchDropdown.refreshStatus(
							live.published,
						);
					}
					this.refreshDeep(live);
				}, 350);
			}
			if (update.removed.size) {
				this.invalidateSelection((hit) => update.removed.has(hit.path));
			}
			if (this.controls.searchDropdown.holdingRows) {
				this.controls.searchDropdown.prunePending(
					(hit) =>
						!!affected?.has(hit.path) ||
						update.removed.has(hit.path) ||
						!this.current(source, hit),
				);
				return;
			}
			// Hide the first dirty row immediately. During bulk writes, prune
			// subsequent changes together before paint. Activation rechecks
			// the source synchronously even between frames.
			if (live.frame === undefined) {
				this.display(source, live);
				live.frame = window.requestAnimationFrame(() => {
					live.frame = undefined;
					if (live.invalidated) {
						this.display(source, live);
					}
				});
			} else {
				live.invalidated = true;
			}
			return;
		}
		if (this.timer !== undefined) {
			return;
		}
		if (update?.kind === "semantic") {
			if (
				live.dirty ||
				!this.usesModel(source) ||
				live.textRunning ||
				live.text?.pending ||
				live.textQueued
			) {
				return;
			}
			const state = modelState(source, "blink");
			if (state === "failed" || state === "partial") {
				live.stopModel();
				live.modelFailed = true;
				live.textOnly = this.options.aiSearchMode === "hybrid";
				this.display(source, live);
			} else if (
				state === "ready" &&
				live.modelFailed &&
				!live.modelJob
			) {
				live.modelFailed = false;
				if (!live.textOnly) {
					this.requestModel(source, live);
				}
				this.display(source, live);
			} else if (live.modelWait && !live.modelJob) {
				this.requestModel(source, live);
				this.display(source, live);
			}
			return;
		}
		void this.requestSearch(source, live);
	}

	private checkNumbers(source: SearchSource) {
		return (
			!!source.numberedPaths &&
			this.options.aiSearchMode === "hybrid" &&
			this.numbers.length > 0
		);
	}

	private usesModel(source: SearchSource) {
		return (
			!!source.semantic &&
			modelState(source, "blink") !== "off" &&
			allowSemantic(this.query, this.terms, this.options)
		);
	}

	private bgeAlone(source: SearchSource) {
		return (
			this.options.aiSearchMode === "semantic" && !this.usesModel(source)
		);
	}

	private current(source: SearchSource, hit: SearchHit): boolean {
		if (!this.keys.has(key(hit))) {
			return false;
		}
		if (this.nameHits.has(hit)) {
			return source.isNameCurrent?.(hit) !== false;
		}
		return source.isCurrent?.(this.modelHits.get(hit) ?? hit) !== false;
	}

	private async requestSearch(
		source: SearchSource,
		live: LiveQuery,
	): Promise<void> {
		if (live.textRunning) {
			live.textQueued = true;
			return;
		}
		live.dirty = false;
		live.textRunning = true;
		live.stopModel();
		try {
			const text = await this.runQuery(source, live);
			if (this.active !== live || !text) {
				return;
			}
			if (live.textQueued || live.dirty) {
				return;
			}
			// A new quote must never be compared with the previous snapshot's top three.
			live.published = undefined;
			live.text = text;
			live.textOnly = false;
			live.modelFailed = false;
			live.model = undefined;
			if (live.deepTimer === undefined) {
				live.deep = undefined;
			}
			live.deepFailed = false;
			live.textRunning = false;
			if (
				this.usesModel(source) &&
				(!this.checkNumbers(source) || text.numbered)
			) {
				this.requestModel(source, live);
			}
			this.display(source, live);
		} finally {
			live.textRunning = false;
			if (this.active === live && live.textQueued) {
				live.textQueued = false;
				void this.requestSearch(source, live);
			}
		}
	}

	/** Verify literal phrases only against the exact source revision that matched. */
	private async runQuery(
		source: SearchSource,
		live: LiveQuery,
	): Promise<TextResults | undefined> {
		const query = this.query;
		const terms = this.terms;
		const numbers = this.numbers;
		// Reads are shared, but a failure belongs to the requesting tab and snapshot only.
		const failures = new Set<string>();
		live.readError = false;
		const status: ReadStatus = (path, failed) => {
			if (this.active !== live || live.status !== status || live.dirty) {
				return;
			}
			if (failed) {
				failures.add(path);
			} else {
				failures.delete(path);
			}
			live.readError = failures.size > 0;
			const result = live.published;
			if (
				result &&
				!live.textRunning &&
				!!result.detailError !== live.readError
			) {
				result.detailError = live.readError;
				this.controls.searchDropdown.refreshStatus(result);
			}
		};
		live.status = status;
		// Retain the first page of verified snippets only for this result generation.
		const verified = new Map<SearchHit, SearchMatch[]>();
		const excerpts = new Map<SearchHit, Promise<SearchMatch[]>>();
		const details = (hit: SearchHit) => {
			const cached = verified.get(hit);
			if (cached && this.active === live) {
				return Promise.resolve(cached);
			}
			const read = excerpts.get(hit);
			if (read) {
				return read;
			}
			const request = source
				.details(query, hit, status)
				.catch(() => [])
				.then((fields) => {
					if (fields.length) {
						return fields;
					}
					// Never let an old failure evict a newer read after the list reopened.
					if (excerpts.get(hit) === request) {
						excerpts.delete(hit);
					}
					return nameDetails(terms, hit);
				});
			excerpts.set(hit, request);
			return request;
		};
		try {
			const indexed = await source.search(query);
			if (this.active !== live) {
				return;
			}
			const hits: SearchHit[] = [];
			const seen = new Set<string>();
			let changed = false;
			for (const hit of indexed) {
				const identity = key(hit);
				if (!this.keys.has(identity) || seen.has(identity)) {
					continue;
				}
				if (hit.needsVerification && source.verify) {
					const result = await source.verify(query, hit, status);
					if (this.active !== live) {
						return;
					}
					if (!result) {
						continue;
					}
					changed = true;
					hits.push(result.hit);
					if (verified.size < 32) {
						verified.set(result.hit, result.matches);
					}
				} else {
					hits.push(hit);
				}
				seen.add(identity);
			}
			if (changed) {
				hits.sort(compareHits);
			}
			let numbered: Set<string> | null | undefined;
			if (
				numbers.length &&
				source.numberedPaths &&
				this.options.aiSearchMode === "hybrid" &&
				this.usesModel(source)
			) {
				try {
					numbered = new Set(
						await source.numberedPaths(
							numbers,
							live.controller.signal,
						),
					);
				} catch {
					// Do not admit unverified semantic neighbors if the text snapshot has changed.
					numbered = null;
				}
			}
			return {
				query,
				hits,
				numbered,
				pending: false,
				error: source.error,
				storageError: source.storageError,
				details,
				clearDetails: () => excerpts.clear(),
			};
		} catch {
			return {
				query,
				hits: this.names,
				pending: false,
				error: true,
				details: (hit) => Promise.resolve(nameDetails(terms, hit)),
			};
		}
	}

	/** A warm hybrid answer has a short budget. Semantic-only waits for the current full index. */
	private requestModel(source: SearchSource, live: LiveQuery) {
		if (!source.semantic || live.modelJob) {
			return;
		}
		const state = modelState(source, "blink");
		const hybrid = this.options.aiSearchMode === "hybrid";
		if (state === "partial" || state === "failed") {
			live.modelFailed = true;
			live.textOnly = hybrid;
			return;
		}
		if (state === "preparing" && hybrid) {
			live.textOnly = true;
			return;
		}
		const wait = (live.modelWait ??= new ModelWait(() => {
			live.stopModel();
			live.textOnly = hybrid;
			live.modelFailed = !hybrid;
			this.display(source, live);
		}, "blink"));
		if (state === "preparing") {
			wait.progress(source.semanticProgress?.()?.done);
			return;
		}
		wait.start(hybrid ? 120 : undefined);
		const job = (live.modelJob = new AbortController());
		void this.readModel(source, live, job);
	}

	private async readModel(
		source: SearchSource,
		live: LiveQuery,
		job: AbortController,
	) {
		try {
			const reply = await source.semantic!(this.query, job.signal);
			if (job.signal.aborted || live.dirty) {
				return;
			}
			if (modelState(source, "blink") === "ready") {
				live.model = reply;
			} else {
				live.modelFailed = true;
			}
		} catch {
			if (job.signal.aborted || live.dirty) {
				return;
			}
			live.modelFailed = true;
		}
		live.modelJob = undefined;
		live.stopModel();
		this.display(source, live);
	}

	/** A model-only update must not discard loaded Blink rows or move their selection. */
	private modelStatus(
		source: SearchSource,
		live: LiveQuery,
		text: readonly SearchHit[],
	) {
		const deepState = modelState(source, "bge");
		const intent =
			!!source.deep &&
			!!source.deepDetails &&
			deepState !== "off" &&
			deepIntent(this.query, text, this.options, this.terms);
		live.incomplete = deepState === "partial" || deepState === "failed";
		const failedDeep = intent && (live.deepFailed || live.incomplete);
		const failed = live.modelFailed
			? "blink"
			: failedDeep
				? "bge"
				: undefined;
		const status: Partial<SearchResults> = {
			error: live.text?.error || source.error || !!failed,
			refreshing: live.refreshing,
			detailError: live.readError,
			issue: failed
				? {
						model: failed,
						coverage:
							modelState(source, failed) === "partial"
								? source.modelCoverage?.(failed)
								: undefined,
					}
				: undefined,
			retry: failed
				? () => {
						if (this.active !== live) {
							return;
						}
						if (failed === "blink") {
							live.textOnly = false;
						}
						source.retryModel?.(failed);
						if (
							this.active === live &&
							modelState(source, failed) !== "preparing"
						) {
							this.updateMatches();
						}
					}
				: undefined,
		};
		return { intent, failedDeep, status };
	}
	private updateDeepStatus(source: SearchSource, live: LiveQuery) {
		if (this.bgeAlone(source)) {
			this.display(source, live);
			return;
		}
		if (live.published && live.text) {
			const { status } = this.modelStatus(source, live, live.text.hits);
			Object.assign(live.published, status);
			this.controls.searchDropdown.refreshStatus(live.published);
		}
		this.refreshDeep(live);
	}

	/** Filter both snapshots before scoring, so a stale row cannot consume a result slot. */
	private display(source: SearchSource, live: LiveQuery) {
		const base = live.text;
		if (!base || this.active !== live) {
			return;
		}
		if (
			this.controls.searchDropdown.holdingRows &&
			(live.dirty || base.pending || source.pending) &&
			!source.error
		) {
			return;
		}
		if (
			live.modelJob &&
			!live.dirty &&
			this.options.aiSearchMode === "hybrid" &&
			!source.pending
		) {
			this.refreshDeep(live);
			return;
		}
		live.invalidated = false;
		const text = base.hits.filter((hit) => this.current(source, hit));
		if (
			this.names.length &&
			(source.pending || source.error) &&
			base.hits !== this.names
		) {
			const paths = new Set(text.map(key));
			for (const hit of this.names) {
				if (!paths.has(key(hit)) && this.current(source, hit)) {
					text.push(hit);
				}
			}
			if (text.length > paths.size) {
				text.sort(compareHits);
			}
		}
		const model =
			!live.textOnly &&
			this.usesModel(source) &&
			!live.modelFailed &&
			(!this.checkNumbers(source) || !!base.numbered);
		const waiting = model && !live.model;
		const bgeAlone = this.bgeAlone(source);
		const { intent, failedDeep, status } = this.modelStatus(
			source,
			live,
			text,
		);
		const common: SearchResults = {
			...base,
			pending: !!(
				source.pending ||
				base.pending ||
				live.textRunning ||
				live.textQueued ||
				waiting
			),
			...status,
		};
		if (!model) {
			this.publish({
				...common,
				hits: bgeAlone && intent && !failedDeep ? [] : text,
			});
			return;
		}
		const items = (live.model ?? []).filter(
			(item) =>
				this.keys.has(key({ kind: "file", path: item.path })) &&
				source.isCurrent?.(item) !== false,
		);
		const { hits, reasons } = mergeHits(
			base.query,
			text,
			items,
			this.options,
			base.numbered,
		);
		const seen = new Set(text);
		for (const [hit, item] of reasons) {
			if (!seen.has(hit)) {
				this.modelHits.set(hit, item);
			}
		}
		const signal = live.controller.signal;
		const refine =
			this.options.aiSearchMode === "hybrid" &&
			live.model &&
			source.hybridDetails
				? new Set(
						hits
							.slice(0, EXCERPT_WINDOW)
							.filter((hit) =>
								canRefineExcerpt(base.query, this.terms, hit),
							),
					)
				: undefined;
		this.publish({
			...common,
			hits,
			current: (hit) => {
				const item = reasons.get(hit);
				return (
					this.active === live &&
					this.current(source, hit) &&
					(!item ||
						!seen.has(hit) ||
						source.isCurrent?.(item) !== false)
				);
			},
			semanticProgress: waiting
				? (source.semanticProgress?.() ?? "waiting")
				: undefined,
			details: (hit) => {
				const item = reasons.get(hit);
				if (refine?.has(hit) && source.hybridDetails) {
					const hasText = seen.has(hit);
					return source
						.hybridDetails(
							base.query,
							hit,
							item,
							hasText,
							signal,
							live.status,
						)
						.catch(() => undefined)
						.then((matches) => {
							if (
								signal.aborted ||
								!this.current(source, hit) ||
								(hasText &&
									item &&
									source.isCurrent?.(item) === false)
							) {
								return [];
							}
							return matches?.length
								? matches
								: hasText
									? base.details(hit)
									: [];
						});
				}
				if (!item || !source.semanticDetails) {
					return base.details(hit);
				}
				return Promise.all([
					seen.has(hit)
						? base.details(hit)
						: Promise.resolve<SearchMatch[]>([]),
					source
						.semanticDetails(base.query, item, signal, live.status)
						.catch(() => undefined),
				]).then(([matches, reason]) => {
					if (
						!reason ||
						signal.aborted ||
						source.isCurrent?.(item) === false
					) {
						return matches;
					}
					return mergeExcerpts(base.query, matches, reason);
				});
			},
		});
	}

	private refreshDeep(live: LiveQuery) {
		const source = this.source;
		const base = live.text;
		const card = this.controls.searchDropdown.deep;
		const state = source && modelState(source, "bge");
		if (
			live.deepTimer !== undefined &&
			state !== "off" &&
			state !== "failed"
		) {
			return;
		}
		if (
			!source?.deep ||
			!source.deepDetails ||
			!base ||
			base.pending ||
			source.pending ||
			live.textRunning ||
			live.textQueued ||
			live.dirty ||
			live.deepFailed ||
			(state !== "preparing" && !canQuote(source))
		) {
			live.deep = undefined;
			this.deepHit = undefined;
			card.set(undefined);
			return;
		}
		if (!live.deep) {
			this.deepHit = undefined;
			const text = base.hits.filter((hit) => this.current(source, hit));
			if (!deepIntent(base.query, text, this.options, this.terms)) {
				card.set(undefined);
				return;
			}
			const request: DeepRequest = deepRequest(
				source,
				base.query,
				text,
				this.options,
				live.started,
				live.quoteActivation,
				(item) =>
					this.active === live &&
					live.deep === request &&
					this.keys.has(key({ kind: "file", path: item.path })) &&
					source.isCurrent?.(item) !== false,
				(hit, item, match) => {
					this.deepMatch = match;
					this.deepHit = hit;
					this.modelHits.set(hit, item);
				},
				() => {
					if (this.active !== live || live.deep !== request) {
						return;
					}
					live.deepFailed = true;
					this.updateDeepStatus(source, live);
				},
				live.status,
			);
			live.deep = request;
			live.deepConfirmed =
				state === "partial"
					? source.modelCoverage?.("bge")?.done
					: undefined;
		}
		card.set(live.deep, live.published?.hits);
	}

	private publish(results: SearchResults): void {
		const live = this.active;
		if (
			live &&
			!live.dirty &&
			results.semanticProgress &&
			!results.hits.length &&
			this.controls.searchDropdown.holdingRows
		) {
			// A semantic-only query can wait for Blink after the text worker completes.
			this.refreshDeep(live);
			return;
		}
		this.order = results.hits;
		const selected = this.selected;
		if (selected) {
			this.position = this.order.findIndex(
				(hit) => key(hit) === key(selected),
			);
			if (this.position === -1 && !results.pending && !results.error) {
				this.loseSelection(selected);
			}
		}
		this.controls.setSearchResults(results);
		if (live) {
			window.clearTimeout(live.highlightTimer);
			const delay = live.highlightAfter - performance.now();
			if (delay > 0 && !live.dirty) {
				live.highlightTimer = window.setTimeout(() => {
					if (this.active === live) {
						this.highlight(live);
					}
				}, delay);
			} else {
				this.highlight(live);
			}
		}
		if (this.active && this.indexed) {
			this.active.published = results;
			this.refreshDeep(this.active);
		}
	}

	/** Paint the latest ready list once typing pauses, or immediately on navigation. */
	private highlight(live: LiveQuery): void {
		window.clearTimeout(live.highlightTimer);
		live.highlightTimer = undefined;
		live.highlightAfter = 0;
		this.scene.setSearch(
			this.query,
			new Set(this.order.map((hit) => hit.path)),
		);
	}

	private activate(
		index: number,
		request?: OpenRequest,
		target = this.order[index]!,
	): void {
		const live = this.active;
		const published = live?.published;
		const deep =
			request?.match && request.match === this.deepMatch
				? this.deepHit
				: undefined;
		const current = () =>
			this.active === live &&
			(!this.indexed ||
				!this.source ||
				(this.current(this.source, target) &&
					(target === deep ||
						published?.current?.(target) !== false) &&
					(!deep ||
						(this.deepHit === deep &&
							this.current(this.source, deep)))));
		if (!live || !current()) {
			return;
		}
		if (live.highlightTimer !== undefined) {
			this.highlight(live);
		}
		const folded = new Set(this.layout.foldedFolders);
		const next = foldedAncestors(target.path, folded);
		if (target.kind === "folder" && folded.has(target.path)) {
			next.push(target.path);
		}
		const changePath = !sameFolderPaths(next, this.layout.searchReveals);
		const fit = !!request || target.kind === "folder" || changePath;
		this.cancelPendingFocus();
		this.selected = target;
		this.position = index;
		this.revision++;
		const finish = () =>
			this.finishActivation(target, fit, current, request);
		if (
			!changePath &&
			this.layout.status === "ready" &&
			this.scene.layoutAnchorElements(target)
		) {
			finish();
			return;
		}

		this.viewport.rememberSearchOrigin();
		const pending = new AbortController();
		this.pendingFocus = pending;
		const signal = AbortSignal.any([this.signal, pending.signal]);
		this.scene.keyboard.watchFocusHandoff(
			() => this.cancelPendingFocus(),
			signal,
		);
		void this.focusAfterReveal(next, pending, signal, finish);
	}

	/** Opening is explicit. Traversal never opens a file, even when a reveal fails. */
	private finishActivation(
		target: SearchHit,
		fit: boolean,
		current: () => boolean,
		request?: OpenRequest,
	): void {
		if (!current()) {
			return;
		}
		const focused =
			this.layout.status === "ready" &&
			this.viewport.focusSearchMatch(target, fit);
		if (!request) {
			if (!focused) {
				const current = this.scene.keyboard.itemAt(
					this.scene.svg.ownerDocument.activeElement,
				);
				this.position = current
					? this.order.findIndex((hit) => key(hit) === key(current))
					: -1;
				this.selected = this.order[this.position];
			}
			return;
		}
		if (!focused) {
			this.controls.restoreSearchSelection(target, request.match);
		}
		if (target.kind !== "file") {
			return;
		}
		const revision = this.revision;
		const document = this.scene.svg.ownerDocument;
		const origin = document.activeElement;
		this.openFile(target.path, request.newLeaf, request.match, {
			cardUnavailable: !focused,
			isCurrent: () =>
				!this.signal.aborted &&
				this.revision === revision &&
				current() &&
				this.scene.svg.ownerDocument === document &&
				document.activeElement === origin &&
				!this.menuOpen?.(),
		});
	}

	/** Retain the requested result if a newer vault snapshot supersedes its layout. */
	private async focusAfterReveal(
		ancestors: readonly string[],
		pending: AbortController,
		signal: AbortSignal,
		finish: () => void,
	): Promise<void> {
		try {
			do {
				await this.layout.revealFolders(ancestors);
				if (signal.aborted) {
					return;
				}
			} while (this.layout.status === "busy");
			if (this.layout.status === "failed") {
				this.layout.restoreAppliedReveals();
			}
		} finally {
			if (this.pendingFocus === pending) {
				this.cancelPendingFocus();
			}
		}
		finish();
	}

	cancelPendingFocus(): void {
		this.pendingFocus?.abort();
		this.pendingFocus = undefined;
	}

	/** Recover only when the vanished result still owns keyboard navigation. */
	private loseSelection(selected: SearchHit): void {
		const { keyboard, svg } = this.scene;
		const doc = svg.ownerDocument;
		const item = keyboard.itemAt(doc.activeElement);
		const restoreFocus =
			keyboard.isBrowsingMatches &&
			item?.kind === selected.kind &&
			item.path === selected.path &&
			doc.activeElement === (item.folderLabel ?? item.target) &&
			doc.hasFocus() &&
			!this.menuOpen?.();
		if (this.pendingFocus || restoreFocus) {
			this.controls.searchDropdown.requireChoice();
		}
		if (restoreFocus) {
			this.controls.focusSearch();
		}
		void this.endNavigation();
	}

	private endNavigation(): Promise<void> | undefined {
		this.scene.keyboard.endSearchNavigation();
		this.revision++;
		this.cancelPendingFocus();
		this.position = -1;
		this.selected = undefined;
		if (this.layout.searchReveals.length) {
			return this.layout.revealFolders([]);
		}
		return undefined;
	}
}
