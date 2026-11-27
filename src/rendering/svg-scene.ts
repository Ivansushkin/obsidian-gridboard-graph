import {
	FOLDER,
	GRID,
	type GridFolder,
	type GridNote,
	type GridLayout,
} from "../layout";
import type { Size } from "../camera";
import { routeLink } from "../edges";
import { DEFAULT_SEARCH_SCOPE, type SearchScope } from "../settings/model";
import { getFileType } from "../file-types";
import type { GraphDom } from "./dom";
import type { Translate } from "../i18n";
import {
	GraphKeyboardNavigation,
	type NavigationItem,
} from "./keyboard-navigation";

interface NoteView {
	element: SVGGElement;
	link: SVGGElement;
	frame: SVGRectElement;
	icon: SVGSVGElement;
	labelBox: SVGForeignObjectElement;
	labelText: HTMLSpanElement;
	pin: HTMLInputElement;
	imagePreview?: SVGForeignObjectElement;
	searchText: string[];
}

interface FolderView {
	element: SVGGElement;
	frame: SVGRectElement;
	header: HTMLDivElement;
	label: HTMLDivElement;
	button?: HTMLButtonElement;
	updateDensityIcon?: (collapsed: boolean) => void;
	searchText: string[];
}

export type GraphContextMenuAction = (
	kind: "file" | "folder",
	path: string,
	anchor: GraphMenuAnchor,
) => void;

export interface GraphMenuAnchor {
	x: number;
	y: number;
	keyboard?: { document: Document; restore: () => void };
}

interface SceneActions {
	open: (id: string, newLeaf: boolean) => void;
	hover?: (id: string, event: MouseEvent, target: SVGElement) => void;
	contextMenu?: GraphContextMenuAction;
	imageResource?: (path: string) => string | undefined;
	setFolderCollapsed(path: string, collapsed: boolean): void;
	pinsChanged(hasPins: boolean): void;
	searchChanged(matches: number | undefined): void;
	revealFocus(target: Element): void;
	returnToSearch(): void;
}

const IMAGE_INSET = 8;
const IMAGE_HEADER = 24;
const FOLDER_HEADER_HEIGHT = 24;
const NOTE_PIN_SIZE = 22;
const NOTE_PIN_OFFSET = -8;

/** Avoid DOM mutations when the SVG attribute already has its desired value. */
function setAttributeIfChanged(
	element: SVGElement,
	name: string,
	value: string,
): void {
	if (element.getAttribute(name) !== value) {
		element.setAttribute(name, value);
	}
}

/** Update only elements whose membership in a highlight set changed. */
function reconcileClass<T>(
	before: ReadonlySet<T>,
	after: ReadonlySet<T>,
	className: string,
	element: (item: T) => Element | undefined,
): void {
	for (const item of before) {
		if (!after.has(item)) {
			element(item)?.classList.remove(className);
		}
	}
	for (const item of after) {
		if (!before.has(item)) {
			element(item)?.classList.add(className);
		}
	}
}

/** Reconcile keyed graph objects and handle interactions on the SVG scene. */
export class GraphScene {
	readonly svg: SVGSVGElement;
	readonly stage: SVGGElement;
	readonly edgeLayer: SVGGElement;
	private readonly frameLayer: SVGGElement;
	private readonly folderLayer: SVGGElement;
	private readonly noteLayer: SVGGElement;
	readonly keyboard: GraphKeyboardNavigation;
	private readonly nodes = new Map<string, NoteView>();
	private readonly folders = new Map<string, FolderView>();
	private foldersEditable = true;
	private collapseLabel: string;
	private expandLabel: string;
	private pinLabel: string;
	private readonly edges = new Map<string, SVGPathElement>();
	private readonly neighbors = new Map<string, Set<string>>();
	private readonly incidentEdges = new Map<string, Set<SVGPathElement>>();
	private readonly pins = new Set<string>();
	private hoveredId?: string;
	private focusedId?: string;
	private visibleFocusCard: SVGGElement | null = null;
	private visibleFocusPin: Element | null = null;
	private transientId?: string;
	private activeIds = new Set<string>();
	private related = new Set<string>();
	private activeEdges = new Set<SVGPathElement>();
	private query = "";
	private searchScope: SearchScope = DEFAULT_SEARCH_SCOPE;
	private sceneSize?: Size;
	layout: GridLayout = {
		notes: [],
		links: [],
		folders: [],
		blocks: [],
		columns: [],
		width: 0,
		height: 0,
	};

