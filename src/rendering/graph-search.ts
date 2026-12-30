import { allowSemantic, mergeHits, mergeExcerpts } from "../search/hybrid";
import {
	defaultAiSearch,
	sameAiOptions,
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
	type SearchSource,
	type SearchUpdate,
	type SemanticHit,
	type SearchHit,
	type SearchMatch,
	type SearchResults,
	type SearchTarget,
} from "../search/types";
import { rankTargets, nameDetails, compareHits } from "../search/engine-names";
import { parseQuery, type SearchTerm } from "../search/engine-query";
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

/** Independent snapshots share a lifetime, but neither channel cancels the other. */
class LiveQuery {
	readonly controller = new AbortController();
	text?: SearchResults;
	model?: SemanticHit[];
	textRunning = false;
	modelRunning = false;
	textQueued = false;
	modelQueued = false;
	modelFailed = false;
	frame?: number;
	invalidated = false;

	cancel() {
		this.controller.abort();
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
	private keys = new Set<string>();
	private order: readonly SearchHit[] = [];
	private selected?: SearchHit;
	private unsubscribe?: () => void;
	private active?: LiveQuery;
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
	}

	private stop(): void {
		this.active?.cancel();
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
		const changed = !sameAiOptions(options, this.options);
		this.options = options;
		if (
			this.indexed === enabled &&
			sameFolderPaths(this.excluded, excluded)
		) {
			if (changed && this.query) {
				this.updateMatches();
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
		this.targets = undefined;
		this.keys.clear();
		if (this.query) {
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
		this.updateMatches();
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

	/** Resolve by path rather than row number: late results may have changed the order. */
	open(hit: SearchHit, newLeaf: boolean, match?: SearchMatch): void {
		const index = this.order.findIndex((item) => key(item) === key(hit));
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

	private updateMatches(refresh = false): void {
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
		this.display(source, live);
		window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => {
			this.timer = undefined;
			void this.requestSearch(source, live, false);
		}, 55);
	}

	/** Debounce input only. Coalesce index updates without restarting a live query. */
	private refresh(source: SearchSource, update?: SearchUpdate): void {
		const live = this.active;
		if (!live || !this.query || !this.indexed || this.signal.aborted) {
			return;
		}
		if (update?.kind === "reset") {
			this.updateMatches();
			return;
		}
		if (update?.kind === "invalidate") {
			if (update.removed.size) {
				this.invalidateSelection((hit) => update.removed.has(hit.path));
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
			this.display(source, live);
			return;
		}
		if (update?.kind === "semantic") {
			if (this.usesModel(source)) {
				void this.requestModel(source, live, true);
			}
			return;
		}
		void this.requestSearch(source, live, true);
	}

	private usesModel(source: SearchSource) {
		return (
			!!source.semantic &&
			!source.semanticFailure?.() &&
			source.semanticAvailable?.() !== false &&
			allowSemantic(this.query, this.terms, this.options)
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
		refresh: boolean,
	): Promise<void> {
		if (live.textRunning) {
			live.textQueued = true;
			return;
		}
		live.textRunning = true;
		try {
			const text = await this.runQuery(source, live);
			if (this.active !== live || !text) {
				return;
			}
			live.text = text;
			live.textRunning = false;
			if (this.usesModel(source)) {
				void this.requestModel(source, live, refresh);
			}
			this.display(source, live);
		} finally {
			live.textRunning = false;
			if (this.active === live && live.textQueued) {
				live.textQueued = false;
				void this.requestSearch(source, live, true);
			}
		}
	}

	/** Verify literal phrases only against the exact source revision that matched. */
	private async runQuery(
		source: SearchSource,
		live: LiveQuery,
	): Promise<SearchResults | undefined> {
		const query = this.query;
		const terms = this.terms;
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
				.details(query, hit)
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
					const result = await source.verify(query, hit);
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
			return {
				query,
				hits,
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

	private async requestModel(
		source: SearchSource,
		live: LiveQuery,
		refresh: boolean,
	) {
		if (!source.semantic || !this.usesModel(source)) {
			return;
		}
		if (live.modelRunning) {
			live.modelQueued = true;
			return;
		}
		live.modelRunning = true;
		try {
			live.model = await source.semantic(
				this.query,
				live.controller.signal,
				refresh,
			);
			live.modelFailed = false;
		} catch {
			live.model = undefined;
			live.modelFailed = true;
		} finally {
			live.modelRunning = false;
			if (this.active === live) {
				this.display(source, live);
				if (live.modelQueued) {
					live.modelQueued = false;
					void this.requestModel(source, live, true);
				}
			}
		}
	}

	/** Filter both snapshots before scoring, so a stale row cannot consume a result slot. */
	private display(source: SearchSource, live: LiveQuery) {
		const base = live.text;
		if (!base || this.active !== live) {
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
		const model = this.usesModel(source) && !live.modelFailed;
		const waiting =
			model &&
			(live.modelRunning ||
				live.modelQueued ||
				!live.model ||
				source.semanticPending?.());
		const common = {
			...base,
			pending: !!(
				source.pending ||
				base.pending ||
				live.textRunning ||
				live.textQueued ||
				waiting
			),
			error:
				base.error ||
				source.error ||
				(allowSemantic(this.query, this.terms, this.options) &&
					(source.semanticFailure?.() ||
						live.modelFailed ||
						(model &&
							!waiting &&
							source.semanticReady?.() === false))),
		};
		if (!model) {
			this.publish({ ...common, hits: text });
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
		);
		const seen = new Set(text);
		for (const [hit, item] of reasons) {
			if (!seen.has(hit)) {
				this.modelHits.set(hit, item);
			}
		}
		const signal = live.controller.signal;
		this.publish({
			...common,
			hits,
			details: (hit) => {
				const item = reasons.get(hit);
				if (!item || !source.semanticDetails) {
					return base.details(hit);
				}
				return Promise.all([
					seen.has(hit)
						? base.details(hit)
						: Promise.resolve<SearchMatch[]>([]),
					source
						.semanticDetails(base.query, item, signal)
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

	private publish(results: SearchResults): void {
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
		this.scene.setSearch(
			this.query,
			new Set(this.order.map((hit) => hit.path)),
		);
		this.controls.setSearchResults(results);
	}

	private activate(index: number, request?: OpenRequest): void {
		const target = this.order[index]!;
		if (this.indexed && this.source && !this.current(this.source, target)) {
			return;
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
		const finish = () => this.finishActivation(target, fit, request);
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
		request?: OpenRequest,
	): void {
		if (this.indexed && this.source && !this.current(this.source, target)) {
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
				(!this.indexed ||
					!this.source ||
					this.current(this.source, target)) &&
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
