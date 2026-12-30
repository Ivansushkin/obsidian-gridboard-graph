import {
	FOLDER,
	GRID,
	type GridFolder,
	type GridNote,
	type GridLayout,
} from "../layout";
import type { Point, Size } from "../camera";
import { isVerticalGridLink, routeLink } from "../edges";
import {
	isGridCard,
	remapGraphTarget,
	type CardMode,
	type GraphData,
	type GraphEntityTarget,
	type GraphPathChange,
} from "../layout/model";
import { type FolderDisplayMode, type LayoutOptions } from "../settings/model";
import { getFileType } from "../file-types";
import type { GraphDom } from "./dom";
import type { Translate } from "../i18n";
import type { NotePropertySummary } from "../note-properties";
import { CardMeasurer, createPropertyCard } from "./note-properties";
import {
	GraphKeyboardNavigation,
	type NavigationItem,
	type SearchNavigationStep,
} from "./keyboard-navigation";
import { FolderDisplayControls } from "./folder-display";

export type SelectionFitTarget = "pins" | GraphEntityTarget;

export interface GraphSelection {
	files: ReadonlySet<string>;
	folders: ReadonlySet<string>;
}

interface NoteView {
	mode?: CardMode;
	element: SVGGElement;
	link: SVGGElement;
	frame: SVGRectElement;
	icon: SVGSVGElement;
	labelBox: SVGForeignObjectElement;
	labelText: HTMLSpanElement;
	pin: HTMLInputElement;
	pinBox: SVGForeignObjectElement;
	folderId: string;
	previewEnabled?: boolean;
	imagePreview?: SVGForeignObjectElement;
	properties?: {
		box: SVGForeignObjectElement;
		summary?: NotePropertySummary;
		title: string;
		grid: boolean;
	};
}

interface FolderView {
	headerBox: SVGForeignObjectElement;
	element: SVGGElement;
	frame: SVGRectElement;
	header: HTMLDivElement;
	label: HTMLDivElement;
	pin: HTMLInputElement;
	display: FolderDisplayControls;
	gridToggle?: HTMLButtonElement;
	propertiesToggle?: HTMLButtonElement;
	actions: HTMLDivElement;
}

export type LayoutAnchorTarget = GraphEntityTarget & {
	control?: "grid" | "density" | "properties";
	displayMode?: FolderDisplayMode;
};
export type GraphMenuTarget = GraphEntityTarget | { kind: "root" };

export type GraphContextMenuAction = (
	target: GraphMenuTarget,
	anchor: GraphMenuAnchor,
) => void;

export interface GraphMenuAnchor {
	x: number;
	y: number;
	holdHover?: () => (() => void) | undefined;
	keyboard?: { document: Document; restore: () => void };
}

interface HoverHold {
	users: number;
	pointer?: Point | null;
	tracking: AbortController;
	card?: SVGGElement;
}

interface SceneActions {
	isCurrentFile(path: string): boolean;
	open: (id: string, newLeaf: boolean) => void;
	openFocusedResult: (path: string, newLeaf: boolean) => void;
	hover?: (id: string, event: MouseEvent, target: SVGElement) => void;
	contextMenu?: GraphContextMenuAction;
	imageResource?: (path: string) => string | undefined;
	setFolderDisplay(path: string, mode: FolderDisplayMode): void;
	setGridMode(enabled: boolean, path: string): void;
	toggleFolderProperties(path: string): void;
	selectionChanged(hasPins: boolean, target?: SelectionFitTarget): void;
	revealFocus(target: Element): void;
	returnToSearch(): void;
	searchNavigate: (
		step: SearchNavigationStep,
		focused: GraphEntityTarget,
	) => void;
}

const IMAGE_INSET = 8;
const IMAGE_HEADER = 24;
const GRID_ICON_SIZE = 24;
const GRID_LABEL_HEIGHT = 48;
const GRID_LABEL_GAP = 5;
const GRID_LABEL_INSET = 4;

const PIN_SIZE = 22;
const PIN_OFFSET = -8;
const DIMMED_NOTE_OPACITY = 0.2;
const FOLDER_TINT_OPACITY = 0.1;
const EMPHASIZED_FOLDER_TINT_OPACITY = 0.16;
const DIMMED_FOLDER_OPACITY = 0.3;
const folderTintColors = [
	"--gg-folder-fill-color",
	"--gg-folder-match-fill-color",
	"--gg-folder-pin-fill-color",
] as const;
const emptyFolderTint = [0, 0, 0] as const;
type PinKind = "note" | "folder";
type MovableGroup = SVGGElement & {
	moveBefore?(node: Node, before: Node | null): void;
};

function folderDisplayMode(folder: GridFolder): FolderDisplayMode {
	return folder.folded ? "folded" : folder.collapsed ? "compact" : "full";
}

/** Express the composited folder fill as an opaque, theme-aware CSS color. */
function folderControlSurface(tints: readonly number[]): string {
	let weight = Math.max(0, 1 - tints.reduce((sum, tint) => sum + tint, 0));
	let color = "var(--gg-canvas-surface)";
	for (const [index, tint] of tints.entries()) {
		if (!tint) {
			continue;
		}
		weight += tint;
		color = `color-mix(in srgb, var(${folderTintColors[index]!}) ${((tint / weight) * 100).toFixed(5)}%, ${color})`;
	}
	return color;
}

interface HighlightLayers {
	backgroundNotes: SVGGElement;
	searchDimmedNotes: SVGGElement;
	searchTransitionNotes: SVGGElement;
	highlightedNotes: SVGGElement;
	backgroundEdges: SVGGElement;
	highlightedEdges: SVGGElement;
}

interface SearchFade {
	from: number;
	to: number;
}

/** Keep compact pins out of the preceding row's hit area. */
function notePinTop(height: number): number {
	return height < GRID.height ? 0 : PIN_OFFSET;
}

/** Keep focus and browser state attached to SVG cards when changing their paint order. */
function moveSvgElement(
	parent: MovableGroup,
	element: SVGElement,
	before: Element | null = null,
): void {
	if (typeof parent.moveBefore === "function") {
		parent.moveBefore(element, before);
	} else {
		parent.insertBefore(element, before);
	}
}