	constructor(
		private readonly dom: GraphDom,
		private readonly markerId: string,
		private readonly actions: SceneActions,
		private readonly signal: AbortSignal,
		private readonly t: Translate,
	) {
		this.collapseLabel = t("collapseFolder");
		this.expandLabel = t("expandFolder");
		this.pinLabel = t("pinFile");
		this.svg = this.dom.vector("svg", {
			class: "gg-canvas",
			tabindex: "0",
		});
		this.keyboard = new GraphKeyboardNavigation(
			this.svg,
			(target) => actions.revealFocus(target),
			() => actions.returnToSearch(),
			signal,
		);
		const defs = this.dom.vector("defs");
		const marker = this.dom.vector("marker", {
			id: this.markerId,
			viewBox: "0 0 10 10",
			refX: "9",
			refY: "5",
			markerWidth: "6",
			markerHeight: "6",
			orient: "auto-start-reverse",
		});
		marker.append(
			this.dom.vector("path", {
				d: "M 0 1 L 9 5 L 0 9 z",
				fill: "context-stroke",
			}),
		);
		defs.append(marker);
		this.svg.append(defs);
		this.stage = this.dom.vector("g", { class: "gg-stage" });
		this.svg.append(this.stage);
		this.frameLayer = this.dom.vector("g", {
			class: "gg-folder-frames",
			"aria-hidden": "true",
		});
		this.folderLayer = this.dom.vector("g", {
			class: "gg-folders",
			tabindex: "-1",
		});
		this.edgeLayer = this.dom.vector("g", { class: "gg-edges" });
		this.noteLayer = this.dom.vector("g", {
			class: "gg-notes",
			tabindex: "-1",
		});
		this.stage.append(
			this.frameLayer,
			this.edgeLayer,
			this.folderLayer,
			this.noteLayer,
		);
		this.folderLayer.addEventListener(
			"click",
			(event) => {
				const button = (event.target as Element).closest(
					".gg-folder-toggle",
				);
				const id = button
					?.closest(".gg-folder")
					?.getAttribute("data-folder");
				if (button && id && this.foldersEditable) {
					this.actions.setFolderCollapsed(
						id,
						button.getAttribute("aria-expanded") === "true",
					);
				}
			},
			{ signal },
		);
		this.bindNotes();
		if (actions.contextMenu) {
			this.bindContextMenu(actions.contextMenu);
		}
	}

	/** Use the scene's paint order so files and nested folders win over parent frames. */
	private bindContextMenu(open: GraphContextMenuAction): void {
		this.svg.classList.add("has-context-menu");
		this.svg.addEventListener(
			"contextmenu",
			(event) => {
				if (event.button !== 2 || event.defaultPrevented) {
					return;
				}
				const entity = (event.target as Element).closest(
					"[data-note], [data-folder], [data-folder-frame]",
				);
				const file = entity?.getAttribute("data-note");
				const path =
					file ??
					entity?.getAttribute("data-folder") ??
					entity?.getAttribute("data-folder-frame");
				if (path) {
					event.preventDefault();
					event.stopPropagation();
					open(file ? "file" : "folder", path, {
						x: event.clientX,
						y: event.clientY,
					});
				}
			},
			{ signal: this.signal },
		);
		this.svg.addEventListener(
			"keydown",
			(event) => {
				const target = event.target as HTMLElement | SVGElement;
				const item = this.keyboard.itemAt(target);
				if (
					!item ||
					event.defaultPrevented ||
					event.isComposing ||
					event.repeat ||
					event.altKey ||
					event.ctrlKey ||
					event.metaKey ||
					(event.key !== "ContextMenu" &&
						!(event.key === "F10" && event.shiftKey))
				) {
					return;
				}
				this.actions.revealFocus(target);
				const box = item.target.getBoundingClientRect();
				event.preventDefault();
				event.stopPropagation();
				open(item.kind, item.path, {
					x: box.left + box.width / 2,
					y: box.top + box.height / 2,
					keyboard: {
						document: target.ownerDocument,
						restore: this.keyboard.restoreAfterMenu(target),
					},
				});
			},
			{ signal: this.signal },
		);
	}

