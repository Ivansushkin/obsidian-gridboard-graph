import { displayTitle, getFileExtension, getFileType } from "../file-types";
import type { Messages, Translate } from "../i18n";
import type { SearchHit, SearchMatch, SearchResults } from "../search/types";
import { samePassage, type DeepQuote } from "../search/deep";
import { DeepCard } from "./deep-card";
import type { GraphDom } from "./dom";

export interface SearchActions {
	query(value: string): void;
	resumeSearch(): void;
	focusSearchHit(path?: string): void;
	openSearchHit(hit: SearchHit, newLeaf: boolean, match?: SearchMatch): void;
}

const fieldNames = {
	heading: "searchHeading",
	text: "searchText",
	property: "searchProperty",
	alias: "searchAlias",
	tag: "searchTag",
	link: "searchLink",
	path: "searchPath",
} satisfies Record<string, keyof Messages>;

interface Row {
	hit: SearchHit;
	fragment?: SearchMatch;
	height?: number;
}

function rowKey(hit: SearchHit): string {
	return hit.kind + ":" + hit.path;
}

/** null means the chosen fragment vanished. Do not silently use the first one. */
interface Choice {
	hit: SearchHit;
	fragment?: SearchMatch | null;
}

/** Prefer the original address, allowing moved text only when it is unique. */
function fragmentIndex(matches: SearchMatch[], previous: SearchMatch): number {
	const candidates = matches.filter(
		(match) =>
			match.kind === previous.kind &&
			match.label === previous.label &&
			match.propertyKey === previous.propertyKey &&
			match.text === previous.text &&
			match.canvas?.id === previous.canvas?.id &&
			match.canvas?.kind === previous.canvas?.kind,
	);
	const exact = candidates.filter(
		(match) => match.offset === previous.offset,
	);
	const unique = exact.length === 1 ? exact : candidates;
	return unique.length === 1 ? matches.indexOf(unique[0]!) : -1;
}

// Only unmeasured rows use the height of a name and a path.
const COMPACT_HEIGHT = 62;
const OVERSCAN = 2;
const PROGRESS_DELAY = 250;

/** Keep input focus while navigating a bounded window of results and fragments. */
export class SearchDropdown {
	readonly deep: DeepCard;
	private readonly status: HTMLElement;
	private readonly count: HTMLElement;
	private readonly popup: HTMLElement;
	private readonly grid: HTMLElement;
	private readonly message: HTMLElement;
	private readonly retry: HTMLButtonElement;
	private readonly body: HTMLElement;
	private readonly rendered = new Map<number, HTMLElement>();
	private results?: SearchResults;
	private rows: Row[] = [];
	private offsets = [0];
	private measureFrame?: number;
	private measurePending = false;
	private measured = new WeakSet<HTMLElement>();
	private remeasure = false;
	private pendingQuery?: string;
	private composing = false;
	private quote?: DeepQuote;
	private readonly links = new WeakMap<HTMLElement, DeepQuote>();
	// Only undefined (a fresh query) lets Enter default to the first hit.
	private choice?: Choice | null;
	private selected = -1;
	private restoreMore = false;
	private readonly requests = new Map<SearchHit, Promise<SearchMatch[]>>();
	private pointerY?: number;
	// A manual scroll (null) takes precedence even while the chosen row is absent.
	private choiceOffset?: number | null;
	private restoredScroll?: number;
	private progressTimer?: number;
	private showProgress = false;
	private expanded?: SearchHit;
	private listening?: Document;
	private readonly details = new WeakMap<HTMLElement, SearchMatch[]>();
	private readonly shortened = new WeakMap<HTMLElement, SearchMatch>();

