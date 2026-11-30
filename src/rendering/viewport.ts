import {
	DEFAULT_MAX_ZOOM,
	fitCamera,
	formatZoom,
	zoomCamera,
	type CameraState,
	type Point,
	type Size,
} from "../camera";
import type { GridFolder } from "../layout";
import { isGridEnabled, type GridPreferences } from "../settings/model";
import type { GraphControls } from "./controls";
import { arrowDirection } from "./keyboard-navigation";
import type { GraphEntityTarget, GraphScene } from "./svg-scene";

/** Own the camera and its input handlers across changes to the graph scene. */
export class GraphViewport {
	private scale = 1;
	private maximumScale = DEFAULT_MAX_ZOOM;
	private offset = { x: 48, y: 40 };
	private drag: { id: number; x: number; y: number } | undefined;
	private fitPending = true;
	private folderAnchor?: {
		before: GridFolder;
		field: "collapsed" | "grid";
		value: boolean;
	};
	private searchOrigin?: CameraState & { maximumScale: number };
	constructor(
		private readonly scene: GraphScene,
		private readonly controls: GraphControls,
		private readonly actions: {
			fitGraph(): void;
			cancelPendingCameraFit(): void;
		},
		private readonly signal: AbortSignal,
	) {
		this.bindViewport();
		this.transform();
	}
	resize(requestFit = false): void {
		this.fitPending ||= requestFit;
		if (this.fitPending) {
			this.fit();
		}
	}

	/** Remember the clicked header until its new density reaches this view. */
	anchorFolder(
		path: string | undefined,
		value: boolean,
		field: "collapsed" | "grid" = "collapsed",
	): () => void {
		const before =
			path &&
			this.scene.layout.folders.find((folder) => folder.id === path);
		const anchor =
			before && before[field] !== value
				? { before, field, value }
				: undefined;
		this.folderAnchor = anchor;
		return () => {
			if (this.folderAnchor === anchor) {
				this.folderAnchor = undefined;
			}
		};
	}

	/** Drop a pending click if another settings transaction reverses its confirmed change. */
	foldersChanged(
		previous: readonly string[],
		current: readonly string[],
	): void {
		const anchor = this.folderAnchor;
		if (
			anchor?.field === "collapsed" &&
			previous.includes(anchor.before.id) === anchor.value &&
			current.includes(anchor.before.id) !== anchor.value
		) {
			this.folderAnchor = undefined;
		}
	}

	/** Cancel a local grid anchor if a newer settings update supersedes it. */
	gridChanged(previous: GridPreferences, current: GridPreferences): void {
		const anchor = this.folderAnchor;
		if (
			anchor?.field === "grid" &&
			isGridEnabled(previous, anchor.before.id) === anchor.value &&
			isGridEnabled(current, anchor.before.id) !== anchor.value
		) {
			this.folderAnchor = undefined;
		}
	}

	/** A failed calculation must not carry its camera correction into a later retry. */
	layoutFailed(
		collapsedFolders: readonly string[],
		grid: GridPreferences,
	): void {
		const anchor = this.folderAnchor;
		if (
			anchor &&
			(anchor.field === "grid"
				? isGridEnabled(grid, anchor.before.id)
				: collapsedFolders.includes(anchor.before.id)) === anchor.value
		) {
			this.folderAnchor = undefined;
		}
	}

	/** Compensate for repacking in the same frame that displays the new scene. */
	layoutApplied(requestFit: boolean): void {
		if (requestFit) {
			this.folderAnchor = undefined;
			this.resize(true);
			return;
		}
		const anchor = this.folderAnchor;
		if (anchor) {
			const after = this.scene.layout.folders.find(
				(folder) => folder.id === anchor.before.id,
			);
			if (!after?.hasDirectFiles) {
				this.folderAnchor = undefined;
			} else if (after[anchor.field] === anchor.value) {
				this.offset.x += (anchor.before.x - after.x) * this.scale;
				this.offset.y += (anchor.before.y - after.y) * this.scale;
				this.transform();
				return;
			}
		}
		this.resize();
	}

