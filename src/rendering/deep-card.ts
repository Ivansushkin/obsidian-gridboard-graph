import { displayTitle } from "../file-types";
import type { Translate } from "../i18n";
import { ModelWait } from "../search/model-wait";
import { samePassage, type DeepRequest, type DeepQuote } from "../search/deep";
import type { SearchHit, SearchMatch } from "../search/types";
import type { GraphDom } from "./dom";

const captions = {
	manual: "aiFindQuote",
	empty: "aiNoQuote",
	duplicate: "aiQuoteInList",
	indexing: "aiIndexingWait",
	waiting: "aiDeepPending",
	pending: "aiDeepPending",
} as const;

/** Own a single deep ranking independently of the primary list and its active row. */
export class DeepCard {
	readonly root: HTMLElement;
	private readonly button: HTMLButtonElement;
	private readonly caption: HTMLElement;
	private readonly excerpt: HTMLElement;
	private readonly source: HTMLElement;
	private readonly folder: HTMLElement;
	private readonly name: HTMLElement;
	private request?: DeepRequest;
	private job?: AbortController;
	private hits: readonly SearchHit[] = [];
	private readonly wait = new ModelWait(() => {
		this.job?.abort();
		this.request?.failed();
	}, "bge");
	private candidate?: DeepQuote;
	private state?: DeepQuote | keyof typeof captions;

	constructor(
		dom: GraphDom,
		parent: HTMLElement,
		private readonly t: Translate,
		private readonly details: (hit: SearchHit) => Promise<SearchMatch[]>,
		private readonly open: (quote: DeepQuote, newLeaf: boolean) => void,
		private readonly status: () => void,
		private readonly current: (hit: SearchHit) => boolean,
		private readonly share: (quote?: DeepQuote) => void,
		private readonly input: HTMLInputElement,
	) {
		this.root = dom.html("div", "gg-deep", parent);
		this.root.hidden = true;
		this.root.setAttribute("aria-live", "polite");
		this.button = dom.html("button", "gg-button gg-deep-button", this.root);
		this.button.type = "button";
		const head = dom.html("span", "gg-deep-head", this.button);
		const glyph = dom.strokeIcon(1.7, { width: "16", height: "16" });
		glyph.append(
			dom.vector("path", {
				d: "M10 3c1 6 3 8 9 9-6 1-8 3-9 9-1-6-3-8-9-9 6-1 8-3 9-9ZM19 2v6m-3-3h6",
			}),
		);
		head.append(glyph);
		this.caption = dom.html("span", "", head);
		this.excerpt = dom.html("span", "gg-deep-excerpt", this.button);
		this.source = dom.html("span", "gg-deep-source", this.button);
		const file = dom.strokeIcon(1.7, { width: "14", height: "14" });
		file.append(
			dom.vector("path", {
				d: "M5 2h10l4 4v16H5zM14 2v5h5M8 12h8m-8 4h6",
			}),
		);
		this.source.append(file);
		this.folder = dom.html("span", "gg-deep-folder", this.source);
		this.name = dom.html("strong", "", this.source);
		const jump = dom.strokeIcon(1.8, { width: "14", height: "14" });
		jump.append(dom.vector("path", { d: "M5 19 19 5M6 5h13v13" }));
		this.source.append(jump);
		this.button.addEventListener("mousedown", (event) =>
			event.preventDefault(),
		);
		this.excerpt.addEventListener("scroll", () => {
			this.excerpt.classList.toggle(
				"is-scrolled",
				this.excerpt.scrollTop > 0,
			);
		});
		this.button.addEventListener("keydown", (event) => {
			if (
				this.answer &&
				(event.key === "PageDown" || event.key === "PageUp")
			) {
				event.preventDefault();
				event.stopPropagation();
				this.excerpt.scrollTop +=
					this.excerpt.clientHeight *
					(event.key === "PageDown" ? 1 : -1);
			}
		});
		this.button.addEventListener("click", (event) => {
			const state = this.state;
			if (state === "manual" && this.request?.manual) {
				this.request.manual.requested = true;
				this.restoreFocus();
				this.start();
				return;
			}
			if (typeof state === "object" && state.current()) {
				this.open(state, event.metaKey || event.ctrlKey);
			}
		});
	}

	get visible() {
		return !this.root.hidden;
	}
	get suppressesEmpty() {
		return this.visible || this.state === "waiting";
	}
	private get answer() {
		return typeof this.state === "object";
	}
	get actionable() {
		return (this.answer || this.state === "manual") && this.visible;
	}
	get showsExcerpt() {
		return this.answer && this.excerpt.getClientRects().length > 0;
	}
	focus() {
		this.button.focus({ preventScroll: true });
	}

	set(request: DeepRequest | undefined, hits: readonly SearchHit[] = []) {
		this.hits = hits;
		if (request === this.request) {
			if (this.candidate) {
				void this.checkDuplicate(this.candidate);
			}
			return;
		}
		const suppressed = this.suppressesEmpty;
		this.close();
		this.request = request;
		this.root.parentElement?.classList.toggle("has-deep", !!request);
		this.show();
		if (suppressed && !this.suppressesEmpty) {
			this.status();
		}
	}