	constructor(
		private readonly dom: GraphDom,
		private readonly panel: HTMLElement,
		private readonly input: HTMLInputElement,
		id: string,
		private readonly actions: SearchActions,
		private readonly t: Translate,
		private readonly signal: AbortSignal,
	) {
		this.status = dom.html("div", "gg-accessible-text", panel);
		this.status.setAttribute("role", "status");
		this.count = dom.html("span", "gg-search-count", panel);
		this.count.setAttribute("aria-hidden", "true");
		this.popup = dom.html("div", "gg-search-popup", panel);
		this.message = dom.html("div", "gg-search-message", this.popup);
		this.retry = dom.html(
			"button",
			"gg-button gg-search-retry",
			this.message,
		);
		this.retry.remove();
		this.retry.type = "button";
		this.retry.addEventListener("mousedown", (e) => e.preventDefault(), {
			signal,
		});
		this.retry.addEventListener(
			"click",
			() => {
				this.input.focus({ preventScroll: true });
				this.results?.retry?.();
			},
			{ signal },
		);
		this.grid = dom.html("div", "gg-search-results", this.popup);
		this.grid.setAttribute("role", "grid");
		this.grid.tabIndex = -1;
		this.grid.id = id + "-search-results";
		this.body = dom.html("div", "gg-search-rows", this.grid);
		this.body.setAttribute("role", "rowgroup");
		this.deep = new DeepCard(
			dom,
			this.popup,
			t,
			(hit) =>
				this.results
					? this.loadDetails(this.results, hit)
					: Promise.resolve([]),
			(quote, newLeaf) => {
				if (this.composing) {
					return;
				}
				this.close();
				this.actions.openSearchHit(quote.hit, newLeaf, quote.match);
			},
			() => this.updateStatus(),
			(hit) => this.results?.current?.(hit) !== false,
			(quote) => this.shareQuote(quote),
			input,
		);
		input.setAttribute("role", "combobox");
		input.setAttribute("aria-autocomplete", "list");
		input.setAttribute("aria-haspopup", "grid");
		input.setAttribute("aria-controls", this.grid.id);
		this.close();

		const query = () => {
			const value = input.value.trim();
			actions.query(value);
			this.show();
		};
		input.addEventListener(
			"input",
			(event) => {
				if (
					!this.composing &&
					!("isComposing" in event && event.isComposing)
				) {
					query();
				}
			},
			{ signal },
		);
		input.addEventListener(
			"compositionstart",
			() => {
				this.composing = true;
			},
			{ signal },
		);
		input.addEventListener(
			"compositionend",
			() => {
				this.composing = false;
				query();
			},
			{ signal },
		);
		input.addEventListener(
			"focus",
			() => {
				if (this.grid.hidden) {
					this.show();
				}
			},
			{ signal },
		);
		input.addEventListener("click", () => this.show(), { signal });
		panel.addEventListener("keydown", (event) => this.keyDown(event), {
			signal,
		});
		panel.addEventListener(
			"focusout",
			(event) => {
				if (
					event.relatedTarget &&
					!panel.contains(event.relatedTarget as Node)
				) {
					this.close();
				}
			},
			{ signal },
		);
		// Moving rows under a stationary pointer must not select the first hit.
		this.grid.addEventListener(
			"pointermove",
			(event) => {
				if (event.pointerType !== "touch") {
					this.focusRow(event.target, event.clientY);
				}
			},
			{ signal },
		);
		this.grid.addEventListener(
			"focusin",
			(event) => this.focusRow(event.target),
			{ signal },
		);
		this.grid.addEventListener(
			"pointerleave",
			() => {
				if (this.pointerY !== undefined) {
					this.choose(-1);
					this.pointerY = undefined;
					this.render();
				}
			},
			{ signal },
		);
		this.grid.addEventListener(
			"wheel",
			() => {
				if (this.choice) {
					this.choiceOffset = null;
				}
			},
			{ signal, passive: true },
		);
		this.grid.addEventListener(
			"scroll",
			() => {
				const restored = this.grid.scrollTop === this.restoredScroll;
				this.restoredScroll = undefined;
				if (!restored && this.choice) {
					this.choiceOffset = null;
				}
				// A wheel scroll can change the hovered result without moving the pointer.
				if (!restored && this.pointerY !== undefined) {
					const y =
						this.pointerY - this.grid.getBoundingClientRect().top;
					const index = this.rowAt(this.grid.scrollTop + y);
					this.choose(
						y >= 0 && y < this.grid.clientHeight && this.rows[index]
							? index
							: -1,
					);
				}
				this.render();
			},
			{ signal },
		);
		this.grid.addEventListener(
			"mousedown",
			(event) => {
				if ((event.target as Element).closest("button")) {
					event.preventDefault();
				}
			},
			{ signal },
		);
		this.grid.addEventListener(
			"click",
			(event) => {
				const target = event.target as Element;
				const row = target.closest<HTMLElement>("[data-index]");
				if (!row || this.pendingQuery || this.composing) {
					return;
				}
				const index = Number(row.dataset.index);
				if (target.closest(".gg-search-quote-link")) {
					if (
						this.deep.actionable &&
						this.links.get(row)?.current()
					) {
						this.deep.focus();
					}
				} else if (target.closest(".gg-search-more")) {
					this.toggle(index);
				} else {
					this.open(index, event.ctrlKey || event.metaKey);
				}
			},
			{ signal },
		);
		// Fitting a pair can change the grid height. Defer those writes beyond
		// the observer turn and retry shortened rows only when the width changes.
		let resizeFrame: number | undefined,
			width = 0;
		const resize = new ResizeObserver(() => {
			if (resizeFrame !== undefined) {
				return;
			}
			resizeFrame = window.requestAnimationFrame(() => {
				resizeFrame = undefined;
				if (this.grid.hidden) {
					return;
				}
				const next = this.grid.clientWidth;
				if (next !== width) {
					width = next;
					this.restorePairs();
				}
				this.render();
				if (this.quote) {
					this.shareQuote(this.quote);
				}
				this.scheduleMeasure();
			});
		});
		resize.observe(this.grid);
		resize.observe(this.deep.root);
		signal.addEventListener(
			"abort",
			() => {
				resize.disconnect();
				if (resizeFrame !== undefined) {
					window.cancelAnimationFrame(resizeFrame);
				}
				window.clearTimeout(this.progressTimer);
				if (this.measureFrame !== undefined) {
					window.cancelAnimationFrame(this.measureFrame);
				}
				this.close();
			},
			{ once: true },
		);
	}

	private readonly outside = (event: Event) => {
		if (!event.composedPath().includes(this.panel)) {
			this.close();
		}
	};

	clear(): void {
		this.input.value = "";
		this.actions.query("");
		this.input.focus({ preventScroll: true });
	}

	invalidateChoice(missing: (hit: SearchHit) => boolean): void {
		const hit = this.choice?.hit;
		if (hit && missing(hit)) {
			this.requireChoice();
		}
	}

	/** Enter requires a fresh selection after a result disappears. */
	requireChoice(): void {
		this.choice = null;
		this.selected = -1;
		this.restoreMore = false;
		this.choiceOffset = undefined;
		this.pointerY = undefined;
		this.render();
	}

	show(): void {
		if (!this.input.value.trim() || this.signal.aborted) {
			return;
		}
		const document = this.panel.ownerDocument;
		if (document !== this.listening) {
			this.listening?.removeEventListener(
				"pointerdown",
				this.outside,
				true,
			);
			this.listening = document;
			document.addEventListener("pointerdown", this.outside, true);
		}
		this.popup.hidden = false;
		this.grid.hidden = false;
		this.input.setAttribute("aria-expanded", "true");
		this.deep.show();
		this.render();
	}