	private transform(): void {
		this.folderAnchor = undefined;
		this.scene.stage.setAttribute(
			"transform",
			`translate(${this.offset.x}, ${this.offset.y}) scale(${this.scale})`,
		);
		this.controls.zoomLabel.textContent = formatZoom(this.scale);
		this.scene.svg.style.setProperty(
			"--gg-grid-step",
			`${24 * this.scale}px`,
		);
		this.scene.svg.style.setProperty("--gg-grid-x", `${this.offset.x}px`);
		this.scene.svg.style.setProperty("--gg-grid-y", `${this.offset.y}px`);
	}
	fit(): void {
		if (
			this.scene.layout.notes.length === 0 &&
			this.scene.layout.folders.length === 0
		) {
			return;
		}
		this.applyFit(
			this.fitBelowToolbar(this.scene.svg.getBoundingClientRect()),
		);
	}

	/** Fit pins or one creation into the space left by the graph controls. */
	fitSelection(target?: GraphEntityTarget): boolean {
		const bounds = this.scene.getSelectionBounds(target);
		const viewport = this.scene.svg.getBoundingClientRect();
		if (!bounds || viewport.width <= 0 || viewport.height <= 0) {
			return false;
		}
		const toolbar = this.controls.searchPanel.parentElement!;
		const view = toolbar.ownerDocument.defaultView;
		let top = viewport.top;
		for (const selector of [
			".gg-search-panel",
			".gg-quick-actions-panel",
			".gg-settings-toggle",
		]) {
			const element = toolbar.querySelector(selector);
			const overlay = element?.getBoundingClientRect();
			if (
				element &&
				overlay &&
				overlay.height > 0 &&
				view?.getComputedStyle(element).visibility !== "hidden"
			) {
				top = Math.max(top, overlay.bottom);
			}
		}
		const zoom = toolbar
			.querySelector(".gg-zoom-controls")
			?.getBoundingClientRect();
		const settings = toolbar
			.querySelector(".gg-settings-panel:not([hidden])")
			?.getBoundingClientRect();
		const notes = this.releaseNotesBounds();
		let right = viewport.right;
		for (const overlay of [zoom, settings, notes]) {
			if (overlay && overlay.bottom > top && overlay.height > 0) {
				right = Math.min(right, overlay.left);
			}
		}
		const cameraIn = (areaTop: number, areaRight: number) => {
			const camera = fitCamera(
				bounds,
				{
					width: areaRight - viewport.left,
					height: viewport.bottom - areaTop,
				},
				bounds,
				bounds.includesFolder,
			);
			if (camera) {
				camera.offset.y += areaTop - viewport.top;
			}
			return camera;
		};
		const areas = [{ top, right }];
		if (notes || (settings && settings.height > 0)) {
			const below = Math.max(
				top,
				settings?.bottom ?? top,
				notes?.bottom ?? top,
			);
			areas.push({
				top: Math.max(below, zoom?.bottom ?? top),
				right: viewport.right,
			});
			if (notes && zoom && zoom.bottom > below) {
				areas.push({ top: below, right: zoom.left });
			}
		}
		let camera: CameraState | undefined;
		for (const area of areas) {
			const candidate = cameraIn(area.top, area.right);
			if (candidate && (!camera || candidate.scale > camera.scale)) {
				camera = candidate;
			}
		}
		const fit =
			camera ??
			this.fitBelowToolbar(viewport, bounds, bounds.includesFolder);
		this.applyFit(fit);
		return fit !== undefined;
	}

	private applyFit(camera: CameraState | undefined): void {
		if (!camera) {
			return;
		}
		this.scale = camera.scale;
		this.maximumScale = Math.max(DEFAULT_MAX_ZOOM, camera.scale);
		this.offset = camera.offset;
		this.fitPending = false;
		this.transform();
	}

	private toolbarInset(viewport: DOMRect): number {
		return Math.max(
			0,
			this.controls.searchPanel.getBoundingClientRect().bottom -
				viewport.top,
		);
	}

	private releaseNotesBounds(): DOMRect | undefined {
		const box = this.controls.viewport
			.querySelector(".gg-release-notes:not([hidden])")
			?.getBoundingClientRect();
		return box && box.height > 0 ? box : undefined;
	}

