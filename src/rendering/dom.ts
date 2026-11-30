/** Build controls and SVG elements in the current document, including after window adoption. */
export class GraphDom {
	private static readonly fragments = new WeakMap<
		Document,
		DocumentFragment
	>();

	constructor(readonly root: HTMLElement) {}

	/** Mount an HTML element using the helpers available in its parent document. */
	static mount<K extends keyof HTMLElementTagNameMap>(
		parent: Element,
		tag: K,
		className: string,
	): HTMLElementTagNameMap[K] {
		const document = parent.ownerDocument;
		const fragment = GraphDom.fragmentFor(document);
		const element =
			typeof fragment.createEl === "function"
				? fragment.createEl(tag)
				: document.createElement(tag);
		element.className = className;
		parent.append(element);
		return element;
	}

	/** Create an off-DOM canvas in the document that owns the graph or settings. */
	static canvas(owner: HTMLElement): HTMLCanvasElement {
		const document = owner.ownerDocument;
		const fragment = GraphDom.fragmentFor(document);
		if (typeof fragment.createEl === "function") {
			return fragment.removeChild(fragment.createEl("canvas"));
		}
		return document.createElement("canvas");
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

	/** Mount one reusable glyph and update its arrows to indicate the next density action. */
	addDensityIcon(
		button: HTMLButtonElement,
		size: number,
	): (collapsed: boolean) => void {
		const icon = this.strokeIcon(2, {
			width: String(size),
			height: String(size),
		});
		const arrows = this.vector("path");
		icon.append(
			arrows,
			this.vector("path", { d: "M2 12h2m4 0h2m4 0h2m4 0h2" }),
		);
		button.append(icon);
		return (collapsed) => {
			arrows.setAttribute(
				"d",
				collapsed
					? "M12 8V2m-3 3 3-3 3 3M12 16v6m-3-3 3 3 3-3"
					: "M12 2v6M9 5l3 3 3-3M12 22v-6m-3 3 3-3 3 3",
			);
		};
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