	private close(keepSelection = false): void {
		this.deep.close();
		// Once a result vanishes, closing the popup must not enable an implicit open.
		if (this.selected < 0 && this.choice) {
			this.choice = null;
		} else if (keepSelection && this.choice?.fragment) {
			// A closed list no longer refreshes excerpt details.
			this.choice = { hit: this.choice.hit, fragment: null };
		} else if (!keepSelection && this.selected >= 0) {
			this.choice = undefined;
			this.selected = -1;
		}
		this.restoreMore = false;
		this.requests.clear();
		this.results?.clearDetails?.();
		if (this.expanded) {
			this.expanded = undefined;
			this.rows = this.rows.filter((row) => !row.fragment);
			this.updateSize();
		}
		this.pointerY = undefined;
		this.actions.focusSearchHit();
		this.choiceOffset = undefined;
		this.restoredScroll = undefined;
		this.listening?.removeEventListener("pointerdown", this.outside, true);
		this.listening = undefined;
		this.popup.hidden = true;
		this.grid.hidden = true;
		this.input.setAttribute("aria-expanded", "false");
		this.input.removeAttribute("aria-activedescendant");
		this.clearRows();
	}

	private clearRows(): void {
		if (
			!this.grid.hidden &&
			this.grid.contains(this.grid.ownerDocument.activeElement)
		) {
			this.restoreMore =
				!!this.choice &&
				!!this.grid.ownerDocument.activeElement?.matches(
					".gg-search-more",
				);
			this.input.focus({ preventScroll: true });
		}
		this.rendered.clear();
		this.body.replaceChildren();
	}

	get holdingRows(): boolean {
		return !!this.pendingQuery && this.rows.length > 0;
	}

	/** Freeze visible rows while revoking all actions from the preceding input. */
	beginPending(query: string): void {
		this.pendingQuery = query;
		this.deep.set(undefined);
		this.requests.clear();
		this.pointerY = undefined;
		this.actions.focusSearchHit();
		this.input.removeAttribute("aria-activedescendant");
		this.grid.setAttribute("aria-disabled", "true");
		this.progress(true, true);
		this.updateStatus();
	}

	/** Pending rows cannot be opened, but an invalidated snippet must still disappear. */
	prunePending(stale: (hit: SearchHit) => boolean): void {
		if (!this.pendingQuery || !this.results) {
			return;
		}
		const hits = this.results.hits.filter((hit) => !stale(hit));
		if (hits.length !== this.results.hits.length) {
			this.choice = undefined;
			this.results = { ...this.results, hits };
			this.reconcile(this.results, undefined, true);
		}
	}

	/** Preserve the active path and scroll anchor when another source adds hits. */
	update(results: SearchResults): void {
		const same =
			!this.pendingQuery && this.results?.query === results.query;
		const pending = this.pendingQuery === results.query;
		this.pendingQuery = undefined;
		this.grid.removeAttribute("aria-disabled");
		if (!same && !pending) {
			this.deep.set(undefined);
		}
		if (!same) {
			this.choice = undefined;
			this.restoreMore = false;
			this.pointerY = undefined;
		}
		this.requests.clear();
		const scroll = this.grid.scrollTop;
		if (!this.choice) {
			this.choiceOffset = undefined;
		} else if (
			this.selected >= 0 &&
			typeof this.choiceOffset !== "number" &&
			this.offsets[this.selected + 1]! > scroll &&
			this.offsets[this.selected]! < scroll + this.grid.clientHeight
		) {
			this.choiceOffset = this.offsets[this.selected]! - scroll;
		}
		const expanded = same ? this.expanded : undefined;
		this.results = results;
		this.progress(results.pending, !same && !pending);
		this.reconcile(results, expanded, same);
	}

	private progress(pending: boolean, reset: boolean): void {
		if (reset || !pending) {
			window.clearTimeout(this.progressTimer);
			this.progressTimer = undefined;
		}
		if (!pending) {
			this.showProgress = false;
		}
		if (pending && !this.showProgress && this.progressTimer === undefined) {
			// A quick worker reply must never insert a transient row above the hits.
			this.progressTimer = window.setTimeout(() => {
				this.progressTimer = undefined;
				this.showProgress = true;
				this.updateStatus();
			}, PROGRESS_DELAY);
		}
		this.grid.setAttribute("aria-busy", String(pending));
	}

	/** Revisit exactly the requested hit after a failed layout without opening it again. */
	restoreSelection(hit: SearchHit, match?: SearchMatch): void {
		if (!this.results || this.grid.hidden) {
			return;
		}
		this.pointerY = undefined;
		this.choiceOffset = undefined;
		this.choice = { hit, fragment: match ?? null };
		this.reconcile(this.results);
	}