	/** Patch existing SVG elements, capturing focus when the asynchronous scene is applied. */
	applyLayout(layout: GridLayout): void {
		const activeElement = this.dom.root.ownerDocument.activeElement;
		this.layout = layout;
		this.sceneSize = undefined;
		this.incidentEdges.clear();
		this.neighbors.clear();
		const byId = new Map(this.layout.notes.map((note) => [note.id, note]));
		const hadPins = this.pins.size > 0;
		for (const [id, view] of this.nodes) {
			if (!byId.has(id)) {
				view.element.remove();
				this.nodes.delete(id);
				this.pins.delete(id);
			}
		}

		this.renderFolders();
		const linkKeys = new Set(
			this.layout.links.map(({ source, target }) =>
				JSON.stringify([source, target]),
			),
		);
		for (const { source, target } of this.layout.links) {
			const key = JSON.stringify([source, target]);
			let edge = this.edges.get(key);
			if (!edge) {
				edge = this.dom.vector("path", {
					class: "gg-edge",
					"marker-end": `url(#${this.markerId})`,
				});
				this.edges.set(key, edge);
				this.edgeLayer.append(edge);
			}
			setAttributeIfChanged(
				edge,
				"d",
				routeLink(
					byId.get(source)!,
					byId.get(target)!,
					linkKeys.has(JSON.stringify([target, source])),
				),
			);
			for (const [id, other] of [
				[source, target],
				[target, source],
			] as const) {
				if (!this.neighbors.has(id)) {
					this.neighbors.set(id, new Set());
				}
				this.neighbors.get(id)!.add(other);
				if (!this.incidentEdges.has(id)) {
					this.incidentEdges.set(id, new Set());
				}
				this.incidentEdges.get(id)!.add(edge);
			}
		}
		for (const [key, edge] of this.edges) {
			if (!linkKeys.has(key)) {
				edge.remove();
				this.edges.delete(key);
			}
		}
		let nextCard = this.noteLayer.firstElementChild;
		for (const note of this.layout.notes) {
			this.renderNote(note);
			const card = this.nodes.get(note.id)!.element;
			if (card === nextCard) {
				nextCard = card.nextElementSibling;
			} else {
				this.noteLayer.insertBefore(card, nextCard);
			}
		}
		if (this.hoveredId && !byId.has(this.hoveredId)) {
			this.hoveredId = undefined;
		}
		if (this.focusedId && !byId.has(this.focusedId)) {
			this.focusedId = undefined;
		}
		this.keyboard.replace(this.navigationItems(), activeElement);
		this.syncVisibleFocus(this.svg.ownerDocument.activeElement);
		if (this.query) {
			this.updateSearch();
		}
		this.updateActive(true);
		if (hadPins && this.pins.size === 0) {
			this.actions.pinsChanged(false);
		}
	}

	/** Use the same bounds and target for focus, directional movement and search. */
	private navigationItems(): NavigationItem[] {
		const notes = this.layout.notes.map(
			({ id, x, y, height }): NavigationItem => {
				const { link, pin } = this.nodes.get(id)!;
				return {
					path: id,
					kind: "file",
					target: link,
					pin,
					box: { x, y, width: GRID.width, height },
				};
			},
		);
		const folders = this.layout.folders.map(
			({ id, x, y }): NavigationItem => {
				const { button, label } = this.folders.get(id)!;
				return {
					path: id,
					kind: "folder",
					target: button ?? label,
					box: {
						x: x + FOLDER.padding,
						y,
						width: GRID.width,
						height: FOLDER_HEADER_HEIGHT,
					},
				};
			},
		);
		return [...notes, ...folders];
	}

