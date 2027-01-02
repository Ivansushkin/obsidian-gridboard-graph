import type { FolderDisplayMode } from "../settings/model";

/** Build controls and SVG elements in the current document, including after window adoption. */
export class GraphDom {
	private static readonly fragments = new WeakMap<
		Document,
		DocumentFragment
	>();

	constructor(readonly root: HTMLElement) {}

	/** Use Obsidian's helper when present and the native DOM in the standalone preview. */
	private static createHtml<K extends keyof HTMLElementTagNameMap>(
		document: Document,
		tag: K,
	): HTMLElementTagNameMap[K] {
		const fragment = GraphDom.fragmentFor(document);
		return typeof fragment.createEl === "function"
			? fragment.createEl(tag)
			: document.createElement(tag);
	}

	/** Keep cards and measurement elements off the shared fragment until mounted. */
	static detached<K extends keyof HTMLElementTagNameMap>(
		document: Document,
		tag: K,
	): HTMLElementTagNameMap[K] {
		const element = GraphDom.createHtml(document, tag);
		element.remove();
		return element;
	}

	static mount<K extends keyof HTMLElementTagNameMap>(
		parent: Element,
		tag: K,
		className: string,
	): HTMLElementTagNameMap[K] {
		const element = GraphDom.createHtml(parent.ownerDocument, tag);
		element.className = className;
		parent.append(element);
		return element;
	}

	/** Create an off-DOM canvas in the document that owns the graph or settings. */
	static canvas(owner: HTMLElement): HTMLCanvasElement {
		return GraphDom.detached(owner.ownerDocument, "canvas");
	}

	/** Use helpers from the destination realm even when an adopted parent retains its original prototype. */
	private static fragmentFor(document: Document): DocumentFragment {
		let fragment = this.fragments.get(document);
		if (!fragment) {
			fragment = document.createDocumentFragment();
			this.fragments.set(document, fragment);
		}
		return fragment;
	}

	html<K extends keyof HTMLElementTagNameMap>(
		tag: K,
		className: string,
		parent: Element,
	): HTMLElementTagNameMap[K] {
		return GraphDom.mount(parent, tag, className);
	}

	closeIcon(): SVGSVGElement {
		const cross = this.strokeIcon(1.8, { width: "16", height: "16" });
		cross.append(this.vector("path", { d: "M6 6l12 12M18 6 6 18" }));
		return cross;
	}

	/** Share the properties glyph on the toolbar and folder buttons. */
	addPropertiesIcon(button: HTMLButtonElement, size: number): void {
		const fields = this.strokeIcon(1.8, {
			width: String(size),
			height: String(size),
		});
		fields.append(
			this.vector("path", { d: "M10 5h10 M10 12h7 M10 19h10" }),
			this.vector("path", {
				class: "gg-properties-markers",
				d: "M3 3.5h3v3H3z M3 10.5h3v3H3z M3 17.5h3v3H3z",
				"stroke-width": "1.45",
			}),
		);
		button.append(fields);
	}
	/** Draw the glyphs for the two actions available on a layout toggle. */
	addGridIcon(button: HTMLButtonElement, size: number): void {
		const icon = this.strokeIcon(2, {
			width: String(size),
			height: String(size),
		});
		icon.append(
			this.vector("path", {
				class: "gg-layout-icon-grid",
				d: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
			}),
			this.vector("path", {
				class: "gg-layout-icon-list",
				d: "M4 6h16 M4 12h16 M4 18h16",
			}),
		);
		button.append(icon);
	}

	/** Draw the selected layout's density glyphs and the shared Hide glyph. */
	addDensityIcon(
		button: HTMLButtonElement,
		mode: FolderDisplayMode,
		size: number,
	): void {
		const icon = this.strokeIcon(1.7, {
			width: String(size),
			height: String(size),
		});
		if (mode === "folded") {
			icon.append(
				this.vector("path", {
					d: "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z M3 9h18 m-12 7 3-3 3 3",
				}),
			);
		} else {
			icon.append(
				this.vector("path", {
					class: "gg-density-icon-grid",
					d:
						mode === "full"
							? "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z"
							: "M3 3h18v18H3z M3 9h18 M3 15h18 M9 3v18 M15 3v18",
				}),
				this.vector("path", {
					class: "gg-density-icon-list",
					d:
						mode === "full"
							? "M3 4h18v7H3z M3 14h18v6H3z"
							: "M3 5h18 M3 10h18 M3 15h18 M3 20h18",
				}),
			);
		}
		button.append(icon);
	}

	/** Build a decorative icon that inherits its control's text color. */
	strokeIcon(
		strokeWidth: number,
		attrs: Record<string, string> = { width: "18", height: "18" },
	): SVGSVGElement {
		return this.vector("svg", {
			viewBox: "0 0 24 24",
			fill: "none",
			stroke: "currentColor",
			"stroke-width": String(strokeWidth),
			"stroke-linecap": "round",
			"stroke-linejoin": "round",
			"aria-hidden": "true",
			focusable: "false",
			...attrs,
		});
	}

	vector<K extends keyof SVGElementTagNameMap>(
		tag: K,
		attrs: Record<string, string> = {},
	): SVGElementTagNameMap[K] {
		const document = this.root.ownerDocument;
		const fragment = GraphDom.fragmentFor(document);
		if (typeof fragment.createSvg === "function") {
			return fragment.removeChild(
				fragment.createSvg(tag, { attr: attrs }),
			);
		}
		const element = document.createElementNS(
			"http://www.w3.org/2000/svg",
			tag,
		);
		for (const [name, value] of Object.entries(attrs)) {
			element.setAttribute(name, value);
		}
		return element;
	}
}