	/** A temporary name-only result must not end a full-text selection. */
	private reconcile(
		results: SearchResults,
		expanded?: SearchHit,
		preserveScroll = false,
	): void {
		const previous = this.rows;
		const heights = new Map<string, number>();
		for (const { hit, fragment, height } of previous) {
			if (!fragment && height) {
				heights.set(rowKey(hit), height);
			}
		}
		this.rows = results.hits.map((hit) => ({
			hit,
			height: heights.get(rowKey(hit)),
		}));
		this.expanded = undefined;
		const choice = this.choice;
		const owner = choice ? this.find(choice.hit) : -1;
		this.selected = choice?.fragment ? -1 : owner;
		if (choice && owner < 0) {
			this.pointerY = undefined;
			if (this.grid.hidden || (!results.pending && !results.error)) {
				this.choiceOffset = undefined;
				this.choice = null;
				this.restoreMore = false;
			}
		}
		if (!results.query) {
			this.close();
		}
		if (this.hasChoiceAnchor()) {
			this.updateSize();
		} else {
			// Until fragments resolve, keep the old top row if it still exists.
			const scroll = this.grid.scrollTop;
			const top = this.rowAt(scroll);
			const inset = scroll - this.offsets[top]!;
			const anchor =
				preserveScroll && top > 0 ? previous[top]?.hit : undefined;
			this.updateSize();
			const position = anchor ? this.find(anchor) : -1;
			if (position >= 0 || !anchor) {
				this.grid.scrollTop =
					position < 0
						? 0
						: this.offsets[position]! +
							Math.min(
								inset,
								(this.rows[position]!.height ??
									COMPACT_HEIGHT) - 1,
							);
			}
		}
		const index = choice?.fragment
			? owner
			: expanded && !(choice && owner < 0)
				? this.find(expanded)
				: -1;
		const hit = this.rows[index]?.hit;
		this.expanded = hit;
		this.updateStatus();
		this.revealSelection();
		this.replaceRows(previous);
		this.restoredScroll = this.grid.scrollTop;
		if (hit && !this.grid.hidden) {
			const request = this.loadDetails(results, hit);
			void request.then((matches) => {
				if (
					this.requests.get(hit) === request &&
					this.results === results &&
					this.expanded === hit &&
					!this.grid.hidden &&
					!this.signal.aborted
				) {
					this.expand(index, matches);
				}
			});
		}
	}

	/** Share one read per hit between the visible row and its expanded fragments. */
	private loadDetails(
		results: SearchResults,
		hit: SearchHit,
	): Promise<SearchMatch[]> {
		let request = this.requests.get(hit);
		if (!request) {
			request = results.details(hit).catch(() => []);
			this.requests.set(hit, request);
		}
		return request;
	}

	private find(hit: SearchHit): number {
		return this.rows.findIndex(
			(row) => row.hit.path === hit.path && row.hit.kind === hit.kind,
		);
	}

	localize(): void {
		this.deep.localize();
		this.grid.setAttribute("aria-label", this.t("searchLabel"));
		this.updateStatus();
		this.clearRows();
		this.revealSelection();
		this.render();
		// Dropping the previous rows can clamp the scroll position asynchronously.
		this.restoredScroll = this.grid.scrollTop;
	}

	/** Explain a slow first match without inserting a progress row above clickable hits. */
	refreshStatus(result: SearchResults) {
		if (result === this.results && !this.pendingQuery) {
			this.updateStatus();
		}
	}
	private updateStatus(): void {
		const result: Partial<SearchResults> | undefined = this.pendingQuery
			? {
					query: this.pendingQuery,
					hits: this.results?.hits ?? [],
					pending: true,
				}
			: this.results;
		const count = result?.hits?.length ?? 0;
		const pass = result?.semanticProgress;
		const activity = this.showProgress
			? pass && pass !== "waiting"
				? this.t("aiIndexing", { done: pass.done, total: pass.total })
				: this.t("searchIndexing")
			: "";
		const issue = result?.issue;
		const coverage = issue?.coverage;
		const progress = issue
			? (issue.model === "bge" ? "BGE" : "Blink") +
				" · " +
				(coverage
					? this.t("aiCoverage", {
							done: coverage.done,
							total: coverage.total,
						})
					: this.t("searchIncomplete"))
			: result?.error
				? this.t("searchIncomplete")
				: result?.detailError
					? this.t("searchReadFailure")
					: result?.query &&
						  !result.pending &&
						  !count &&
						  !this.deep.suppressesEmpty
						? this.t("searchNoMatches")
						: pass && !count
							? activity
							: "";
		const message = [
			progress,
			result?.detailError && (result.error || issue)
				? this.t("searchReadFailure")
				: "",
			result?.refreshing ? this.t("searchRefreshing") : "",
			result?.storageError ? this.t("searchStorageError") : "",
		]
			.filter(Boolean)
			.join(" · ");
		const label = result?.query
			? [
					count ? this.t("searchMatchCount", { count }) : "",
					message,
					progress === activity ? "" : activity,
				]
					.filter(Boolean)
					.join(" · ")
			: "";
		if (this.status.textContent !== label) {
			this.status.textContent = label;
		}
		this.message.title = message;
		if (result?.retry) {
			this.retry.textContent = this.t("aiRetry");
			if (!this.retry.parentElement) {
				this.message.textContent = message;
				this.message.append(this.retry);
			} else {
				this.message.firstChild!.textContent = message;
			}
		} else {
			if (
				!this.grid.hidden &&
				this.retry.ownerDocument.activeElement === this.retry
			) {
				this.input.focus({ preventScroll: true });
			}
			this.message.textContent = message;
		}
		const value =
			result?.query &&
			(count || (!result.pending && !this.deep.suppressesEmpty))
				? String(count)
				: "";
		const counter = this.showProgress ? value + "…" : value;
		this.count.textContent = counter;
		this.panel.classList.toggle("has-count", counter !== "");
		this.count.title = label;
		this.popup.classList.toggle(
			"is-empty",
			!message && !count && !this.deep.suppressesEmpty,
		);
	}

	private updateSize(): void {
		let total = 0;
		this.offsets = [0];
		for (const row of this.rows) {
			total += row.height ?? COMPACT_HEIGHT;
			this.offsets.push(total);
		}
		this.body.style.height = total + "px";
		this.grid.setAttribute("aria-rowcount", String(this.rows.length));
	}