	/** Clear only the persistent highlights, leaving transient interaction intact. */
	clearPins(): void {
		for (const id of this.pins) {
			const view = this.nodes.get(id)!;
			view.pin.checked = false;
			view.element.classList.remove("is-pinned");
		}
		this.pins.clear();
		this.updateActive(true);
		this.actions.pinsChanged(false);
	}

	/** Keep matching frames below edges and interactive headings above them, in depth order. */
	private renderFolders(): void {
		const ids = new Set(this.layout.folders.map((folder) => folder.id));
		for (const [id, view] of this.folders) {
			if (!ids.has(id)) {
				view.element.remove();
				view.frame.remove();
				this.folders.delete(id);
			}
		}
		let next = this.folderLayer.firstElementChild;
		let nextFrame = this.frameLayer.firstElementChild;
		for (const folder of [...this.layout.folders].sort(
			(a, b) => a.level - b.level,
		)) {
			let view = this.folders.get(folder.id);
			if (!view) {
				view = this.createFolder(folder);
				this.folders.set(folder.id, view);
			}
			const transform = `translate(${folder.x}, ${folder.y})`;
			setAttributeIfChanged(view.element, "transform", transform);
			setAttributeIfChanged(view.frame, "transform", transform);
			setAttributeIfChanged(view.frame, "width", String(folder.width));
			setAttributeIfChanged(view.frame, "height", String(folder.height));
			this.updateFolderButton(folder, view);
			if (view.element === next) {
				next = next.nextElementSibling;
				nextFrame = view.frame.nextElementSibling;
			} else {
				this.folderLayer.insertBefore(view.element, next);
				this.frameLayer.insertBefore(view.frame, nextFrame);
			}
		}
	}

	/** Keep folder labels within their column and expose the complete path. */
	private createFolder(folder: GridFolder): FolderView {
		const element = this.dom.vector("g", {
			class: "gg-folder",
			"data-folder": folder.id,
			role: "group",
			"aria-label": folder.id,
		});
		const title = this.dom.vector("title");
		title.textContent = folder.id;
		const frame = this.dom.vector("rect", {
			class: "gg-folder-frame",
			"data-folder-frame": folder.id,
			rx: "8",
		});
		element.append(title);
		// Match the opaque control surface to the stacked 10% folder backdrops.
		element.style.setProperty(
			"--gg-folder-tint",
			`${100 * (1 - 0.9 ** folder.level)}%`,
		);
		const { content: header } = this.textBox(
			element,
			"gg-folder-header",
			FOLDER.padding,
			0,
			GRID.width,
			FOLDER_HEADER_HEIGHT,
		);
		const label = this.dom.html(
			"div",
			"gg-truncated-label gg-folder-label",
			header,
		);
		label.textContent = folder.label;
		label.title = folder.id;
		label.tabIndex = -1;
		label.setAttribute("role", "heading");
		label.setAttribute("aria-level", String(folder.level + 1));
		label.setAttribute("aria-label", folder.id);
		this.labelContextShortcut(label);
		return {
			element,
			frame,
			header,
			label,
			searchText: [folder.id.toLocaleLowerCase()],
		};
	}

	/** Reuse each native button while its folder has files of its own. */
	private updateFolderButton(folder: GridFolder, view: FolderView): void {
		if (!folder.hasDirectFiles) {
			view.button?.remove();
			view.button = undefined;
			view.updateDensityIcon = undefined;
			return;
		}
		if (!view.button) {
			view.button = this.dom.html(
				"button",
				"gg-folder-toggle",
				view.header,
			);
			view.button.type = "button";
			view.button.tabIndex = -1;
			this.labelContextShortcut(view.button);
			view.updateDensityIcon = this.dom.addDensityIcon(view.button, 16);
			view.button.setAttribute(
				"aria-disabled",
				String(!this.foldersEditable),
			);
		}
		const expanded = String(!folder.collapsed);
		if (view.button.getAttribute("aria-expanded") !== expanded) {
			view.button.setAttribute("aria-expanded", expanded);
			view.updateDensityIcon!(folder.collapsed);
			this.labelFolderButton(view.button, folder.id, folder.collapsed);
		}
	}