	/** Pan only as far as necessary to expose the keyboard target around the controls. */
	revealFocus(target: Element): void {
		const viewport = this.scene.svg.getBoundingClientRect();
		if (viewport.width <= 0 || viewport.height <= 0) {
			return;
		}
		const figure =
			target.closest(".gg-folder-header") ??
			target.closest(".gg-note-pin-box, .gg-folder-pin-box") ??
			target.querySelector(".gg-note-card") ??
			target;
		const box = figure.getBoundingClientRect();
		const buttons = this.controls.searchPanel.parentElement!;
		let top = viewport.top + this.toolbarInset(viewport);
		for (const selector of [
			".gg-quick-actions-panel",
			".gg-settings-toggle",
		]) {
			const overlay = buttons
				.querySelector(selector)
				?.getBoundingClientRect();
			if (overlay) {
				top = Math.max(top, overlay.bottom);
			}
		}
		const padding = Math.min(6, viewport.width / 4, viewport.height / 4);
		const left = viewport.left + padding;
		const bottom = viewport.bottom - padding;
		top = top + padding < bottom ? top + padding : viewport.top + padding;
		const zoomBox = buttons
			.querySelector(".gg-zoom-controls")!
			.getBoundingClientRect();
		let right = viewport.right - padding;
		if (zoomBox.bottom > top && zoomBox.left - padding > left) {
			right = zoomBox.left - padding;
		}
		const settingsBox = buttons
			.querySelector(".gg-settings-panel:not([hidden])")
			?.getBoundingClientRect();
		if (settingsBox && settingsBox.height > 0 && settingsBox.bottom > top) {
			const beforeSettings = settingsBox.left - padding;
			if (beforeSettings - left < Math.min(box.width, right - left)) {
				this.controls.dismissSettingsForGraphFocus();
				this.revealFocus(target);
				return;
			}
			right = Math.min(right, beforeSettings);
		}
		let dx = keepVisible(box.left, box.right, left, right);
		let dy = keepVisible(box.top, box.bottom, top, bottom);
		const notes = this.releaseNotesBounds();
		if (
			notes &&
			box.right + dx > notes.left - padding &&
			box.left + dx < notes.right + padding &&
			box.bottom + dy > notes.top - padding &&
			box.top + dy < notes.bottom + padding
		) {
			const beside = notes.left - padding;
			const below = notes.bottom + padding;
			if (
				beside - left >= box.width ||
				(below >= bottom && beside > left)
			) {
				dx = keepVisible(box.left, box.right, left, beside);
			} else if (below < bottom) {
				dy = keepVisible(box.top, box.bottom, below, bottom);
			}
		}
		if (Math.abs(dx) >= 0.5 || Math.abs(dy) >= 0.5) {
			this.offset.x += dx;
			this.offset.y += dy;
			this.transform();
		}
	}

	/** Recheck the keyboard focus after the worker and camera apply a new layout. */
	revealActiveFocus(): void {
		const active = this.scene.svg.ownerDocument.activeElement;
		if (
			active?.matches(":focus-visible") &&
			this.scene.keyboard.itemAt(active)
		) {
			this.revealFocus(active);
		}
	}

	/** Center a search match and remember the camera before the first jump. */
	centerOnSearchMatch(point: Point): boolean {
		const viewport = this.scene.svg.getBoundingClientRect();
		const top = this.toolbarInset(viewport);
		if (viewport.width <= 0 || viewport.height <= top) {
			return false;
		}
		this.searchOrigin ??= {
			scale: this.scale,
			maximumScale: this.maximumScale,
			offset: { ...this.offset },
		};
		this.offset = {
			x: viewport.width / 2 - point.x * this.scale,
			y: (viewport.height + top) / 2 - point.y * this.scale,
		};
		this.fitPending = false;
		this.transform();
		return true;
	}

	/** End search navigation and restore the starting view when canceled. */
	finishSearchNavigation(restoreCamera: boolean): void {
		const origin = this.searchOrigin;
		this.searchOrigin = undefined;
		if (restoreCamera && origin) {
			this.scale = origin.scale;
			this.maximumScale = origin.maximumScale;
			this.offset = origin.offset;
			this.fitPending = false;
			this.transform();
		}
	}