	private restorePairs() {
		for (const [index, element] of this.rendered) {
			if (this.links.has(element) || !this.shortened.delete(element)) {
				continue;
			}
			const button =
				element.querySelector<HTMLElement>(".gg-search-open");
			if (button) {
				this.describe(
					button,
					this.rows[index]!,
					this.details.get(element)?.[0],
				);
			}
		}
	}

	/** Keep the focus sentence visible when a preceding sentence would push it below the line clamp. */
	private fitPair(element: HTMLElement, row: Row) {
		const match = this.details.get(element)?.[0];
		if (
			!match ||
			match.focusOffset === undefined ||
			match.offset === undefined ||
			match.offset === match.focusOffset ||
			this.shortened.has(element) ||
			this.links.has(element)
		) {
			return;
		}
		const snippet =
			element.querySelector<HTMLElement>(".gg-search-snippet");
		const button = element.querySelector<HTMLElement>(".gg-search-open");
		if (!snippet || !button) {
			return;
		}
		if (
			snippet.clientHeight
				? snippet.scrollHeight <= snippet.clientHeight
				: match.text.length <= 100
		) {
			return;
		}
		const delta = match.focusOffset - match.offset;
		const short: SearchMatch = {
			...match,
			offset: match.focusOffset,
			text: match.text.slice(delta),
			ranges: match.ranges
				.filter(([from]) => from >= delta)
				.map(([from, to]) => [from - delta, to - delta]),
		};
		this.shortened.set(element, short);
		this.describe(button, row, short);
	}

	/** Batch reads after detail replies, preserving the scroll anchor as snippets wrap. */
	private scheduleMeasure(): void {
		if (this.measurePending || this.grid.hidden || this.signal.aborted) {
			return;
		}
		this.measurePending = true;
		// Commit newly mounted rows before the next paint, even if a keyboard event
		// arrives in that frame. Existing rows get at most one measurement per frame.
		if (this.measureFrame === undefined) {
			this.measureFrame = window.requestAnimationFrame(() => {
				this.measureFrame = undefined;
				this.measured = new WeakSet();
				if (this.remeasure) {
					this.remeasure = false;
					this.scheduleMeasure();
				}
			});
		}
		queueMicrotask(() => {
			this.measurePending = false;
			if (this.grid.hidden || this.signal.aborted) {
				return;
			}
			let changed = false;
			for (const [index, element] of this.rendered) {
				const row = this.rows[index]!;
				// Skip a temporary name-only placeholder while reloading a known excerpt.
				if (!row.fragment && !this.details.has(element)) {
					continue;
				}
				if (this.measured.has(element)) {
					this.remeasure = true;
					continue;
				}
				this.measured.add(element);
				this.fitPair(element, row);
				const height = element.offsetHeight;
				if (height && height !== (row.height ?? COMPACT_HEIGHT)) {
					row.height = height;
					changed = true;
				}
			}
			if (!changed) {
				return;
			}
			const scroll = this.grid.scrollTop;
			const anchored = this.hasChoiceAnchor();
			const anchor = anchored ? -1 : this.rowAt(scroll);
			const inset = anchored ? 0 : scroll - this.offsets[anchor]!;
			const keepSelection =
				anchored ||
				(this.selected >= anchor &&
					this.offsets[this.selected + 1]! <=
						scroll + this.grid.clientHeight);
			this.updateSize();
			for (const [index, element] of this.rendered) {
				element.style.top = this.offsets[index]! + "px";
			}
			if (!anchored) {
				this.grid.scrollTop =
					this.offsets[anchor]! +
					Math.min(
						inset,
						(this.rows[anchor]?.height ?? COMPACT_HEIGHT) - 1,
					);
				this.restoredScroll = this.grid.scrollTop;
			}
			if (keepSelection) {
				this.revealSelection();
			}
			this.render();
		});
	}

	/** Resolve a vertical coordinate without measuring or mounting offscreen rows. */
	private rowAt(y: number): number {
		let low = 0;
		let high = this.offsets.length - 1;
		while (low < high) {
			const mid = Math.floor((low + high) / 2);
			if (this.offsets[mid + 1]! <= y) {
				low = mid + 1;
			} else {
				high = mid;
			}
		}
		return low;
	}

	/** Keep the mounted row for each surviving file or folder across result generations. */
	private replaceRows(previous: readonly Row[]): void {
		const reuse = new Map<string, HTMLElement>();
		for (const [index, element] of this.rendered) {
			const row = previous[index];
			if (row && !row.fragment) {
				reuse.set(rowKey(row.hit), element);
			} else {
				element.remove();
			}
		}
		const focused = this.grid.ownerDocument.activeElement;
		if (this.grid.contains(focused)) {
			this.restoreMore =
				!!this.choice && !!focused?.matches(".gg-search-more");
			this.input.focus({ preventScroll: true });
		}
		this.rendered.clear();
		this.render(reuse);
		for (const element of reuse.values()) {
			element.remove();
		}
	}