/** Avoid DOM mutations when the SVG attribute already has its desired value. */
function setAttributeIfChanged(
	element: Element,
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
	private readonly splitOutline: SVGRectElement;
	private splitFile?: string;
	private readonly highlightLayers?: HighlightLayers;
	private searchMotion?: MediaQueryList;
	private readonly searchFades = new Map<
		SVGGElement,
		{ animation: Animation; to: number }
	>();
	readonly keyboard: GraphKeyboardNavigation;
	private readonly nodes = new Map<string, NoteView>();
	private summaries: ReadonlyMap<string, NotePropertySummary> = new Map();
	readonly cardMeasurer: CardMeasurer;
	private deferredTitles = false;

	private cardLocaleChanged = false;
	private readonly folders = new Map<string, FolderView>();
	private foldersEditable = true;
	private readonly pinLabels: Record<PinKind, string>;
	private readonly edges = new Map<string, SVGPathElement>();
	private readonly neighbors = new Map<string, Set<string>>();
	private readonly incidentEdges = new Map<string, Set<SVGPathElement>>();
	private readonly pins = new Set<string>();
	private readonly folderPins = new Set<string>();
	private revealHighlight?: GraphSelection;
	private readonly folderCreationFades = new WeakMap<
		SVGRectElement,
		Animation
	>();
	private hoveredFolder?: FolderView;
	private hoveredId?: string;
	private lastPointer?: Point;
	private pointerId?: number;
	private pointerFrame?: { win: Window; id: number; point?: Point };
	private focusedId?: string;
	private focusInView = true;
	private dimBackground = false;
	private interactionPaused = false;
	private hoverHold?: HoverHold;
	private visibleFocusCard: SVGGElement | null = null;
	private visibleFocusPin: Element | null = null;
	private transientId?: string;
	private activeIds = new Set<string>();
	private related = new Set<string>();
	private activeEdges = new Set<SVGPathElement>();
	private query = "";
	private searchPaths: ReadonlySet<string> = new Set();
	private searchFocus?: string;
	private staticSearch = false;
	private sceneSize?: Size;
	layout: GridLayout = {
		notes: [],
		hasRootFiles: false,
		links: [],
		folders: [],
		blocks: [],
		columns: [],
		width: 0,
		height: 0,
	};

	get needsMeasure(): boolean {
		return this.deferredTitles || this.cardMeasurer.needsMeasure;
	}

	/** Measure line wrapping in this window at layout scale, before packing the frames. */
	measureFoldedTitles(paths: readonly string[]): string[] {
		this.deferredTitles =
			paths.length > 0 && !this.dom.root.getClientRects().length;
		if (!paths.length || this.deferredTitles) {
			return [];
		}
		const area = this.dom.html(
			"div",
			"gg-folder-measure gg-folder-header is-folded",
			this.dom.root,
		);
		area.style.width = FOLDER.foldedContentWidth + "px";
		try {
			const labels = paths.map((path) => {
				const label = this.dom.html(
					"div",
					"gg-truncated-label gg-folder-label",
					area,
				);
				label.textContent = path.slice(path.lastIndexOf("/") + 1);
				return label;
			});
			return paths.filter(
				(_, i) => labels[i]!.offsetHeight > FOLDER.titleLineHeight,
			);
		} finally {
			area.remove();
		}
	}

	constructor(
		private readonly dom: GraphDom,
		private readonly markerId: string,
		private readonly actions: SceneActions,
		private readonly signal: AbortSignal,
		private readonly t: Translate,
	) {
		this.cardMeasurer = new CardMeasurer(dom.root);
		this.pinLabels = { note: t("pinFile"), folder: t("pinFolder") };
		this.svg = this.dom.vector("svg", {
			class: "gg-canvas",
			tabindex: "0",
		});
		this.keyboard = new GraphKeyboardNavigation(
			this.svg,
			(target) => {
				if (!this.interactionPaused) {
					actions.revealFocus(target);
				}
			},
			() => actions.returnToSearch(),
			signal,
			actions.searchNavigate,
		);
		const defs = this.dom.vector("defs");
		for (const [id, size] of [
			[this.markerId, "6"],
			[`${this.markerId}-vertical`, "8"],
		] as const) {
			const marker = this.dom.vector("marker", {
				id,
				viewBox: "0 0 10 10",
				refX: "9",
				refY: "5",
				markerWidth: size,
				markerHeight: size,
				orient: "auto-start-reverse",
			});
			marker.append(
				this.dom.vector("path", {
					d: "M 0 1 L 9 5 L 0 9 z",
					fill: "context-stroke",
				}),
			);
			defs.append(marker);
		}
		this.svg.append(defs);
		this.stage = this.dom.vector("g", { class: "gg-stage" });
		this.stage.style.setProperty(
			"--gg-folder-tint-opacity",
			String(FOLDER_TINT_OPACITY),
		);
		this.stage.style.setProperty(
			"--gg-folder-emphasis-opacity",
			String(EMPHASIZED_FOLDER_TINT_OPACITY),
		);
		this.stage.style.setProperty(
			"--gg-folder-dim-opacity",
			String(DIMMED_FOLDER_OPACITY),
		);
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
		this.splitOutline = this.dom.vector("rect", {
			class: "gg-split-outline",
			"aria-hidden": "true",
		});
		if (typeof (this.noteLayer as MovableGroup).moveBefore === "function") {
			this.highlightLayers = {
				backgroundNotes: this.dom.vector("g", {
					class: "gg-notes-background",
				}),
				searchDimmedNotes: this.dom.vector("g", {
					class: "gg-notes-search-dimmed",
				}),
				searchTransitionNotes: this.dom.vector("g", {
					class: "gg-notes-search-transition",
				}),
				highlightedNotes: this.dom.vector("g", {
					class: "gg-notes-highlighted",
				}),
				backgroundEdges: this.dom.vector("g", {
					class: "gg-edges-background",
				}),
				highlightedEdges: this.dom.vector("g", {
					class: "gg-edges-highlighted",
				}),
			};
			const layers = this.highlightLayers;
			this.noteLayer.append(
				layers.backgroundNotes,
				layers.searchDimmedNotes,
				layers.searchTransitionNotes,
				layers.highlightedNotes,
			);
			this.edgeLayer.append(
				layers.backgroundEdges,
				layers.highlightedEdges,
			);
			this.stage.classList.add("has-highlight-layers");
			signal.addEventListener("abort", () => this.finishSearchFades(), {
				once: true,
			});
		}
		this.folderLayer.addEventListener(
			"click",
			(event) => {
				const button = (event.target as Element).closest(
					".gg-folder-actions button",
				);
				const id = button
					?.closest(".gg-folder")
					?.getAttribute("data-folder");
				if (button && id && this.foldersEditable) {
					if (
						button.classList.contains("gg-folder-properties-toggle")
					) {
						this.actions.toggleFolderProperties(id);
					} else if (
						button.classList.contains("gg-folder-grid-toggle")
					) {
						this.actions.setGridMode(
							button.getAttribute("aria-pressed") !== "true",
							id,
						);
					} else {
						const mode = this.folders
							.get(id)
							?.display.modeAt(button);
						if (mode) {
							this.actions.setFolderDisplay(id, mode);
						}
					}
				}
			},
			{ signal },
		);
		this.folderLayer.addEventListener(
			"change",
			(event) => {
				const id = (event.target as Element)
					.closest(".gg-folder")
					?.getAttribute("data-folder");
				const view = id ? this.folders.get(id) : undefined;
				if (!id || !view || view.pin !== event.target) {
					return;
				}
				view.element.classList.toggle("is-pinned", view.pin.checked);
				if (view.pin.checked) {
					this.folderPins.add(id);
				} else {
					this.folderPins.delete(id);
				}
				this.updateFolderPinHighlights();
				this.notifySelectionChanged();
			},
			{ signal },
		);
		this.bindNotes();
		this.bindPointer();
		if (actions.contextMenu) {
			this.bindContextMenu(actions.contextMenu);
		}
	}

	/** Use the scene's paint order so files and nested folders win over parent frames. */
	private bindContextMenu(open: GraphContextMenuAction): void {
		this.svg.setAttribute("aria-keyshortcuts", "Shift+F10 ContextMenu");
		this.svg.addEventListener(
			"contextmenu",
			(event) => {
				if (event.button !== 2 || event.defaultPrevented) {
					return;
				}
				const entity = this.entityAt(event.target);
				const file = entity?.getAttribute("data-note");
				const path =
					file ??
					entity?.getAttribute("data-folder") ??
					entity?.getAttribute("data-folder-frame");
				if (path || event.target === this.svg) {
					event.preventDefault();
					event.stopPropagation();
					const point = { x: event.clientX, y: event.clientY };
					const target: GraphMenuTarget = path
						? { kind: file ? "file" : "folder", path }
						: { kind: "root" };
					open(target, {
						...point,
						holdHover:
							target.kind === "root"
								? undefined
								: () => this.holdMenuHover(target, point),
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
					(!item && target !== this.svg) ||
					event.defaultPrevented ||
					event.isComposing ||
					event.repeat ||
					event.altKey ||
					event.ctrlKey ||
					event.metaKey
				) {
					return;
				}
				if (
					event.key !== "ContextMenu" &&
					!(event.key === "F10" && event.shiftKey)
				) {
					return;
				}
				if (item) {
					this.actions.revealFocus(target);
				}
				const box = target.getBoundingClientRect();
				event.preventDefault();
				event.stopPropagation();
				open(
					item
						? { kind: item.kind, path: item.path }
						: { kind: "root" },
					{
						x: box.left + box.width / 2,
						y: box.top + box.height / 2,
						holdHover: item
							? () => this.holdMenuHover(item)
							: undefined,
						keyboard: {
							document: target.ownerDocument,
							restore: this.keyboard.restoreAfterPopup(target),
						},
					},
				);
			},
			{ signal: this.signal },
		);
	}

	/** Retain only an existing hover of this entity, including either surface of a folder. */
	private holdMenuHover(
		target: GraphEntityTarget,
		pointer?: Point,
	): (() => void) | undefined {
		const matches =
			target.kind === "file"
				? this.hoveredId === target.path
				: this.hoveredId === undefined &&
					this.hoveredFolder !== undefined &&
					this.folders.get(target.path) === this.hoveredFolder;
		if (!matches) {
			return undefined;
		}
		return this.holdPointerHover(pointer ?? this.lastPointer);
	}

	/** Resolve the topmost card, heading or frame from the browser's hit target. */
	private entityAt(target: EventTarget | null): Element | null {
		const entity = (target as Element | null)?.closest?.(
			"[data-note], [data-folder], [data-folder-frame]",
		);
		return entity && this.svg.contains(entity) ? entity : null;
	}

	/** Resolve a frame, heading or any part of a card to its owning folder. */
	private owningFolderId(entity: Element | null) {
		const note = entity?.getAttribute("data-note");
		return note
			? this.nodes.get(note)?.folderId
			: (entity?.getAttribute("data-folder") ??
					entity?.getAttribute("data-folder-frame"));
	}

	/** A root card has an empty folder ID. An unknown target must not fall through to root. */
	dropTargetAt(target: Element | null) {
		const entity = this.entityAt(target);
		if (
			!entity?.hasAttribute("data-note") &&
			target?.closest("button, input, .gg-folder-pin-box")
		) {
			return;
		}
		const path = this.owningFolderId(entity);
		if (target === this.svg || path === "") {
			return { path: "/", frame: this.svg, folded: false };
		}
		const folder = path && this.folders.get(path);
		if (path && folder) {
			return {
				path,
				frame: folder.frame,
				folded: folder.header.classList.contains("is-folded"),
			};
		}
		return;
	}

	/** Resolve the current visual bounds and, for local folder actions, the initiating control. */
	layoutAnchorElements(
		target: LayoutAnchorTarget,
	): { bounds: Element; anchor: Element } | undefined {
		if (target.kind === "file") {
			const card = this.nodes.get(target.path)?.frame;
			return card && { bounds: card, anchor: card };
		}
		const folder = this.folders.get(target.path);
		if (!folder) {
			return;
		}
		const anchor =
			target.control === "grid"
				? folder.gridToggle
				: target.control === "properties"
					? folder.propertiesToggle
					: target.control === "density"
						? target.displayMode
							? folder.display.button(target.displayMode)
							: folder.display.element
						: folder.label;
		return (
			anchor && {
				bounds:
					target.control === "properties" ? anchor : folder.headerBox,
				anchor,
			}
		);
	}

	/** Recover missed SVG exits and follow the current window's motion preference. */
	bindDocument(signal: AbortSignal): void {
		const doc = this.svg.ownerDocument;
		const outside = (event: PointerEvent) => {
			if (
				!this.lastPointer ||
				this.hoverHold ||
				!this.ownsPointer(event)
			) {
				return;
			}
			if (
				event.type === "pointerleave" ||
				!this.svg.contains(event.target as Node)
			) {
				this.clearPointerHover();
			}
		};
		doc.addEventListener("pointermove", outside, { signal, capture: true });
		doc.documentElement.addEventListener("pointerleave", outside, {
			signal,
		});
		if (!this.highlightLayers) {
			return;
		}
		this.finishSearchFades();
		this.searchMotion = this.svg.ownerDocument.defaultView?.matchMedia(
			"(prefers-reduced-motion: no-preference)",
		);
		this.searchMotion?.addEventListener(
			"change",
			() => {
				if (!this.searchMotion?.matches) {
					this.finishSearchFades();
				}
			},
			{ signal },
		);
	}

	private ownsPointer(event: PointerEvent): boolean {
		return (
			event.pointerType !== "touch" &&
			(this.pointerId === undefined || event.pointerId === this.pointerId)
		);
	}

	/** Track the actual hit even when a replaced element missed its exit event. */
	private bindPointer(): void {
		const signal = this.signal;
		const track = (event: PointerEvent) => {
			if (
				event.pointerType === "touch" ||
				this.hoverHold ||
				this.svg.hasPointerCapture(event.pointerId)
			) {
				return;
			}
			this.pointerId = event.pointerId;
			this.lastPointer = { x: event.clientX, y: event.clientY };
			this.syncPointerTarget(event.target);
			if (event.type === "pointerover") {
				const card = this.noteAt(event.target);
				if (card && card !== this.noteAt(event.relatedTarget)) {
					this.actions.hover?.(card.dataset.note!, event, card);
				}
			}
		};
		this.svg.addEventListener("pointerover", track, { signal });
		this.svg.addEventListener("pointermove", track, { signal });
		this.noteLayer.addEventListener(
			"pointerout",
			(event) => {
				if (!this.ownsPointer(event)) {
					return;
				}
				if (
					this.noteAt(event.target) !==
					this.noteAt(event.relatedTarget)
				) {
					this.lastPointer = this.svg.contains(
						event.relatedTarget as Node | null,
					)
						? { x: event.clientX, y: event.clientY }
						: undefined;
					this.syncPointerTarget(event.relatedTarget);
				}
			},
			{ signal },
		);
		for (const type of ["pointerleave", "pointercancel"] as const) {
			this.svg.addEventListener(
				type,
				(event) => {
					if (this.ownsPointer(event)) {
						this.clearPointerHover();
					}
				},
				{ signal },
			);
		}
		signal.addEventListener("abort", () => this.cancelPointerCheck(), {
			once: true,
		});
	}

	private cancelPointerCheck(): void {
		if (this.pointerFrame) {
			this.pointerFrame.win.cancelAnimationFrame(this.pointerFrame.id);
			this.pointerFrame = undefined;
		}
	}

	/** Check only the focused card and the topmost element under a stationary pointer. */
	schedulePointerCheck(): void {
		const doc = this.svg.ownerDocument;
		const win = doc.defaultView;
		if (this.pointerFrame) {
			this.pointerFrame.point = this.lastPointer;
			return;
		}
		if (
			!win ||
			this.signal.aborted ||
			(!this.focusedId && (!this.lastPointer || this.hoverHold))
		) {
			return;
		}
		const id = win.requestAnimationFrame(() => {
			if (this.pointerFrame?.win !== win || this.pointerFrame.id !== id) {
				return;
			}
			const point = this.pointerFrame.point;
			this.pointerFrame = undefined;
			if (doc !== this.svg.ownerDocument || doc.hidden) {
				return;
			}
			if (this.focusedId) {
				const card = this.nodes
					.get(this.focusedId)
					?.frame.getBoundingClientRect();
				const box = this.svg.getBoundingClientRect();
				const visible =
					!!card &&
					Math.max(card.left, box.left) <
						Math.min(card.right, box.right) &&
					Math.max(card.top, box.top) <
						Math.min(card.bottom, box.bottom);
				if (this.focusInView !== visible) {
					this.focusInView = visible;
					this.updateActive();
				}
			}
			if (
				!point ||
				point !== this.lastPointer ||
				this.hoverHold ||
				(this.pointerId !== undefined &&
					this.svg.hasPointerCapture(this.pointerId))
			) {
				return;
			}
			const target = doc.elementFromPoint(point.x, point.y);
			if (!this.svg.contains(target)) {
				this.clearPointerHover();
				return;
			}
			this.syncPointerTarget(target);
		});
		this.pointerFrame = { win, id, point: this.lastPointer };
	}

	/** Capture hides the real event target. Only a known release point can restore hover. */
	finishPan(release?: PointerEvent): void {
		this.clearPointerHover();
		if (release && release.pointerType !== "touch") {
			this.pointerId = release.pointerId;
			this.lastPointer = { x: release.clientX, y: release.clientY };
			this.schedulePointerCheck();
		}
	}

	private clearPointerHover(): void {
		if (!this.focusedId) {
			this.cancelPointerCheck();
		}
		this.pointerId = undefined;
		this.lastPointer = undefined;
		this.syncPointerTarget(null);
	}

	/** A late menu callback must not restore coordinates belonging to a previous window. */
	resetPointer(): void {
		this.cancelPointerCheck();
		this.releaseHold();
		this.clearPointerHover();
	}

	private syncPointerTarget(target: EventTarget | null): void {
		if (this.hoverHold) {
			return;
		}
		const entity = this.entityAt(target);
		const id = entity?.getAttribute("data-note") ?? undefined;
		if (id !== this.hoveredId) {
			this.hoveredId = id;
			this.updateActive();
		}
		const folderId = this.owningFolderId(entity);
		const folder = folderId ? this.folders.get(folderId) : undefined;
		if (folder !== this.hoveredFolder) {
			this.hoveredFolder?.element.classList.remove("is-hovered");
			folder?.element.classList.add("is-hovered");
			this.hoveredFolder = folder;
		}
	}

	/** Invalidate old identities before layout can reuse their DOM nodes. */
	invalidateTargets(changed: (target: GraphEntityTarget) => boolean): void {
		this.keyboard.invalidateTargets(changed);
		const folder = this.hoveredFolder?.element.dataset.folder;
		if (
			(this.hoveredId &&
				changed({ kind: "file", path: this.hoveredId })) ||
			(folder && changed({ kind: "folder", path: folder }))
		) {
			this.resetPointer();
		}
	}

	/** Patch existing SVG elements, capturing focus when the asynchronous scene is applied. */
	applyLayout(
		layout: GridLayout,
		summaries: ReadonlyMap<string, NotePropertySummary>,
		{ imagePreviews }: LayoutOptions,
		pathChanges: readonly GraphPathChange[] = [],
		canonical?: GraphData,
	): void {
		this.finishSearchFades();
		const activeElement = this.dom.root.ownerDocument.activeElement;
		this.layout = layout;
		this.summaries = summaries;

		this.sceneSize = undefined;
		this.incidentEdges.clear();
		this.neighbors.clear();
		const byId = new Map(this.layout.notes.map((note) => [note.id, note]));
		const hadFolderPins =
			this.folderPins.size > 0 ||
			Boolean(this.revealHighlight?.folders.size);
		const exists = (target: GraphEntityTarget): boolean =>
			target.kind === "folder"
				? (canonical?.folders.includes(target.path) ??
					layout.folders.some(({ id }) => id === target.path))
				: (canonical ?? layout).notes.some(
						({ id }) => id === target.path,
					);
		const pinsChanged =
			this.hasPins &&
			this.remapPins(
				pathChanges,
				(target) =>
					(target.kind === "file" && byId.has(target.path)) ||
					exists(target),
			);
		for (const [id, view] of this.nodes) {
			if (!byId.has(id)) {
				this.nodes.delete(id);
				view.element.remove();
			}
		}

		this.renderFolders();
		if (hadFolderPins || this.folderPins.size > 0) {
			this.applyFolderPinClasses();
		}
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
				});
				this.edges.set(key, edge);
				(
					this.highlightLayers?.backgroundEdges ?? this.edgeLayer
				).append(edge);
			}
			const from = byId.get(source)!;
			const to = byId.get(target)!;
			const marker = isVerticalGridLink(from, to)
				? `${this.markerId}-vertical`
				: this.markerId;
			setAttributeIfChanged(edge, "marker-end", `url(#${marker})`);
			setAttributeIfChanged(
				edge,
				"d",
				routeLink(
					from,
					to,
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
		const nextCards = new Map<SVGGElement, Element | null>();
		for (const note of this.layout.notes) {
			this.renderNote(note, imagePreviews);
			const card = this.nodes.get(note.id)!.element;
			const parent = card.parentNode as SVGGElement;
			const nextCard = nextCards.get(parent);
			const before =
				nextCard === undefined ? parent.firstElementChild : nextCard;
			if (card === before) {
				nextCards.set(parent, card.nextElementSibling);
			} else {
				moveSvgElement(parent, card, before);
				nextCards.set(parent, before);
			}
		}
		this.cardLocaleChanged = false;
		this.updateSplitOutline();
		if (this.hoveredId && !byId.has(this.hoveredId)) {
			this.hoveredId = undefined;
		}
		if (this.focusedId && !byId.has(this.focusedId)) {
			this.focusedId = undefined;
		}
		this.keyboard.replace(this.navigationItems(), activeElement, exists);
		this.syncVisibleFocus(this.svg.ownerDocument.activeElement);
		if (this.query) {
			this.updateSearch();
		} else {
			this.updateFolderControlSurfaces();
		}
		this.updateActive(true);
		this.schedulePointerCheck();
		if (pinsChanged || this.hasPins || this.splitFile) {
			this.notifySelectionChanged();
		}
	}

	setSplitFile(path?: string): void {
		if (this.splitFile !== path) {
			if (this.splitFile) {
				this.nodes
					.get(this.splitFile)
					?.frame.classList.remove("is-split-file");
			}
			this.splitFile = path;
			this.updateSplitOutline();
			if (!this.hasPins) {
				this.notifySelectionChanged();
			}
		}
	}

	/** Keep the outline outside the fading note layers and clear of adjacent compact rows. */
	private updateSplitOutline(): void {
		const view = this.splitFile && this.nodes.get(this.splitFile);
		const outline = this.splitOutline;
		if (!view) {
			outline.remove();
			return;
		}
		// Replace the native stroke and overlap it by half its width, below the pin control.
		view.frame.classList.add("is-split-file");
		const scaleX = view.mode === "compact-list" ? 3 : 1;
		const offsetX = 1.5;
		const offsetY = offsetX / scaleX;
		const radius = view.frame.rx.baseVal.value;
		outline.setAttribute(
			"transform",
			`${view.element.getAttribute("transform")} scale(${scaleX} 1)`,
		);
		outline.setAttribute("stroke-width", String(2 * offsetY));
		outline.setAttribute("x", String(-offsetX / scaleX));
		outline.setAttribute("y", String(-offsetY));
		outline.setAttribute("rx", String((radius + offsetX) / scaleX));
		outline.setAttribute("ry", String(radius + offsetY));
		outline.setAttribute(
			"width",
			String((view.frame.width.baseVal.value + 2 * offsetX) / scaleX),
		);
		outline.setAttribute(
			"height",
			String(view.frame.height.baseVal.value + 2 * offsetY),
		);
		if (!outline.parentNode) {
			this.stage.insertBefore(outline, this.noteLayer);
		}
	}

	/** Keep the folder name available for search focus independently of its display controls. */
	private navigationItems(): NavigationItem[] {
		const notes = this.layout.notes.map(
			({ id, x, y, width, height }): NavigationItem => {
				const { link, pin } = this.nodes.get(id)!;
				return {
					path: id,
					kind: "file",
					target: link,
					pin,
					box: { x, y, width, height },
				};
			},
		);
		const folders = this.layout.folders.map((folder): NavigationItem => {
			const {
				id,
				x,
				y,
				contentWidth,
				hasDirectFiles,
				folded,
				headerHeight,
			} = folder;
			const { display, gridToggle, propertiesToggle, label, pin } =
				this.folders.get(id)!;
			return {
				path: id,
				kind: "folder",
				folderLabel: label,
				target:
					hasDirectFiles || folded
						? display.button(folderDisplayMode(folder))
						: label,
				gridToggle,
				propertiesToggle,
				pin,
				displayButtons: display.buttons,
				box: {
					x: x + FOLDER.padding,
					y: y + FOLDER.headerTop,
					width: contentWidth,
					height: headerHeight,
				},
			};
		});
		return [...notes, ...folders];
	}

	private get hasPins(): boolean {
		return this.pins.size > 0 || this.folderPins.size > 0;
	}

	/** Hidden pins still take precedence. Only a rendered split card can offer a fallback. */
	get selectionFitTarget(): SelectionFitTarget | undefined {
		if (this.hasPins) {
			return this.hasVisibleSelection({
				files: this.pins,
				folders: this.folderPins,
			})
				? "pins"
				: undefined;
		}
		return this.splitFile ? this.fileFitTarget(this.splitFile) : undefined;
	}

	/** Fit a visible file with its immediate folder, or just its card at the vault root. */
	fileFitTarget(path: string): GraphEntityTarget | undefined {
		const card = this.nodes.get(path);
		if (!card) {
			return;
		}
		return this.folders.has(card.folderId)
			? { kind: "folder", path: card.folderId }
			: { kind: "file", path };
	}

	private notifySelectionChanged(): void {
		this.actions.selectionChanged(this.hasPins, this.selectionFitTarget);
	}

	hasVisibleSelection({ files, folders }: GraphSelection): boolean {
		for (const path of files) {
			if (this.nodes.has(path)) {
				return true;
			}
		}
		for (const path of folders) {
			if (this.folders.has(path)) {
				return true;
			}
		}
		return false;
	}

	/** Capture the explicit pins addressed by a successful selection fit. */
	getPinnedTargets(): GraphEntityTarget[] {
		return [
			...Array.from(this.pins, (path) => ({
				kind: "file" as const,
				path,
			})),
			...Array.from(this.folderPins, (path) => ({
				kind: "folder" as const,
				path,
			})),
		];
	}

	isPinned(target: GraphEntityTarget): boolean {
		return (target.kind === "folder" ? this.folderPins : this.pins).has(
			target.path,
		);
	}

	/** Update explicit pins and visible controls when Obsidian moves or removes a path. */
	applyPinPathChanges(
		changes: readonly GraphPathChange[],
		canonical?: GraphData,
	): void {
		if (
			changes.length &&
			this.remapPins(changes, (target) =>
				target.kind === "folder"
					? (canonical?.folders.includes(target.path) ??
						this.folders.has(target.path))
					: (canonical?.notes.some(({ id }) => id === target.path) ??
						this.nodes.has(target.path)),
			)
		) {
			this.updateFolderPinHighlights();
			this.updateActive(true);
			this.notifySelectionChanged();
		}
	}

	private remapPins(
		changes: readonly GraphPathChange[],
		exists: (target: GraphEntityTarget) => boolean,
	): boolean {
		const previous = this.getPinnedTargets();
		const next = previous.map((target) => {
			const moved = remapGraphTarget(target, changes);
			return moved && exists(moved) ? moved : undefined;
		});
		if (previous.every((target, index) => target === next[index])) {
			return false;
		}
		this.pins.clear();
		this.folderPins.clear();
		for (const target of next) {
			if (target) {
				(target.kind === "folder" ? this.folderPins : this.pins).add(
					target.path,
				);
			}
		}
		for (const target of [...previous, ...this.getPinnedTargets()]) {
			const view = (
				target.kind === "folder" ? this.folders : this.nodes
			).get(target.path);
			if (view) {
				view.pin.checked = this.isPinned(target);
				view.element.classList.toggle("is-pinned", view.pin.checked);
			}
		}
		return true;
	}

	/** Clear explicit pins while keeping search and transient highlighting. */
	clearPins(): void {
		const hadFolderPins = this.folderPins.size > 0;
		const cleared: SVGElement[] = [];
		for (const [pins, views] of [
			[this.pins, this.nodes],
			[this.folderPins, this.folders],
		] as const) {
			for (const id of pins) {
				const view = views.get(id);
				if (view) {
					view.pin.checked = false;
					cleared.push(view.element);
				}
			}
			pins.clear();
		}
		if (hadFolderPins) {
			this.updateFolderPinHighlights();
		}
		this.updateActive(true);
		for (const element of cleared) {
			element.classList.remove("is-pinned");
		}
		this.notifySelectionChanged();
	}

	private updateFolderPinHighlights(fade = false): void {
		this.applyFolderPinClasses(fade);
		this.updateFolderControlSurfaces();
	}

	/** Follow canonical path order, which places each parent before its descendants. */
	private applyFolderPinClasses(fade = false): void {
		const window = this.svg.ownerDocument.defaultView;
		const motionWindow =
			fade &&
			window?.matchMedia("(prefers-reduced-motion: no-preference)")
				.matches
				? window
				: undefined;
		const paint = (style: CSSStyleDeclaration) => ({
			fill: style.fill,
			stroke: style.stroke,
			strokeWidth: style.strokeWidth,
		});
		const highlighted = new Map<string, "pin" | "reveal">();
		for (const { id, parentId } of this.layout.folders) {
			const inherited =
				parentId === null ? undefined : highlighted.get(parentId);
			const pinned = inherited === "pin" || this.folderPins.has(id);
			const active =
				pinned ||
				inherited === "reveal" ||
				this.revealHighlight?.folders.has(id) === true;
			if (active) {
				highlighted.set(id, pinned ? "pin" : "reveal");
			}
			const { element, frame } = this.folders.get(id)!;
			if (active) {
				this.folderCreationFades.get(frame)?.cancel();
			}
			const before =
				motionWindow &&
				!active &&
				frame.classList.contains("is-pin-highlighted")
					? paint(motionWindow.getComputedStyle(frame))
					: undefined;
			element.classList.toggle("is-pin-highlighted", active);
			frame.classList.toggle("is-pin-highlighted", active);
			frame.classList.toggle(
				"is-pin-outlined",
				active && inherited !== "pin",
			);
			if (before && motionWindow) {
				this.folderCreationFades.set(
					frame,
					frame.animate(
						[before, paint(motionWindow.getComputedStyle(frame))],
						{ duration: 180, easing: "ease" },
					),
				);
			}
		}
	}

	/** Match the translucent frame stack with a solid surface above graph edges. */
	private updateFolderControlSurfaces(): void {
		const byPath = new Map<string, number[]>();
		for (const { id, parentId } of this.layout.folders) {
			const { frame, header } = this.folders.get(id)!;
			const pinned = frame.classList.contains("is-pin-highlighted");
			const focused = frame.classList.contains("is-search-focused");
			const dimmed = !pinned && frame.classList.contains("is-dim");
			const alpha =
				(pinned || focused
					? EMPHASIZED_FOLDER_TINT_OPACITY
					: FOLDER_TINT_OPACITY) *
				(dimmed ? DIMMED_FOLDER_OPACITY : 1);
			const parent = parentId === null ? undefined : byPath.get(parentId);
			const tints = (parent ?? emptyFolderTint).map(
				(tint) => tint * (1 - alpha),
			);
			const index = focused ? 1 : pinned ? 2 : 0;
			tints[index] = tints[index]! + alpha;
			byPath.set(id, tints);

			const surface = folderControlSurface(tints);
			if (
				header.style.getPropertyValue("--gg-folder-control-surface") !==
				surface
			) {
				header.style.setProperty(
					"--gg-folder-control-surface",
					surface,
				);
			}
		}
	}

	/** Reveal the closest visible ancestor if a folded branch hides every edited item. */
	visibleSelection(
		targets: readonly GraphEntityTarget[],
		allowAncestor: boolean,
	): GraphSelection | undefined {
		const files = new Set<string>();
		const folders = new Set<string>();
		for (const { kind, path } of targets) {
			if (kind === "file" && this.nodes.has(path)) {
				files.add(path);
			} else if (kind === "folder" && this.folders.has(path)) {
				folders.add(path);
			}
		}
		if (!files.size && !folders.size && allowAncestor && targets[0]) {
			const ancestor = this.keyboard.visibleAncestor(targets[0].path);
			if (ancestor) {
				folders.add(ancestor.path);
			}
		}
		return files.size || folders.size ? { files, folders } : undefined;
	}

	/** Show pin emphasis without updating explicit pins or their controls. */
	setRevealHighlight(selection?: GraphSelection, fade = false): void {
		const previous = this.revealHighlight;
		this.revealHighlight = selection;
		if (previous?.folders.size || selection?.folders.size) {
			this.updateFolderPinHighlights(fade);
		}
		if (previous?.files.size || selection?.files.size) {
			this.updateActive(true, fade);
		}
	}

	/** Keep matching frames below edges and interactive headings above them, in depth order. */
	private renderFolders(): void {
		const ids = new Set(this.layout.folders.map((folder) => folder.id));
		for (const [id, view] of this.folders) {
			if (!ids.has(id)) {
				if (view === this.hoveredFolder) {
					this.hoveredFolder = undefined;
				}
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
			view.header.classList.toggle("is-folded", folder.folded);
			setAttributeIfChanged(view.frame, "transform", transform);
			setAttributeIfChanged(view.frame, "width", String(folder.width));
			setAttributeIfChanged(view.frame, "height", String(folder.height));
			setAttributeIfChanged(
				view.headerBox,
				"width",
				String(folder.contentWidth),
			);
			setAttributeIfChanged(
				view.headerBox,
				"height",
				String(folder.headerHeight),
			);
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
		element.append(
			this.dom.vector("rect", {
				class: "gg-folder-pin-hover",
				width: String(FOLDER.padding),
				height: String(FOLDER.headerHeight),
				"aria-hidden": "true",
			}),
		);
		const { box: headerBox, content: header } = this.textBox(
			element,
			"gg-folder-header",
			FOLDER.padding,
			FOLDER.headerTop,
			folder.contentWidth,
			folder.headerHeight,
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
		const actions = this.dom.html("div", "gg-folder-actions", header);
		const display = new FolderDisplayControls(
			this.dom,
			actions,
			this.t,
			folder.id,
		);
		for (const button of display.buttons) {
			this.labelContextShortcut(button);
		}
		const { pin } = this.createPin("folder", element, folder.id);
		return {
			element,
			frame,
			headerBox,
			actions,
			header,
			label,
			display,
			pin,
		};
	}

	/** Keep display buttons stable and offer only controls that apply to direct files. */
	private updateFolderButton(folder: GridFolder, view: FolderView): void {
		view.display.sync(
			folderDisplayMode(folder),
			folder.grid,
			this.foldersEditable,
			this.foldersEditable,
		);
		if (folder.hasDirectMarkdown) {
			if (!view.propertiesToggle) {
				const button = this.createFolderToggle(
					view,
					"gg-folder-properties-toggle",
				);
				this.dom.addPropertiesIcon(button, 16);
				view.propertiesToggle = button;
			}
			setAttributeIfChanged(
				view.propertiesToggle,
				"aria-pressed",
				String(folder.propertiesEnabled),
			);
			this.labelFolderProperties(view.propertiesToggle, folder);
		} else {
			view.propertiesToggle?.remove();
			view.propertiesToggle = undefined;
		}
		if (!folder.hasDirectFiles) {
			view.gridToggle?.remove();
			view.gridToggle = undefined;
			return;
		}
		if (!view.gridToggle) {
			const toggle = this.createFolderToggle(
				view,
				"gg-folder-grid-toggle",
			);
			this.dom.addGridIcon(toggle, 16);
			view.gridToggle = toggle;
		}
		setAttributeIfChanged(
			view.gridToggle,
			"aria-pressed",
			String(folder.grid),
		);
		this.labelFolderGridButton(view.gridToggle, folder.id);
	}

	private createFolderToggle(
		view: FolderView,
		className: string,
	): HTMLButtonElement {
		const button = this.dom.html("button", className, view.actions);
		button.type = "button";
		button.tabIndex = -1;
		button.setAttribute("aria-disabled", String(!this.foldersEditable));
		this.labelContextShortcut(button);
		view.actions.insertBefore(
			button,
			view.propertiesToggle ?? view.display.element,
		);
		return button;
	}

	private labelFolderProperties(
		button: HTMLButtonElement,
		folder: GridFolder,
	): void {
		const caption = this.t("showNoteProperties");
		setAttributeIfChanged(
			button,
			"aria-label",
			`${caption} — ${folder.id}`,
		);
		const title =
			folder.folded || folder.collapsed
				? this.t(
						folder.propertiesEnabled
							? "folderPropertiesOn"
							: "folderPropertiesOff",
					)
				: this.t(
						folder.propertiesEnabled
							? "hideProperties"
							: "showProperties",
					);
		setAttributeIfChanged(button, "title", title);
	}

	private labelFolderGridButton(
		button: HTMLButtonElement,
		path: string,
	): void {
		const label = this.t("squareGrid");
		const showList = button.getAttribute("aria-pressed") === "true";
		setAttributeIfChanged(
			button,
			"title",
			this.t(showList ? "showAsList" : "showAsGrid"),
		);
		setAttributeIfChanged(button, "aria-label", `${label} — ${path}`);
	}

	localize(): void {
		this.cardLocaleChanged = true;
		for (const [kind, views, key] of [
			["note", this.nodes, "pinFile"],
			["folder", this.folders, "pinFolder"],
		] as const) {
			const caption = this.t(key);
			if (this.pinLabels[kind] !== caption) {
				this.pinLabels[kind] = caption;
				for (const [id, { pin }] of views) {
					this.labelPin(pin, id, caption);
				}
			}
		}
		for (const folder of this.layout.folders) {
			const view = this.folders.get(folder.id);
			view?.display.localize();
			if (view?.propertiesToggle) {
				this.labelFolderProperties(view.propertiesToggle, folder);
			}
			if (view?.gridToggle) {
				this.labelFolderGridButton(view.gridToggle, folder.id);
			}
		}
	}

	setFoldersEditable(editable: boolean): void {
		if (editable === this.foldersEditable) {
			return;
		}
		this.foldersEditable = editable;
		for (const folder of this.layout.folders) {
			const view = this.folders.get(folder.id)!;
			view.display.sync(
				folderDisplayMode(folder),
				folder.grid,
				editable,
				editable,
			);
			view.gridToggle?.setAttribute("aria-disabled", String(!editable));
			view.propertiesToggle?.setAttribute(
				"aria-disabled",
				String(!editable),
			);
		}
	}

	/** Attach only dimensions to the immutable worker data, leaving text in this document. */
	measureCards(
		data: GraphData,
		summaries: ReadonlyMap<string, NotePropertySummary>,
		hidden: ReadonlySet<string>,
	): GraphData {
		const active = new Set<string>();
		for (const note of data.notes) {
			if (
				note.hasNoteProperties &&
				!hidden.has(note.folder || "/") &&
				summaries.has(note.id) &&
				getFileType(note.id).id === "markdown"
			) {
				active.add(note.folder || "/");
			}
		}
		if (!active.size) {
			this.cardMeasurer.clear();
			return data;
		}
		const notes = [...data.notes];
		const indices: number[] = [];
		const items: { title: string; summary?: NotePropertySummary }[] = [];
		for (const [index, note] of notes.entries()) {
			if (
				active.has(note.folder || "/") &&
				getFileType(note.id).id === "markdown"
			) {
				indices.push(index);
				items.push({
					title: note.label,
					summary: summaries.get(note.id),
				});
			}
		}
		const sizes = this.cardMeasurer.measureAll(items, this.t);
		for (const [i, index] of indices.entries()) {
			const cardSize = sizes[i];
			if (cardSize) {
				notes[index] = { ...notes[index]!, cardSize };
			}
		}
		return { ...data, notes };
	}

	/** Update text directly only after the layout session has confirmed equal geometry. */
	refreshCards(summaries: ReadonlyMap<string, NotePropertySummary>): void {
		if (this.summaries === summaries && !this.cardLocaleChanged) {
			return;
		}
		this.summaries = summaries;
		for (const note of this.layout.notes) {
			if (note.showsNoteProperties) {
				this.renderNoteProperties(this.nodes.get(note.id)!, note);
			}
		}
		this.cardLocaleChanged = false;
	}

	/** Native drags report coordinates through drag events instead of pointermove. */
	setDragHover(pointer: Point | null): void {
		if (this.hoverHold) {
			this.hoverHold.pointer = pointer;
		}
	}

	/** Keep hover and keyboard focus stable while a file transfer owns hit testing. */
	pauseInteraction(pointer: Point): () => void {
		this.interactionPaused = true;
		const release = this.holdPointerHover(pointer);
		return () => {
			this.interactionPaused = false;
			release();
			this.updateNoteFocus(this.svg.ownerDocument.activeElement);
		};
	}

	/** Track the real pointer across popups and restore hit testing when the last one closes. */
	private holdPointerHover(pointer?: Point): () => void {
		const document = this.svg.ownerDocument;
		let hold = this.hoverHold;
		if (!hold) {
			const active: HoverHold = {
				users: 0,
				tracking: new AbortController(),
				card: this.hoveredId
					? this.nodes.get(this.hoveredId)?.element
					: undefined,
			};
			hold = this.hoverHold = active;
			active.card?.classList.add("is-hovered");
			this.stage.classList.add("is-hover-held");
			const signal = active.tracking.signal;
			const remember = (event: PointerEvent) => {
				if (event.pointerType === "touch") {
					return;
				}
				active.pointer = { x: event.clientX, y: event.clientY };
			};
			for (const event of ["pointermove", "pointerdown"] as const) {
				document.addEventListener(event, remember, {
					capture: true,
					signal,
				});
			}
			document.documentElement.addEventListener(
				"pointerleave",
				() => {
					active.pointer = null;
				},
				{ signal },
			);
			this.signal.addEventListener("abort", () => this.releaseHold(), {
				signal,
				once: true,
			});
		}
		if (pointer) {
			hold.pointer = pointer;
		}
		hold.users++;
		let released = false;
		return () => {
			if (released || this.hoverHold !== hold) {
				return;
			}
			released = true;
			if (--hold.users !== 0) {
				return;
			}
			this.releaseHold();
			const point = hold.pointer;
			if (!point || document !== this.svg.ownerDocument) {
				this.clearPointerHover();
				return;
			}
			const target = document.elementFromPoint(point.x, point.y);
			this.lastPointer = point;
			this.syncPointerTarget(target);
			this.schedulePointerCheck();
		};
	}

	private releaseHold(): void {
		const hold = this.hoverHold;
		if (hold) {
			this.hoverHold = undefined;
			hold.tracking.abort();
			hold.card?.classList.remove("is-hovered");
			this.stage.classList.remove("is-hover-held");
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

	private updateNoteFocus(
		target: EventTarget | null,
		entering = false,
	): void {
		if (!this.interactionPaused) {
			this.syncVisibleFocus(target);
			// A modifier can reveal the focus ring long after a mouse click.
			const id = this.focusedNoteAt(target);
			if (entering || id !== this.focusedId || !this.visibleFocusCard) {
				this.focusedId =
					entering && this.visibleFocusCard ? id : undefined;
				this.focusInView = true;
				if (this.focusedId) {
					this.schedulePointerCheck();
				}
			}
			this.updateActive();
		}
	}

	/** Keep focused controls legible without querying or updating every card. */
	private syncVisibleFocus(target: EventTarget | null): void {
		if (this.interactionPaused) {
			return;
		}
		const element = target as Element | null;
		const card = element?.matches?.(":focus-visible")
			? this.noteAt(element)
			: null;
		const pin =
			card && element ? element.closest(".gg-note-pin-box") : null;
		if (card !== this.visibleFocusCard) {
			const previous = this.visibleFocusCard;
			this.visibleFocusCard = card;
			if (previous) {
				this.placeNote(previous);
			}
			if (card) {
				this.placeNote(card);
			}
			previous?.classList.remove("has-visible-focus");
			card?.classList.add("has-visible-focus");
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
					this.updateNoteFocus(this.svg.ownerDocument.activeElement);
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
		const previewSettled = (event: Event) => {
			const path = this.noteAt(event.target)?.dataset.note;
			const view = path && this.nodes.get(path);
			if (!view || !view.imagePreview?.contains(event.target as Node)) {
				return;
			}
			if (event.type === "error") {
				view.imagePreview.remove();
				view.imagePreview = undefined;
				view.element.classList.toggle("has-grid-image-preview", false);
				this.positionNoteHeader(view, view.frame.height.baseVal.value);
			} else if (view.mode && isGridCard(view.mode)) {
				view.element.classList.add("has-grid-image-preview");
			}
		};
		for (const type of ["load", "error"] as const) {
			this.noteLayer.addEventListener(type, previewSettled, {
				signal,
				capture: true,
			});
		}
		this.noteLayer.addEventListener(
			"focusin",
			(event) => this.updateNoteFocus(event.target, true),
			{ signal },
		);
		this.noteLayer.addEventListener(
			"focusout",
			(event) => this.updateNoteFocus(event.relatedTarget),
			{ signal },
		);
		this.noteLayer.addEventListener(
			"click",
			(event) => {
				const id = this.noteAt(event.target)?.getAttribute("data-note");
				const target = event.target as Element;
				if (
					id &&
					!target.closest(".gg-note-pin-box") &&
					this.actions.isCurrentFile(id)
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
					if (
						!event.repeat &&
						!event.isComposing &&
						this.actions.isCurrentFile(id)
					) {
						const newLeaf = event.ctrlKey || event.metaKey;
						if (this.keyboard.isBrowsingMatches) {
							if (event.key === "Enter") {
								this.actions.openFocusedResult(id, newLeaf);
							}
						} else {
							this.actions.open(id, newLeaf);
						}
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
				if (pin.checked) {
					this.pins.add(id);
				} else {
					this.pins.delete(id);
				}
				this.updateActive(true);
				card.classList.toggle("is-pinned", pin.checked);
				this.notifySelectionChanged();
			},
			{ signal },
		);
	}

	private renderNote(note: GridNote, imagePreviews: boolean): void {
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
				width: String(note.width),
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
			const { pin, box: pinBox } = this.createPin(
				"note",
				element,
				note.id,
			);
			view = {
				element,
				link,
				frame,
				icon,
				labelBox,
				labelText,
				pin,
				pinBox,
				folderId: note.folder,
			};
			this.nodes.set(note.id, view);
			(this.highlightLayers?.backgroundNotes ?? this.noteLayer).append(
				element,
			);
		}
		view.folderId = note.folder;
		view.element.classList.toggle(
			"is-properties-disabled",
			!note.propertiesEnabled,
		);
		this.renderNoteProperties(view, note);
		const height = String(note.height);
		const square = isGridCard(note.mode);
		const geometryChanged =
			view.frame.getAttribute("width") !== String(note.width) ||
			view.mode !== note.mode ||
			view.frame.getAttribute("height") !== height;
		if (geometryChanged) {
			view.mode = note.mode;
			const titleOnly =
				!view.properties &&
				view.element.dataset.fileType === "markdown" &&
				(note.mode === "grid" || note.mode === "list");
			const squareInset = titleOnly ? 0 : GRID_LABEL_INSET;
			view.labelText.classList.toggle("gg-property-title", titleOnly);
			view.frame.setAttribute("height", height);
			setAttributeIfChanged(view.frame, "width", String(note.width));
			setAttributeIfChanged(
				view.icon,
				"x",
				String(square ? (note.width - GRID_ICON_SIZE) / 2 : 12),
			);
			setAttributeIfChanged(
				view.icon,
				"width",
				String(square ? GRID_ICON_SIZE : 16),
			);
			setAttributeIfChanged(
				view.icon,
				"height",
				String(square ? GRID_ICON_SIZE : 16),
			);
			setAttributeIfChanged(
				view.labelBox,
				"x",
				String(square ? squareInset : 36),
			);
			setAttributeIfChanged(
				view.labelBox,
				"width",
				String(square ? note.width - 2 * squareInset : note.width - 48),
			);
			setAttributeIfChanged(
				view.labelBox,
				"display",
				note.mode === "compact-grid" || view.properties
					? "none"
					: "inline",
			);
			setAttributeIfChanged(
				view.icon,
				"display",
				view.properties || (square && titleOnly) ? "none" : "inline",
			);
			view.element.classList.toggle("is-square-grid", square);
			setAttributeIfChanged(
				view.pinBox,
				"y",
				String(notePinTop(note.height)),
			);
			view.element.classList.toggle(
				"is-compact",
				note.mode === "compact-list",
			);
		}
		const previewEnabled =
			imagePreviews &&
			view.element.dataset.fileType === "image" &&
			(square || (note.mode === "list" && note.height > GRID.height));
		if (geometryChanged || view.previewEnabled !== previewEnabled) {
			view.previewEnabled = previewEnabled;
			this.updateImagePreview(view, note.id, note.height);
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
		if (view.labelText.textContent !== note.label) {
			view.labelText.textContent = note.label;
		}
	}

	/** Keep the link and pin stable when the card changes shape or content. */
	private renderNoteProperties(view: NoteView, note: GridNote): void {
		const previous = view.properties;
		if (!note.showsNoteProperties) {
			if (previous) {
				previous.box.remove();
				view.link.removeAttribute("aria-description");
				view.properties = undefined;
			}
			return;
		}
		const grid = isGridCard(note.mode);
		const summary = this.summaries.get(note.id);
		const box =
			previous?.box ??
			this.dom.vector("foreignObject", { x: "0", y: "0" });
		setAttributeIfChanged(box, "width", String(note.width));
		setAttributeIfChanged(box, "height", String(note.height));
		if (
			previous &&
			previous.summary === summary &&
			previous.title === note.label &&
			previous.grid === grid &&
			!this.cardLocaleChanged
		) {
			return;
		}
		const card = createPropertyCard(
			this.svg.ownerDocument,
			note.label,
			summary,
			grid,
			this.t,
		);
		setAttributeIfChanged(
			view.link,
			"aria-description",
			card.getAttribute("aria-label")!,
		);
		box.replaceChildren(card);
		if (!previous) {
			view.link.append(box);
		}
		view.properties = {
			box,
			grid,
			summary,
			title: note.label,
		};
	}

	/** Create the corner control with a larger hit area beside a folder heading. */
	private createPin(
		kind: PinKind,
		parent: SVGElement,
		id: string,
	): { pin: HTMLInputElement; box: SVGForeignObjectElement } {
		const className = `gg-${kind}-pin`;
		const { box, content } = this.textBox(
			parent,
			`${className}-slot`,
			PIN_OFFSET,
			PIN_OFFSET,
			kind === "folder" ? FOLDER.padding - PIN_OFFSET + 2 : PIN_SIZE,
			PIN_SIZE,
		);
		box.classList.add(`${className}-box`);
		const target = this.dom.html("label", `${className}-target`, content);
		const pin = this.dom.html("input", className, target);
		pin.type = "checkbox";
		pin.tabIndex = -1;
		if ((kind === "folder" ? this.folderPins : this.pins).has(id)) {
			pin.checked = true;
			parent.classList.add("is-pinned");
		}
		this.labelContextShortcut(pin);
		this.labelPin(pin, id, this.pinLabels[kind]);
		const icon = this.dom.strokeIcon(2, { class: `${className}-icon` });
		icon.append(
			this.dom.vector("path", {
				class: `${className}-head`,
				d: "M8 4h8v5l3 4v2H5v-2l3-4z",
			}),
			this.dom.vector("path", { d: "M12 15v6" }),
		);
		target.append(icon);
		return { pin, box };
	}

	private labelPin(pin: HTMLInputElement, id: string, caption: string): void {
		const label = `${caption} — ${id}`;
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
		if (view?.previewEnabled) {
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
		view.element.classList.toggle("has-grid-image-preview", false);
		if (view.previewEnabled) {
			this.renderImagePreview(view, path, height);
		}
		this.positionNoteHeader(view, height);
	}

	/** Reserve a compact header for the list preview. */
	private positionNoteHeader(view: NoteView, cardHeight: number): void {
		const hasListPreview =
			view.mode === "list" && Boolean(view.imagePreview);
		const headerHeight = hasListPreview ? IMAGE_HEADER : cardHeight;
		const expandedSquare =
			view.mode === "grid" &&
			view.element.dataset.fileType !== "markdown";
		const iconTop = expandedSquare
			? (cardHeight -
					GRID_ICON_SIZE -
					GRID_LABEL_GAP -
					GRID_LABEL_HEIGHT) /
				2
			: (headerHeight -
					(view.mode === "compact-grid" ? GRID_ICON_SIZE : 16)) /
				2;
		setAttributeIfChanged(view.icon, "y", String(iconTop));
		setAttributeIfChanged(
			view.labelBox,
			"y",
			String(
				expandedSquare ? iconTop + GRID_ICON_SIZE + GRID_LABEL_GAP : 0,
			),
		);
		setAttributeIfChanged(
			view.labelBox,
			"height",
			String(expandedSquare ? GRID_LABEL_HEIGHT : headerHeight),
		);
		view.element.classList.toggle("has-image-preview", hasListPreview);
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
		const square = view.mode !== undefined && isGridCard(view.mode);
		const { box, content } = this.textBox(
			view.link,
			square
				? "gg-image-preview-content gg-grid-image-preview-content"
				: "gg-image-preview-content",
			square ? 0 : IMAGE_INSET,
			square ? 0 : IMAGE_HEADER,
			view.frame.width.baseVal.value - (square ? 0 : 2 * IMAGE_INSET),
			square ? height : height - IMAGE_HEADER - IMAGE_INSET,
		);
		if (square) {
			view.link.insertBefore(box, view.frame);
		}
		const image = this.dom.html("img", "gg-image-preview", content);
		image.alt = "";
		image.loading = "lazy";
		image.decoding = "async";
		image.draggable = false;
		view.imagePreview = box;
		image.src = resource;
	}

	/** Only the active dropdown row owns the green preview, independently of navigation. */
	setSearchFocus(path?: string): void {
		if (this.searchFocus === path) {
			return;
		}
		const previous = this.searchFocus;
		this.searchFocus = path;
		if (previous) {
			this.searchFocusElement(previous)?.classList.remove(
				"is-search-focused",
			);
		}
		if (path) {
			this.searchFocusElement(path)?.classList.add("is-search-focused");
		}
		if (
			(previous && this.folders.has(previous)) ||
			(path && this.folders.has(path))
		) {
			this.updateFolderControlSurfaces();
		}
	}

	private searchFocusElement(path: string): SVGElement | undefined {
		return this.nodes.get(path)?.element ?? this.folders.get(path)?.frame;
	}

	setSearch(query: string, paths: ReadonlySet<string>): void {
		const needsUpdate = Boolean(query || this.query);
		const previous = this.query && query ? this.searchPaths : undefined;
		this.query = query;
		this.searchPaths = paths;
		if (needsUpdate) {
			this.updateSearch(this.searchMotion?.matches, previous);
		}
	}

	/** Read current search opacity before changing any card membership or styles. */
	private updateSearch(
		animate = false,
		previous?: ReadonlySet<string>,
	): void {
		const searching = Boolean(this.query);
		this.syncBackgroundDim();
		// Moving thousands of SVG subtrees between opacity layers stalls typing.
		this.staticSearch = searching && this.nodes.size > 1000;
		this.stage.classList.toggle("has-static-search", this.staticSearch);
		const opacities = new Map<SVGGElement, number>();
		const updates: {
			card: SVGGElement;
			folderFrame?: SVGRectElement;
			match: boolean;
			dim: boolean;
			fade?: SearchFade;
		}[] = [];
		const queue = (
			path: string,
			card: SVGGElement,
			folderFrame?: SVGRectElement,
		) => {
			const match = this.searchPaths.has(path);
			if (previous && previous.has(path) === match) {
				return;
			}
			const dim = searching && !match;
			const fade =
				animate && !this.staticSearch && !folderFrame
					? this.readSearchFade(card, dim, opacities)
					: undefined;
			updates.push({ card, folderFrame, match, dim, fade });
		};
		for (const [path, view] of this.nodes) {
			queue(path, view.element);
		}
		const noteUpdates = updates.length;
		for (const [path, view] of this.folders) {
			queue(path, view.element, view.frame);
		}
		for (const { card, folderFrame, match, dim, fade } of updates) {
			if (folderFrame) {
				folderFrame.classList.toggle("is-match", match);
				folderFrame.classList.toggle("is-dim", dim);
			} else if (fade) {
				this.startSearchFade(card, fade);
			} else {
				this.placeNote(card, dim);
			}
			card.classList.toggle("is-match", match);
			card.classList.toggle("is-dim", dim);
		}
		if (this.searchFocus && !previous) {
			this.searchFocusElement(this.searchFocus)?.classList.add(
				"is-search-focused",
			);
		}
		this.edgeLayer.classList.toggle("has-search-query", searching);
		if (!previous || updates.length !== noteUpdates) {
			this.updateFolderControlSurfaces();
		}
	}

	/** Use the rendered alpha when a new query reverses an unfinished fade. */
	private readSearchFade(
		card: SVGGElement,
		dim: boolean,
		opacities: Map<SVGGElement, number>,
	): SearchFade | undefined {
		const layers = this.highlightLayers!;
		if (dim === card.classList.contains("is-dim")) {
			return;
		}
		const parent = card.parentNode as SVGGElement;
		const target = this.noteTarget(card, dim, layers);
		const to = this.noteLayerOpacity(target, layers);
		const previous = this.searchFades.get(card);
		if (previous?.to === to || parent === target) {
			return;
		}
		let from = opacities.get(parent);
		if (from === undefined) {
			from = Number(getComputedStyle(parent).opacity);
			opacities.set(parent, from);
		}
		if (previous) {
			from *= Number(getComputedStyle(card).opacity);
		}
		return from === to ? undefined : { from, to };
	}

	/** Fade on a neutral layer so the hover group's opacity cannot multiply the result. */
	private startSearchFade(card: SVGGElement, { from, to }: SearchFade): void {
		const layer = this.highlightLayers!.searchTransitionNotes;
		this.cancelSearchFade(card);
		if (card.parentNode !== layer) {
			moveSvgElement(layer, card);
		}
		const animation = card.animate([{ opacity: from }, { opacity: to }], {
			duration: 180,
			easing: "ease",
			fill: "both",
		});
		this.searchFades.set(card, { animation, to });
		void animation.finished.then(
			() => {
				if (this.searchFades.get(card)?.animation === animation) {
					this.finishSearchFade(card);
				}
			},
			() => {},
		);
	}

	private cancelSearchFade(card: SVGGElement): void {
		this.searchFades.get(card)?.animation.cancel();
		this.searchFades.delete(card);
	}

	private finishSearchFade(card: SVGGElement): void {
		this.cancelSearchFade(card);
		if (!this.signal.aborted) {
			this.placeNote(card);
		}
	}

	private finishSearchFades(): void {
		for (const card of this.searchFades.keys()) {
			this.finishSearchFade(card);
		}
	}

	/** A disjoint active group must not hide every rendered search match. */
	private syncBackgroundDim(): void {
		let dim = this.activeIds.size > 0;
		if (dim && this.query) {
			dim = false;
			for (const id of this.related) {
				if (this.nodes.has(id) && this.searchPaths.has(id)) {
					dim = true;
					break;
				}
			}
		}
		if (dim !== this.dimBackground) {
			this.dimBackground = dim;
			this.stage.classList.toggle("is-background-dimmed", dim);
		}
	}

	/** Change only cards and edges entering or leaving the active neighborhood. */
	private updateActive(reconcile = false, fade = false): void {
		const visibleFocusedId =
			this.focusInView &&
			this.focusedId === this.visibleFocusCard?.dataset.note
				? this.focusedId
				: undefined;
		const transient = this.hoveredId ?? visibleFocusedId;
		if (!reconcile && transient === this.transientId) {
			return;
		}
		const active = new Set(
			[...this.pins].filter((path) => this.nodes.has(path)),
		);
		for (const path of this.revealHighlight?.files ?? []) {
			if (this.nodes.has(path)) {
				active.add(path);
			}
		}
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
		const previousActive = this.activeIds;
		const previousRelated = this.related;
		const previousEdges = this.activeEdges;
		this.transientId = transient;
		this.activeIds = active;
		this.related = related;
		this.syncBackgroundDim();
		this.activeEdges = edges;
		const layers = this.highlightLayers;
		if (fade && layers && this.searchMotion?.matches) {
			for (const id of previousRelated) {
				const card = this.nodes.get(id)?.element;
				if (
					!card ||
					related.has(id) ||
					card.parentNode !== layers.highlightedNotes
				) {
					continue;
				}
				const target = this.noteTarget(
					card,
					card.classList.contains("is-dim"),
					layers,
				);
				const to = this.noteLayerOpacity(target, layers);
				if (to !== 1) {
					this.startSearchFade(card, { from: 1, to });
				}
			}
		}
		// Apply visual classes after moving so styles refresh in the destination group.
		this.updateHighlightLayers();
		const card = (id: string) => this.nodes.get(id)?.element;
		reconcileClass(previousActive, active, "is-active", card);
		reconcileClass(previousRelated, related, "is-related", card);
		reconcileClass(previousEdges, edges, "is-active", (edge) => edge);
		this.stage.classList.toggle("has-active-card", active.size > 0);
	}

	/** Apply search and focus precedence before placing a card in its paint layer. */
	private placeNote(
		card: SVGGElement,
		dim = card.classList.contains("is-dim"),
	): void {
		const layers = this.highlightLayers;
		const path = card.dataset.note;
		// Removing a focused card can synchronously blur it before DOM removal completes.
		if (
			!layers ||
			!path ||
			this.nodes.get(path)?.element !== card ||
			!this.noteLayer.contains(card)
		) {
			return;
		}
		const target = this.noteTarget(card, dim, layers);
		const fade = this.searchFades.get(card);
		if (fade) {
			if (fade.to === this.noteLayerOpacity(target, layers)) {
				return;
			}
			this.cancelSearchFade(card);
		}
		if (card.parentNode !== target) {
			moveSvgElement(target, card);
		}
	}

	private noteTarget(
		card: SVGGElement,
		dim: boolean,
		layers: HighlightLayers,
	): SVGGElement {
		if (card === this.visibleFocusCard) {
			return layers.highlightedNotes;
		}
		if (dim && !this.staticSearch) {
			return layers.searchDimmedNotes;
		}
		if (
			this.related.has(card.dataset.note!) ||
			(this.activeIds.size === 0 &&
				card.parentNode === layers.highlightedNotes)
		) {
			return layers.highlightedNotes;
		}
		return layers.backgroundNotes;
	}

	private noteLayerOpacity(
		layer: SVGGElement,
		layers: HighlightLayers,
	): number {
		return layer === layers.searchDimmedNotes ||
			(layer === layers.backgroundNotes && this.dimBackground)
			? DIMMED_NOTE_OPACITY
			: 1;
	}

	/** Keep outgoing highlights bright during the fade back and reclaim them on reentry. */
	private updateHighlightLayers(): void {
		const layers = this.highlightLayers;
		for (const card of this.searchFades.keys()) {
			this.placeNote(card);
		}
		if (!layers || this.activeIds.size === 0) {
			return;
		}
		for (const card of Array.from(layers.highlightedNotes.children)) {
			this.placeNote(card as SVGGElement);
		}
		for (const id of this.related) {
			this.placeNote(this.nodes.get(id)!.element);
		}
		for (const edge of Array.from(layers.highlightedEdges.children)) {
			if (!this.activeEdges.has(edge as SVGPathElement)) {
				moveSvgElement(layers.backgroundEdges, edge as SVGPathElement);
			}
		}
		for (const edge of this.activeEdges) {
			if (edge.parentNode !== layers.highlightedEdges) {
				moveSvgElement(layers.highlightedEdges, edge);
			}
		}
	}
	/** Include the requested objects and pins with the same corner-control padding. */
	getSelectionBounds(
		selection?: GraphSelection,
		includePins = selection === undefined,
	): (Point & Size & { includesFolder: boolean }) | undefined {
		if (!selection && (!includePins || !this.hasPins)) {
			return undefined;
		}
		let left = Infinity;
		let top = Infinity;
		let right = -Infinity;
		let bottom = -Infinity;
		let includesFolder = false;
		const include = (
			x: number,
			y: number,
			width: number,
			height: number,
			pinTop = PIN_OFFSET,
		) => {
			left = Math.min(left, x + PIN_OFFSET);
			top = Math.min(top, y + pinTop);
			right = Math.max(right, x + width);
			bottom = Math.max(bottom, y + height);
		};
		for (const note of this.layout.notes) {
			if (
				selection?.files.has(note.id) ||
				(includePins && this.pins.has(note.id))
			) {
				include(
					note.x,
					note.y,
					note.width,
					note.height,
					notePinTop(note.height),
				);
			}
		}
		for (const folder of this.layout.folders) {
			if (
				selection?.folders.has(folder.id) ||
				(includePins && this.folderPins.has(folder.id))
			) {
				include(folder.x, folder.y, folder.width, folder.height);
				includesFolder = true;
			}
		}
		if (left === Infinity) {
			return undefined;
		}
		return {
			x: left,
			y: top,
			width: right - left,
			height: bottom - top,
			includesFolder,
		};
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