	/** Use the full canvas when the wrapped toolbar leaves no space below it. */
	private fitBelowToolbar(
		viewport: DOMRect,
		bounds?: Point & Size,
		fillViewport = false,
	) {
		const inset = this.toolbarInset(viewport);
		const top = inset < viewport.height ? inset : 0;
		const visible = {
			width: viewport.width,
			height: viewport.height - top,
		};
		const camera = fitCamera(
			bounds ?? this.scene.getSceneSize(viewport),
			visible,
			bounds,
			fillViewport,
		);
		if (camera) {
			camera.offset.y += top;
		}
		return camera;
	}

	zoom(factor: number, point?: { x: number; y: number }): void {
		this.actions.cancelPendingCameraFit();
		const box = this.scene.svg.getBoundingClientRect();
		const center = point ?? { x: box.width / 2, y: box.height / 2 };
		const minimum = Math.min(
			0.12,
			this.scale,
			this.fitBelowToolbar(box)?.scale ?? 0.12,
		);
		const camera = zoomCamera(
			{ scale: this.scale, offset: this.offset },
			factor,
			center,
			minimum,
			this.maximumScale,
		);
		this.scale = camera.scale;
		this.offset = camera.offset;
		this.transform();
	}

	private bindViewport(): void {
		const signal = this.signal;
		this.scene.svg.addEventListener(
			"wheel",
			(event) => {
				event.preventDefault();
				const box = this.scene.svg.getBoundingClientRect();
				this.zoom(Math.exp(-event.deltaY * 0.002), {
					x: event.clientX - box.left,
					y: event.clientY - box.top,
				});
			},
			{ passive: false, signal },
		);
		this.scene.svg.addEventListener(
			"pointerdown",
			(event) => {
				const target = event.target as Element;
				if (
					event.button !== 0 ||
					target.closest(
						".gg-note, .gg-folder-toggle, .gg-folder-grid-toggle, .gg-folder-pin-box",
					)
				) {
					return;
				}
				this.drag = {
					id: event.pointerId,
					x: event.clientX,
					y: event.clientY,
				};
				this.scene.svg.setPointerCapture(event.pointerId);
				this.scene.svg.classList.add("is-dragging");
			},
			{ signal },
		);
		this.scene.svg.addEventListener(
			"pointermove",
			(event) => {
				if (!this.drag || this.drag.id !== event.pointerId) {
					return;
				}
				this.actions.cancelPendingCameraFit();
				this.offset.x += event.clientX - this.drag.x;
				this.offset.y += event.clientY - this.drag.y;
				this.drag.x = event.clientX;
				this.drag.y = event.clientY;
				this.transform();
			},
			{ signal },
		);
		const endDrag = () => {
			this.drag = undefined;
			this.scene.svg.classList.remove("is-dragging");
		};
		this.scene.svg.addEventListener("pointerup", endDrag, { signal });
		this.scene.svg.addEventListener("pointercancel", endDrag, { signal });
		this.scene.svg.addEventListener("lostpointercapture", endDrag, {
			signal,
		});
		this.scene.svg.addEventListener(
			"keydown",
			(event) => {
				if (
					event.defaultPrevented ||
					event.isComposing ||
					event.altKey ||
					event.ctrlKey ||
					event.metaKey ||
					(event.target !== this.scene.svg &&
						!this.scene.keyboard.itemAt(event.target as Element))
				) {
					return;
				}
				const direction = arrowDirection(event.key);
				if (direction) {
					const [axis, sign] = direction;
					event.preventDefault();
					this.actions.cancelPendingCameraFit();
					this.offset[axis] -= 60 * sign;
					this.transform();
					return;
				}
				if (event.key === "0") {
					this.actions.fitGraph();
				} else if (event.key === "+" || event.key === "=") {
					this.zoom(1.2);
				} else if (event.key === "-") {
					this.zoom(1 / 1.2);
				} else {
					return;
				}
				this.revealActiveFocus();
			},
			{ signal },
		);
	}
}

/** Keep the leading edge of an oversized target and its focus ring in view. */
function keepVisible(
	start: number,
	end: number,
	min: number,
	max: number,
): number {
	if (end - start > max - min) {
		return min - start;
	}
	if (start < min) {
		return min - start;
	}
	return Math.min(0, max - end);
}