	private labelFolderButton(
		button: HTMLButtonElement,
		path: string,
		collapsed: boolean,
	): void {
		const label = collapsed ? this.expandLabel : this.collapseLabel;
		button.title = label;
		button.setAttribute("aria-label", `${label} — ${path}`);
	}

	localize(): void {
		const pin = this.t("pinFile");
		if (this.pinLabel !== pin) {
			this.pinLabel = pin;
			for (const [id, view] of this.nodes) {
				this.labelPin(view.pin, id);
			}
		}
		const collapse = this.t("collapseFolder");
		const expand = this.t("expandFolder");
		if (this.collapseLabel === collapse && this.expandLabel === expand) {
			return;
		}
		this.collapseLabel = collapse;
		this.expandLabel = expand;
		for (const folder of this.layout.folders) {
			const button = this.folders.get(folder.id)?.button;
			if (button) {
				this.labelFolderButton(button, folder.id, folder.collapsed);
			}
		}
	}

	setFoldersEditable(editable: boolean): void {
		if (editable === this.foldersEditable) {
			return;
		}
		this.foldersEditable = editable;
		for (const view of this.folders.values()) {
			view.button?.setAttribute("aria-disabled", String(!editable));
		}
	}

	/** Keep browser-rendered text inside the bounds supplied by the layout. */
	private textBox(
		parent: SVGElement,
		className: string,
		x: number,
		y: number,
		width: number,
		height: number,
	): { box: SVGForeignObjectElement; content: HTMLDivElement } {
		const box = this.dom.vector("foreignObject", {
			x: String(x),
			y: String(y),
			width: String(width),
			height: String(height),
		});
		const label = this.dom.html("div", className, box);
		parent.append(box);
		return { box, content: label };
	}
	/** Resolve card descendants without relying on the window's Element class. */
	private noteAt(target: EventTarget | null): SVGGElement | null {
		const element = target as Element | null;
		const card = element?.closest?.<SVGGElement>(".gg-note") ?? null;
		return card && this.noteLayer.contains(card) ? card : null;
	}

	/** Focus on a checkbox stays independent of the card's open action. */
	private focusedNoteAt(target: EventTarget | null): string | undefined {
		const card = this.noteAt(target);
		const id = card?.getAttribute("data-note") ?? "";
		return this.nodes.get(id)?.link === target ? id : undefined;
	}

	/** Keep focused controls legible without querying or updating every card. */
	private syncVisibleFocus(target: EventTarget | null): void {
		const element = target as Element | null;
		const card = element?.matches?.(":focus-visible")
			? this.noteAt(element)
			: null;
		const pin =
			card && element ? element.closest(".gg-note-pin-box") : null;
		if (card !== this.visibleFocusCard) {
			this.visibleFocusCard?.classList.remove("has-visible-focus");
			card?.classList.add("has-visible-focus");
			this.visibleFocusCard = card;
		}
		if (pin !== this.visibleFocusPin) {
			this.visibleFocusPin?.classList.remove("has-visible-focus");
			pin?.classList.add("has-visible-focus");
			this.visibleFocusPin = pin;
		}
	}