	private render(reuse?: Map<string, HTMLElement>): void {
		if (this.grid.hidden) {
			return;
		}
		const start = Math.max(0, this.rowAt(this.grid.scrollTop) - OVERSCAN);
		const end = Math.min(
			this.rows.length,
			this.rowAt(this.grid.scrollTop + this.grid.clientHeight) +
				1 +
				OVERSCAN,
		);
		for (const [index, element] of this.rendered) {
			if (index < start || index >= end) {
				if (element.contains(this.grid.ownerDocument.activeElement)) {
					this.input.focus({ preventScroll: true });
					this.selected = -1;
					this.choice = null;
					this.restoreMore = false;
				}
				element.remove();
				this.rendered.delete(index);
			}
		}
		for (let index = start; index < end; index++) {
			const row = this.rows[index]!;
			let element = this.rendered.get(index);
			if (!element) {
				const key = rowKey(row.hit);
				element = this.makeRow(index, row, reuse?.get(key));
				reuse?.delete(key);
				this.rendered.set(index, element);
			}
			element.setAttribute(
				"aria-selected",
				String(index === this.selected),
			);
			const more =
				element.querySelector<HTMLButtonElement>(".gg-search-more");
			if (more) {
				more.tabIndex =
					!this.pendingQuery && index === Math.max(this.selected, 0)
						? 0
						: -1;
			}
		}
		const current = this.pendingQuery
			? undefined
			: this.rendered.get(this.selected);
		this.actions.focusSearchHit(current?.dataset.path);
		if (current) {
			this.input.setAttribute("aria-activedescendant", current.id);
		} else {
			this.input.removeAttribute("aria-activedescendant");
		}
	}

	/** Read only mounted rows and discard fragments from a superseded request. */
	private makeRow(
		index: number,
		row: Row,
		reused?: HTMLElement,
	): HTMLElement {
		const element =
			reused ??
			this.dom.html(
				"div",
				row.fragment ? "gg-search-fragment" : "gg-search-result",
				this.body,
			);
		if (reused) {
			this.details.delete(element);
			this.shortened.delete(element);
			this.links.delete(element);
			element.replaceChildren();
			this.body.append(element);
		}
		element.style.minHeight = row.height ? row.height + "px" : "";
		element.id = this.grid.id + "-" + index;
		element.dataset.index = String(index);
		element.dataset.path = row.hit.path;
		element.style.top = this.offsets[index]! + "px";
		element.setAttribute("role", "row");
		element.setAttribute("aria-rowindex", String(index + 1));
		const cell = this.dom.html("div", "gg-search-cell", element);
		cell.setAttribute("role", "gridcell");
		const button = this.dom.html("button", "gg-search-open", cell);
		button.type = "button";
		button.tabIndex = -1;
		this.describe(button, row);
		const results = this.results;
		if (row.fragment || !results || this.pendingQuery) {
			this.syncQuote(element, row);
			this.scheduleMeasure();
			return element;
		}
		void this.loadDetails(results, row.hit).then((matches) => {
			if (
				this.rendered.get(index) !== element ||
				this.results !== results ||
				this.pendingQuery
			) {
				return;
			}
			this.details.set(element, matches);
			element.style.removeProperty("min-height");
			this.describe(button, row, matches[0]);
			this.syncQuote(element, row);
			this.scheduleMeasure();
			if (matches.length > 1) {
				const more = this.dom.html("button", "gg-search-more", cell);
				const expanded = this.expanded === row.hit;
				more.type = "button";
				more.setAttribute("aria-expanded", String(expanded));
				const label = expanded
					? this.t("searchLess")
					: this.t("searchMore", { count: matches.length - 1 });
				this.dom.html("span", "", more).textContent = label;
				if (!expanded) {
					more.title = this.t("searchShowMore", {
						count: matches.length - 1,
					});
				}
				more.setAttribute(
					"aria-label",
					(more.title || label) + " · " + displayTitle(row.hit),
				);
				const chevron = this.dom.strokeIcon(2.5, {
					width: "14",
					height: "14",
				});
				chevron.append(this.dom.vector("path", { d: "m5 9 7 7 7-7" }));
				more.append(chevron);
				more.tabIndex =
					!this.pendingQuery && index === Math.max(this.selected, 0)
						? 0
						: -1;
				if (
					this.restoreMore &&
					this.selected === index &&
					this.input.ownerDocument.activeElement === this.input
				) {
					this.restoreMore = false;
					more.focus({ preventScroll: true });
				}
			} else if (
				index === this.selected &&
				!results.pending &&
				!results.error
			) {
				this.restoreMore = false;
			}
		});
		return element;
	}

	/** Change excerpt ownership in the same paint as the card, preserving selection and scroll. */
	private shareQuote(quote?: DeepQuote): void {
		if (!quote && !this.quote) {
			return;
		}
		this.quote = quote;
		for (const [index, element] of this.rendered) {
			const row = this.rows[index];
			if (row) {
				this.syncQuote(element, row);
			}
		}
	}

	private syncQuote(element: HTMLElement, row: Row): void {
		const match = row.fragment ?? this.details.get(element)?.[0];
		const quote = this.quote;
		const shared =
			quote &&
			match?.semantic &&
			row.hit.kind === "file" &&
			row.hit.path === quote.hit.path &&
			(this.expanded === row.hit ||
				this.results?.hits.slice(0, 3).includes(row.hit)) &&
			this.deep.showsExcerpt &&
			quote.current() &&
			this.results?.current?.(row.hit) !== false &&
			samePassage(match, quote.match)
				? quote
				: undefined;
		const previous = this.links.get(element);
		if (previous === shared) {
			return;
		}
		const open = element.querySelector<HTMLElement>(".gg-search-open")!;
		if (previous) {
			this.links.delete(element);
			element.querySelector(".gg-search-quote-link")?.remove();
			this.shortened.delete(element);
			this.describe(open, row, match);
			this.scheduleMeasure();
		}
		if (!shared) {
			return;
		}
		this.fitPair(element, row);
		const snippet = open.querySelector<HTMLElement>(".gg-search-snippet");
		if (!snippet || !snippet.clientHeight) {
			return;
		}
		this.links.set(element, shared);
		snippet.style.height = snippet.clientHeight + "px";
		snippet.replaceChildren();
		open.title = row.hit.path;
		const link = this.dom.html(
			"button",
			"gg-search-quote-link",
			open.parentElement!,
		);
		link.type = "button";
		link.tabIndex = -1;
		link.textContent = this.t("searchQuoteLink");
	}