	show() {
		if (!this.request || this.root.parentElement?.hidden || this.job) {
			return;
		}
		if (this.request.manual && !this.request.manual.requested) {
			this.paint("manual");
		} else {
			this.start();
		}
	}

	private restoreFocus() {
		if (
			!this.root.parentElement?.hidden &&
			this.root.contains(this.root.ownerDocument.activeElement)
		) {
			this.input.focus({ preventScroll: true });
		}
	}
	close() {
		this.restoreFocus();
		this.wait.stop();
		this.job?.abort();
		this.job = undefined;
		this.state = undefined;
		this.candidate = undefined;
		this.root.hidden = true;
		this.share();
		this.source.removeAttribute("title");
		this.button.removeAttribute("title");
		this.button.removeAttribute("aria-label");
		this.excerpt.textContent = "";
		this.name.textContent = "";
		this.folder.textContent = "";
	}

	indexProgress() {
		if (this.job && this.request?.preparing()) {
			this.wait.progress(this.request.progress());
		}
	}
	indexReady() {
		if (this.job && this.state === "pending") {
			this.wait.start();
		}
		if (this.state === "indexing") {
			this.start();
		}
	}

	private start() {
		const request = this.request;
		if (!request) {
			return;
		}
		this.job?.abort();
		const controller = (this.job = new AbortController());
		const { signal } = controller;
		const run = async () => {
			if (signal.aborted) {
				return;
			}
			this.paint("pending");
			if (request.preparing()) {
				this.wait.progress(request.progress());
			} else {
				this.wait.start();
			}
			try {
				const result = await request.run(signal);
				if (!signal.aborted) {
					if (typeof result === "object") {
						this.candidate = result;
						await this.checkDuplicate(result, controller);
					} else {
						this.paint(
							result ?? (request.manual ? "empty" : undefined),
						);
					}
					if (!signal.aborted && result !== "indexing") {
						this.wait.stop();
					}
				}
			} catch {
				if (!signal.aborted) {
					this.wait.stop();
					request.failed();
				}
			}
		};
		if (this.state === "indexing" || request.manual) {
			void run();
			return;
		}
		this.state = "waiting";
		this.status();
		const timer = window.setTimeout(() => void run(), request.delay);
		signal.addEventListener("abort", () => window.clearTimeout(timer), {
			once: true,
		});
	}

	/** Compare the original first excerpt again when Blink finishes, without reranking BGE. */
	private async checkDuplicate(
		quote: DeepQuote,
		job = this.job,
	): Promise<void> {
		const hits = this.hits;
		const shown = hits
			.slice(0, 3)
			.find((hit) => hit.kind === "file" && hit.path === quote.hit.path);
		const first = shown ? (await this.details(shown))[0] : undefined;
		if (!job || job.signal.aborted || job !== this.job) {
			return;
		}
		if (hits !== this.hits) {
			return this.checkDuplicate(quote, job);
		}
		if (!quote.current()) {
			this.paint(undefined);
		} else if (
			shown &&
			first &&
			!first.semantic &&
			this.current(shown) &&
			samePassage(first, quote.match)
		) {
			// A user who explicitly requested a quote needs feedback even on a duplicate.
			this.paint(this.request?.manual ? "duplicate" : undefined);
		} else if (this.state !== quote) {
			this.paint(quote);
		} else {
			this.share(quote);
		}
	}

	localize() {
		const quote = typeof this.state === "object" ? this.state : undefined;
		this.caption.textContent = quote
			? this.t("aiByMeaning") +
				(quote.coverage
					? " · BGE · " +
						this.t("aiCoverage", {
							done: quote.coverage.done,
							total: quote.coverage.total,
						})
					: "")
			: this.t(
					captions[
						typeof this.state === "string" ? this.state : "pending"
					],
				);
		this.button.tabIndex = this.actionable ? 0 : -1;
		this.button.setAttribute("aria-disabled", String(!this.actionable));
		this.button.classList.toggle("is-quote", !!quote);
		this.source.hidden = this.excerpt.hidden = !quote;
		const text = quote?.match.truncated
			? quote.match.text.trimEnd() + "…"
			: (quote?.match.text ?? "");
		this.excerpt.textContent = text;
		const path = quote?.hit.path ?? "";
		this.source.title = path;
		if (quote) {
			this.button.title = text + "\n" + path;
			this.button.setAttribute(
				"aria-label",
				[this.caption.textContent, text, path].join(" · "),
			);
		} else {
			this.button.removeAttribute("title");
			this.button.removeAttribute("aria-label");
		}
		this.folder.textContent = path
			.slice(0, path.lastIndexOf("/") + 1)
			.replaceAll("/", " / ");
		this.name.textContent = quote ? displayTitle(quote.hit) : "";
	}

	private paint(state: typeof this.state) {
		if (!state) {
			this.restoreFocus();
		}
		this.state = state;
		this.excerpt.classList.remove("is-scrolled");
		this.excerpt.scrollTop = 0;
		this.root.hidden = !state;
		this.localize();
		this.share(typeof state === "object" ? state : undefined);
		this.status();
	}
}