	/** One set of delegated listeners serves both existing and newly added cards. */
	private bindNotes(): void {
		const signal = this.signal;
		const syncInputModality = () => {
			queueMicrotask(() => {
				if (!signal.aborted) {
					this.syncVisibleFocus(this.svg.ownerDocument.activeElement);
				}
			});
		};
		this.svg.addEventListener("keydown", syncInputModality, {
			signal,
			capture: true,
		});
		this.svg.addEventListener("pointerdown", syncInputModality, {
			signal,
			capture: true,
		});
		this.noteLayer.addEventListener(
			"error",
			(event) => {
				const card = this.noteAt(event.target);
				const view = this.nodes.get(
					card?.getAttribute("data-note") ?? "",
				);
				if (view?.imagePreview?.contains(event.target as Node)) {
					view.imagePreview.remove();
					view.imagePreview = undefined;
					this.positionNoteHeader(
						view,
						view.frame.height.baseVal.value,
					);
				}
			},
			{ signal, capture: true },
		);
		this.noteLayer.addEventListener(
			"pointerover",
			(event) => {
				const card = this.noteAt(event.target);
				if (!card || card === this.noteAt(event.relatedTarget)) {
					return;
				}
				this.hoveredId = card.getAttribute("data-note")!;
				this.updateActive();
				this.actions.hover?.(this.hoveredId, event, card);
			},
			{ signal },
		);
		this.noteLayer.addEventListener(
			"pointerout",
			(event) => {
				const card = this.noteAt(event.target);
				if (!card || card === this.noteAt(event.relatedTarget)) {
					return;
				}
				this.hoveredId =
					this.noteAt(event.relatedTarget)?.getAttribute(
						"data-note",
					) ?? undefined;
				this.updateActive();
			},
			{ signal },
		);
		this.noteLayer.addEventListener(
			"focusin",
			(event) => {
				this.focusedId = this.focusedNoteAt(event.target);
				this.syncVisibleFocus(event.target);
				this.updateActive();
			},
			{ signal },
		);
		this.noteLayer.addEventListener(
			"focusout",
			(event) => {
				this.focusedId = this.focusedNoteAt(event.relatedTarget);
				this.syncVisibleFocus(event.relatedTarget);
				this.updateActive();
			},
			{ signal },
		);
		this.noteLayer.addEventListener(
			"click",
			(event) => {
				const id = this.noteAt(event.target)?.getAttribute("data-note");
				if (
					id &&
					!(event.target as Element).closest(".gg-note-pin-box")
				) {
					this.actions.open(id, event.ctrlKey || event.metaKey);
				}
			},
			{ signal },
		);
		this.noteLayer.addEventListener(
			"keydown",
			(event) => {
				const id = this.focusedNoteAt(event.target);
				if (id && (event.key === "Enter" || event.key === " ")) {
					event.preventDefault();
					event.stopPropagation();
					if (!event.repeat && !event.isComposing) {
						this.actions.open(id, event.ctrlKey || event.metaKey);
					}
				}
			},
			{ signal },
		);
		this.noteLayer.addEventListener(
			"change",
			(event) => {
				const card = this.noteAt(event.target);
				const id = card?.getAttribute("data-note");
				const pin = id ? this.nodes.get(id)?.pin : undefined;
				if (!card || !id || !pin || pin !== event.target) {
					return;
				}
				card.classList.toggle("is-pinned", pin.checked);
				if (pin.checked) {
					this.pins.add(id);
				} else {
					this.pins.delete(id);
				}
				this.updateActive(true);
				this.actions.pinsChanged(this.pins.size > 0);
			},
			{ signal },
		);
	}