	private describe(
		button: HTMLElement,
		row: Row,
		match = row.fragment,
	): void {
		const { path, kind, partial } = row.hit;
		const slash = path.lastIndexOf("/");
		const folder = kind === "folder";
		const extension = folder ? "" : getFileExtension(path);
		const type = folder
			? this.t("searchFolder")
			: extension === "md"
				? this.t("searchNote")
				: extension === "canvas"
					? "Canvas"
					: extension.toUpperCase() || this.t("searchFile");
		button.title = path;
		button.replaceChildren();
		const heading = this.dom.html("span", "gg-search-heading", button);
		const badge = this.dom.html("span", "gg-search-kind", heading);
		badge.textContent = type;
		badge.style.setProperty(
			"--gg-kind",
			"var(--gg-" +
				(folder ? "folder" : getFileType(path).id) +
				"-source)",
		);
		const name = this.dom.html("span", "gg-search-name", heading);
		if (match?.kind === "name") {
			this.highlight(name, match);
		} else {
			name.textContent = displayTitle(row.hit);
		}
		if (partial) {
			this.dom.html("span", "gg-search-partial", heading).textContent =
				this.t("searchPartial");
		}
		if (match && match.kind !== "name" && match.kind !== "path") {
			const snippet = this.dom.html("span", "gg-search-snippet", button);
			const reason = match.semantic
				? this.t("aiByMeaning")
				: match.reason;
			const field =
				reason ??
				match.propertyKey ??
				(match.kind === "canvas"
					? "Canvas"
					: this.t(fieldNames[match.kind]));
			const source = [field, match.label].filter(Boolean).join(" · ");
			const caption =
				match.kind === "text" && !reason ? match.label : source;
			if (caption) {
				this.dom.html("span", "gg-search-source", snippet).textContent =
					caption;
			}
			this.highlight(
				this.dom.html("span", "gg-search-excerpt", snippet),
				match,
			);
			button.title += "\n" + source + " · " + match.text;
		}
		const pathRow = this.dom.html("span", "gg-search-path", button);
		const icon = this.dom.strokeIcon(1.8, { width: "13", height: "13" });
		icon.append(
			this.dom.vector("path", {
				d: "M3 18V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z",
			}),
		);
		pathRow.append(icon);
		const parent = this.dom.html("span", "gg-search-path-text", pathRow);
		parent.title = path;
		if (match?.kind === "path") {
			this.highlight(parent, match);
		} else {
			parent.textContent =
				path.slice(0, Math.max(0, slash)) || this.t("rootFolder");
		}
	}

	/** Render literal text around each UTF-16 match, never HTML from the vault. */
	private highlight(parent: HTMLElement, match: SearchMatch): void {
		let from = 0;
		for (const [start, end] of match.ranges) {
			if (start >= from && end > start) {
				if (
					from === 0 &&
					start > 8 &&
					match.focusOffset === undefined
				) {
					const context = this.dom.html(
						"span",
						"gg-search-context",
						parent,
					);
					const prefix = match.text.slice(0, start).trimEnd();
					this.dom.html("bdi", "", context).textContent = prefix;
					parent.append(match.text.slice(prefix.length, start));
				} else {
					parent.append(match.text.slice(from, start));
				}
				this.dom.html("mark", "gg-search-mark", parent).textContent =
					match.text.slice(start, end);
				from = end;
			}
		}
		parent.append(match.text.slice(from));
	}

	private expand(
		index: number,
		matches: SearchMatch[],
		offset?: number,
	): void {
		const hit = this.rows[index]!.hit;
		const added = Math.max(0, matches.length - 1);
		const scroll = this.grid.scrollTop;
		if (this.selected > index) {
			this.selected += added;
		}
		if (this.choice?.fragment && this.find(this.choice.hit) === index) {
			const position = fragmentIndex(matches, this.choice.fragment);
			if (position >= 0) {
				this.choice = { hit, fragment: matches[position] };
				this.selected = index + position;
			} else if (!this.results?.pending && !this.results?.error) {
				this.choice = { hit, fragment: null };
				this.selected = index;
			}
		}
		this.expanded = matches.length > 1 ? hit : undefined;
		this.rows = [
			...this.rows.slice(0, index + 1),
			...matches.slice(1).map((fragment) => ({ hit, fragment })),
			...this.rows.slice(index + 1),
		];
		this.clearRows();
		this.updateSize();
		if (offset !== undefined) {
			this.grid.scrollTop = this.offsets[index]! - offset;
		} else {
			const after = this.offsets[index + 1]!;
			if (!this.hasChoiceAnchor() && scroll >= after) {
				this.grid.scrollTop =
					scroll + this.offsets[index + 1 + added]! - after;
				this.restoredScroll = this.grid.scrollTop;
			}
			this.revealSelection();
		}
		this.render();
	}

	private toggle(index: number): void {
		const element = this.rendered.get(index);
		const hit = this.rows[index]?.hit;
		const matches = element && this.details.get(element);
		if (!hit || !matches) {
			return;
		}
		this.input.focus({ preventScroll: true });
		const wasExpanded = this.expanded === hit;
		const offset = this.offsets[index]! - this.grid.scrollTop;
		this.rows = this.rows.filter((row) => !row.fragment);
		this.choose(this.find(hit));
		this.expand(this.selected, wasExpanded ? [] : matches, offset);
	}

