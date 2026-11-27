import type { Messages, Translate } from "../i18n";
import {
	DEFAULT_FILE_SORT_ORDER,
	FILE_SORT_ORDERS,
	type FileSortOrder,
} from "../layout/file-sort";
import type { GraphDom } from "./dom";

const labels: Record<FileSortOrder, keyof Messages> = {
	"name-asc": "fileSortNameAsc",
	"name-desc": "fileSortNameDesc",
	"extension-asc": "fileSortExtensionAsc",
	"extension-desc": "fileSortExtensionDesc",
	"modified-desc": "fileSortModifiedDesc",
	"modified-asc": "fileSortModifiedAsc",
	"created-desc": "fileSortCreatedDesc",
	"created-asc": "fileSortCreatedAsc",
};

/** Offer a single confirmed file order in a keyboard-accessible toolbar menu. */
export class FileSortMenu {
	private readonly button: HTMLButtonElement;
	private readonly menu: HTMLElement;
	private readonly items: HTMLButtonElement[];
	private editable = true;

	constructor(
		dom: GraphDom,
		parent: HTMLElement,
		overlay: HTMLElement,
		id: string,
		private readonly t: Translate,
		choose: (order: FileSortOrder) => void,
		signal: AbortSignal,
	) {
		this.button = dom.html(
			"button",
			"gg-button gg-file-sort-toggle",
			parent,
		);
		this.button.type = "button";
		this.button.id = `${id}-file-sort-toggle`;
		this.button.setAttribute("aria-haspopup", "menu");
		const icon = dom.strokeIcon(1.6);
		icon.append(
			dom.vector("path", {
				d: "M7 5v14m-3-3 3 3 3-3m3-10h7m-7 5h5m-5 5h3",
			}),
		);
		this.button.append(icon);
		this.menu = dom.html("div", "gg-file-sort-menu", overlay);
		this.menu.id = `${id}-file-sort-menu`;
		this.menu.popover = "auto";
		this.menu.setAttribute("role", "menu");
		this.menu.setAttribute("aria-labelledby", this.button.id);
		this.button.setAttribute("popovertarget", this.menu.id);
		this.items = FILE_SORT_ORDERS.map((order) => {
			const item = dom.html("button", "gg-file-sort-item", this.menu);
			item.type = "button";
			item.tabIndex = -1;
			item.setAttribute("role", "menuitemradio");
			item.addEventListener(
				"click",
				() => {
					this.close();
					if (this.editable) {
						choose(order);
					}
				},
				{ signal },
			);
			return item;
		});
		this.menu.addEventListener(
			"beforetoggle",
			(event) => {
				if ("newState" in event && event.newState === "open") {
					if (!this.editable) {
						event.preventDefault();
						return;
					}
					this.position();
				}
			},
			{ signal },
		);
		this.menu.addEventListener("keydown", (event) => this.navigate(event), {
			signal,
		});
		this.menu.addEventListener(
			"focusout",
			(event) => {
				const next = event.relatedTarget as Node | null;
				if (next && next !== this.button && !this.menu.contains(next)) {
					this.menu.hidePopover();
				}
			},
			{ signal },
		);
		this.select(DEFAULT_FILE_SORT_ORDER);
	}

	localize(): void {
		const label = this.t("fileSort");
		this.button.title = label;
		this.button.setAttribute("aria-label", label);
		this.items.forEach((item, index) => {
			item.textContent = this.t(labels[FILE_SORT_ORDERS[index]!]);
		});
	}

	select(order: FileSortOrder): void {
		this.items.forEach((item, index) => {
			const checked = FILE_SORT_ORDERS[index] === order;
			item.setAttribute("aria-checked", String(checked));
			item.autofocus = checked;
		});
	}

	setEditable(editable: boolean): void {
		this.editable = editable;
		this.button.setAttribute("aria-disabled", String(!editable));
		if (!editable && this.menu.matches(":popover-open")) {
			this.close();
		}
	}

	private close(): void {
		this.menu.hidePopover();
		this.button.focus({ preventScroll: true });
	}

	/** Keep the menu in its current window, including for detached graph tabs. */
	private position(): void {
		const window = this.menu.ownerDocument.defaultView;
		if (!window) {
			return;
		}
		const { top, bottom, left } = this.button.getBoundingClientRect();
		const width = Math.min(320, window.innerWidth - 16);
		const below = window.innerHeight - bottom - 14;
		const above = top - 14;
		const openAbove = below < 224 && above > below;
		this.menu.style.width = `${width}px`;
		this.menu.style.left = `${Math.max(8, Math.min(left, window.innerWidth - width - 8))}px`;
		this.menu.style.maxHeight = `${Math.max(0, openAbove ? above : below)}px`;
		this.menu.style.top = openAbove ? "auto" : `${bottom + 6}px`;
		this.menu.style.bottom = openAbove
			? `${window.innerHeight - top + 6}px`
			: "auto";
	}

	/** Move focus within the menu without committing a different order. */
	private navigate(event: KeyboardEvent): void {
		const index = this.items.indexOf(event.target as HTMLButtonElement);
		const count = this.items.length;
		let next: number;
		switch (event.key) {
			case "Escape":
				event.preventDefault();
				event.stopPropagation();
				this.close();
				return;
			case "ArrowDown":
				next = (index + 1) % count;
				break;
			case "ArrowUp":
				next = (index + count - 1) % count;
				break;
			case "Home":
				next = 0;
				break;
			case "End":
				next = count - 1;
				break;
			default:
				return;
		}
		event.preventDefault();
		this.items[next]?.focus();
	}
}