	private renderNote(note: GridNote): void {
		let view = this.nodes.get(note.id);
		if (!view) {
			const fileType = getFileType(note.id);
			const element = this.dom.vector("g", {
				class: "gg-note",
				"data-note": note.id,
				"data-file-type": fileType.id,
			});
			const link = this.dom.vector("g", {
				class: "gg-note-link",
				tabindex: "-1",
				role: "link",
			});
			element.append(link);
			this.labelContextShortcut(link);
			element.style.setProperty(
				"--gg-card-accent",
				`var(--gg-color-${fileType.id})`,
			);
			const title = this.dom.vector("title");
			title.textContent = note.id;
			const icon = this.dom.vector("svg", {
				x: "12",
				width: "16",
				height: "16",
				viewBox: "0 0 24 24",
				class: "gg-note-icon",
				"aria-hidden": "true",
				focusable: "false",
			});
			icon.append(
				...fileType.iconPaths.map((d) =>
					this.dom.vector("path", { d }),
				),
			);
			const frame = this.dom.vector("rect", {
				width: String(GRID.width),
				rx: "8",
				class: "gg-note-card",
			});
			link.append(title, frame, icon);
			const { box: labelBox, content: label } = this.textBox(
				link,
				"gg-truncated-label gg-note-label",
				36,
				0,
				GRID.width - 48,
				note.height,
			);
			label.title = note.id;
			const labelText = this.dom.html(
				"span",
				"gg-note-label-text",
				label,
			);
			const { box: pinBox, content: pinSlot } = this.textBox(
				element,
				"gg-note-pin-slot",
				NOTE_PIN_OFFSET,
				NOTE_PIN_OFFSET,
				NOTE_PIN_SIZE,
				NOTE_PIN_SIZE,
			);
			pinBox.classList.add("gg-note-pin-box");
			const pinTarget = this.dom.html(
				"label",
				"gg-note-pin-target",
				pinSlot,
			);
			const pin = this.dom.html("input", "gg-note-pin", pinTarget);
			pin.type = "checkbox";
			pin.tabIndex = -1;
			this.labelContextShortcut(pin);
			this.labelPin(pin, note.id);
			const pinIcon = this.dom.strokeIcon(2, {
				class: "gg-note-pin-icon",
			});
			pinIcon.append(
				this.dom.vector("path", {
					class: "gg-note-pin-head",
					d: "M8 4h8v5l3 4v2H5v-2l3-4z",
				}),
				this.dom.vector("path", { d: "M12 15v6" }),
			);
			pinTarget.append(pinIcon);
			view = {
				element,
				link,
				frame,
				icon,
				labelBox,
				labelText,
				pin,
				searchText: [],
			};
			this.nodes.set(note.id, view);
			this.noteLayer.append(element);
		}
		const height = String(note.height);
		if (view.frame.getAttribute("height") !== height) {
			view.frame.setAttribute("height", height);
			this.updateImagePreview(view, note.id, note.height);
			view.element.classList.toggle(
				"is-compact",
				note.height < GRID.height,
			);
		}
		setAttributeIfChanged(
			view.element,
			"transform",
			`translate(${note.x}, ${note.y})`,
		);
		setAttributeIfChanged(
			view.link,
			"aria-label",
			`${note.label} — ${note.id}`,
		);
		if (
			view.labelText.textContent !== note.label ||
			!view.searchText.length
		) {
			view.labelText.textContent = note.label;
			view.searchText = [
				note.label.toLocaleLowerCase(),
				note.id.toLocaleLowerCase(),
			];
		}
	}

	private labelPin(pin: HTMLInputElement, id: string): void {
		const label = `${this.pinLabel} — ${id}`;
		pin.title = label;
		pin.setAttribute("aria-label", label);
	}

	private labelContextShortcut(target: Element): void {
		if (this.actions.contextMenu) {
			target.setAttribute("aria-keyshortcuts", "Shift+F10 ContextMenu");
		}
	}

	/** Replace a visible file resource without changing the scene geometry. */
	refreshImagePreview(path: string): void {
		const view = this.nodes.get(path);
		if (view && view.frame.height.baseVal.value > GRID.height) {
			this.updateImagePreview(
				view,
				path,
				view.frame.height.baseVal.value,
			);
		}
	}

	private updateImagePreview(
		view: NoteView,
		path: string,
		height: number,
	): void {
		view.imagePreview?.remove();
		view.imagePreview = undefined;
		if (height > GRID.height) {
			this.renderImagePreview(view, path, height);
		}
		this.positionNoteHeader(view, height);
	}

	/** Reserve a compact header when this card has a preview. */
	private positionNoteHeader(view: NoteView, cardHeight: number): void {
		const headerHeight = view.imagePreview ? IMAGE_HEADER : cardHeight;
		setAttributeIfChanged(view.icon, "y", String((headerHeight - 16) / 2));
		setAttributeIfChanged(view.labelBox, "height", String(headerHeight));
		view.element.classList.toggle(
			"has-image-preview",
			Boolean(view.imagePreview),
		);
	}