	private open(index: number, newLeaf: boolean): void {
		const row = this.rows[index];
		if (
			!row ||
			this.pendingQuery ||
			this.composing ||
			this.results?.current?.(row.hit) === false
		) {
			return;
		}
		const element = this.rendered.get(index);
		const shared = element && this.links.get(element);
		if (shared && !shared.current()) {
			return;
		}
		const fragment =
			index === this.selected ? this.choice?.fragment : row.fragment;
		const match =
			fragment === null
				? undefined
				: (shared?.match ??
					(element && this.shortened.get(element)) ??
					fragment ??
					(element && this.details.get(element)?.[0]));
		this.close();
		this.actions.openSearchHit(row.hit, newLeaf, match);
	}

	/** Preview a pointer or tab target without scrolling or taking focus from the input. */
	private focusRow(target: EventTarget | null, pointerY?: number): void {
		if (this.pendingQuery) {
			return;
		}
		const row = (target as Element | null)?.closest<HTMLElement>(
			"[data-index]",
		);
		const index = row ? Number(row.dataset.index) : -1;
		this.pointerY = pointerY;
		if (this.selected !== index) {
			this.choose(index);
			this.render();
		}
	}

	private choose(index: number): void {
		this.choiceOffset = undefined;
		this.selected = index;
		this.choice = this.rows[index];
		this.restoreMore = false;
	}

	private select(index: number): void {
		this.pointerY = undefined;
		this.input.focus({ preventScroll: true });
		if (this.grid.hidden) {
			this.show();
		}
		this.choose(Math.max(0, Math.min(index, this.rows.length - 1)));
		this.revealSelection();
		this.render();
	}

	private hasChoiceAnchor(): boolean {
		return (
			typeof this.choiceOffset === "number" &&
			this.selected >= 0 &&
			!this.grid.hidden
		);
	}

	private revealSelection(): void {
		if (
			this.selected < 0 ||
			this.grid.hidden ||
			this.choiceOffset === null
		) {
			return;
		}
		if (this.choiceOffset !== undefined) {
			// The browser clamps the target at both ends. Ignore only the resulting scroll event.
			this.grid.scrollTop =
				this.offsets[this.selected]! - this.choiceOffset;
			this.restoredScroll = this.grid.scrollTop;
			return;
		}
		if (this.pointerY !== undefined) {
			return;
		}
		const top = this.offsets[this.selected]!;
		const bottom = this.offsets[this.selected + 1]!;
		if (top < this.grid.scrollTop) {
			this.grid.scrollTop = top;
		} else if (bottom > this.grid.scrollTop + this.grid.clientHeight) {
			this.grid.scrollTop = bottom - this.grid.clientHeight;
		}
		this.restoredScroll = this.grid.scrollTop;
	}

	private keyDown(event: KeyboardEvent): void {
		if (this.composing || event.isComposing || event.defaultPrevented) {
			return;
		}
		const input = event.target === this.input;
		const open = !this.grid.hidden;
		if (
			this.pendingQuery &&
			((event.key === "Enter" &&
				!this.deep.root.contains(event.target as Node)) ||
				event.key === "ArrowDown" ||
				event.key === "ArrowUp")
		) {
			event.preventDefault();
			event.stopPropagation();
			return;
		}
		if (
			open &&
			event.key === "Tab" &&
			!event.altKey &&
			!event.ctrlKey &&
			!event.metaKey
		) {
			const retry = event.target === this.retry;
			const quote = this.deep.root.contains(event.target as Node);
			if (
				!this.pendingQuery &&
				this.results?.retry &&
				((input && !event.shiftKey) || (quote && event.shiftKey))
			) {
				event.preventDefault();
				this.retry.focus({ preventScroll: true });
				return;
			}
			if ((input || retry) && !event.shiftKey && this.deep.actionable) {
				event.preventDefault();
				this.deep.focus();
				return;
			}
			if (event.shiftKey && (retry || quote)) {
				event.preventDefault();
				this.input.focus({ preventScroll: true });
				return;
			}
		}
		if (event.key === "Escape" && this.input.value) {
			if (!event.repeat) {
				if (open && this.expanded && !this.pendingQuery) {
					const hit = this.expanded;
					this.expanded = undefined;
					this.rows = this.rows.filter((row) => !row.fragment);
					this.clearRows();
					this.updateSize();
					this.select(this.find(hit));
				} else if (open) {
					this.input.focus({ preventScroll: true });
					this.close(true);
				} else {
					this.clear();
				}
			}
		} else if (event.key === "Enter" && input && !event.repeat) {
			if (!this.rows.length) {
				return;
			}
			if (
				!this.restoreMore &&
				(this.selected >= 0 || this.choice === undefined)
			) {
				this.open(
					Math.max(this.selected, 0),
					event.metaKey || event.ctrlKey,
				);
			}
		} else if (
			this.rows.length &&
			!event.metaKey &&
			!event.ctrlKey &&
			!event.shiftKey &&
			!event.altKey &&
			(event.key === "ArrowDown" || event.key === "ArrowUp")
		) {
			this.actions.resumeSearch();
			const down = event.key === "ArrowDown";
			this.select(
				this.selected === -1
					? down
						? 0
						: this.rows.length - 1
					: this.selected + (down ? 1 : -1),
			);
		} else {
			return;
		}
		event.preventDefault();
		event.stopPropagation();
	}
}