	/** Let Chromium load the vault resource when the preview nears the viewport. */
	private renderImagePreview(
		view: NoteView,
		path: string,
		height: number,
	): void {
		const resource = this.actions.imageResource?.(path);
		if (!resource) {
			return;
		}
		const { box, content } = this.textBox(
			view.link,
			"gg-image-preview-content",
			IMAGE_INSET,
			IMAGE_HEADER,
			GRID.width - 2 * IMAGE_INSET,
			height - IMAGE_HEADER - IMAGE_INSET,
		);
		const image = this.dom.html("img", "gg-image-preview", content);
		image.alt = "";
		image.loading = "lazy";
		image.decoding = "async";
		image.draggable = false;
		view.imagePreview = box;
		image.src = resource;
	}

	setSearch(query: string, scope: SearchScope): void {
		if (query === this.query && scope === this.searchScope) {
			return;
		}
		const needsUpdate = Boolean(query || this.query);
		this.query = query;
		this.searchScope = scope;
		if (needsUpdate) {
			this.updateSearch();
		}
	}

	private updateSearch(): void {
		const searching = Boolean(this.query);
		const count = this.keyboard.updateMatches(({ kind, path }) => {
			const folder = kind === "folder";
			const view = (folder ? this.folders : this.nodes).get(path)!;
			const type = folder
				? "folders"
				: /\.md$/i.test(path)
					? "notes"
					: "files";
			const match =
				searching &&
				(this.searchScope === "all" || this.searchScope === type) &&
				view.searchText.some((text) => text.includes(this.query));
			const dim = searching && !match;
			view.element.classList.toggle("is-match", match);
			view.element.classList.toggle("is-dim", dim);
			if (folder) {
				view.frame.classList.toggle("is-match", match);
				view.frame.classList.toggle("is-dim", dim);
			}
			return match;
		});
		this.edgeLayer.classList.toggle("has-search-query", searching);
		this.actions.searchChanged(searching ? count : undefined);
	}

	/** Change only cards and edges entering or leaving the active neighborhood. */
	private updateActive(reconcile = false): void {
		const transient = this.hoveredId ?? this.focusedId;
		if (!reconcile && transient === this.transientId) {
			return;
		}
		const active = new Set(this.pins);
		if (transient !== undefined) {
			active.add(transient);
		}
		const related = new Set(active);
		const edges = new Set<SVGPathElement>();
		for (const id of active) {
			for (const neighbor of this.neighbors.get(id) ?? []) {
				related.add(neighbor);
			}
			for (const edge of this.incidentEdges.get(id) ?? []) {
				edges.add(edge);
			}
		}
		const card = (id: string) => this.nodes.get(id)?.element;
		reconcileClass(this.activeIds, active, "is-active", card);
		reconcileClass(this.related, related, "is-related", card);
		reconcileClass(this.activeEdges, edges, "is-active", (edge) => edge);
		this.stage.classList.toggle("has-active-card", active.size > 0);
		this.transientId = transient;
		this.activeIds = active;
		this.related = related;
		this.activeEdges = edges;
	}
	/** Include side arrows in camera bounds without adding spacing to the packed blocks. */
	getSceneSize(viewport: Size): Size {
		if (viewport.width <= 0 || viewport.height <= 0) {
			return this.layout;
		}
		if (!this.sceneSize) {
			this.sceneSize = {
				width: this.layout.width,
				height: this.layout.height,
			};
			if (this.edges.size > 0) {
				const edges = this.edgeLayer.getBBox();
				// One pixel covers half of the widest active edge stroke (1.8 px).
				this.sceneSize.width = Math.max(
					this.sceneSize.width,
					edges.x + edges.width + 1,
				);
				this.sceneSize.height = Math.max(
					this.sceneSize.height,
					edges.y + edges.height + 1,
				);
			}
		}
		return this.sceneSize;
	}
}
