import {
	DEFAULT_MAX_ZOOM,
	fitCamera,
	formatZoom,
	zoomCamera,
	type CameraState,
	type Point,
	type Size,
} from "../camera";
import type { GraphEntityTarget } from "../layout/model";
import type { GraphControls } from "./controls";
import { arrowDirection } from "./keyboard-navigation";
import type {
	GraphScene,
	GraphSelection,
	LayoutAnchorTarget,
} from "./svg-scene";

type ScreenBounds = Pick<DOMRectReadOnly, "left" | "top" | "right" | "bottom">;

export interface LayoutCameraAnchor {
	target: LayoutAnchorTarget;
	point: Point;
}

/** Own the camera and its input handlers across changes to the graph scene. */
export class GraphViewport {
	private scale = 1;
	private maximumScale = DEFAULT_MAX_ZOOM;
	private offset = { x: 48, y: 40 };
	private drag: { id: number; x: number; y: number } | undefined;
	private fitPending = true;
	private keyboardFocus?: { element: Element; target: GraphEntityTarget };
	panelLayoutTarget?: GraphEntityTarget;
	private searchOrigin?: CameraState & { maximumScale: number };
	constructor(
		private readonly scene: GraphScene,
		private readonly controls: GraphControls,
		private readonly actions: {
			cancelPendingCameraFit(): void;
		},
		private readonly signal: AbortSignal,
	) {
		this.bindViewport();
		this.bindPanelFocus();
		this.transform();
	}
	resize(requestFit = false): void {
		this.fitPending ||= requestFit;
		if (this.fitPending && !this.scene.needsMeasure) {
			this.fit();
		}
	}

	/** Capture a control, folder heading or card relative to its own viewport. */
	captureLayoutAnchor(
		target: LayoutAnchorTarget,
	): LayoutCameraAnchor | undefined {
		const elements = this.scene.layoutAnchorElements(target);
		const viewport = this.scene.svg.getBoundingClientRect();
		if (!elements || viewport.width <= 0 || viewport.height <= 0) {
			return;
		}
		const point = layoutAnchorPoint(
			target,
			elements.anchor.getBoundingClientRect(),
		);
		return {
			target,
			point: { x: point.x - viewport.left, y: point.y - viewport.top },
		};
	}

	/** Restore the anchor at the same zoom and move it only as far as visibility requires. */
	applyLayoutAnchor({ target, point }: LayoutCameraAnchor): boolean {
		const elements = this.scene.layoutAnchorElements(target);
		const viewport = this.scene.svg.getBoundingClientRect();
		if (!elements || viewport.width <= 0 || viewport.height <= 0) {
			return false;
		}
		const anchorBox = elements.anchor.getBoundingClientRect();
		const bounds =
			elements.bounds === elements.anchor
				? anchorBox
				: elements.bounds.getBoundingClientRect();
		const current = layoutAnchorPoint(target, anchorBox);
		const shift = {
			x: viewport.left + point.x - current.x,
			y: viewport.top + point.y - current.y,
		};
		const areas = this.unobscuredAreas(viewport);
		const correction =
			nearestPlacement(bounds, shift, areas) ??
			nearestPlacement(anchorBox, shift, areas) ??
			nearestPlacement(anchorBox, shift, areas, true);
		const x = shift.x + (correction?.x ?? 0);
		const y = shift.y + (correction?.y ?? 0);
		if (Math.abs(x) >= 0.5 || Math.abs(y) >= 0.5) {
			this.offset.x += x;
			this.offset.y += y;
			this.transform();
		}
		this.fitPending = false;
		return true;
	}

	/** Find the parts of the viewport available around its visible controls. */
	private unobscuredAreas(viewport: DOMRect): ScreenBounds[] {
		const padding = Math.min(6, viewport.width / 4, viewport.height / 4);
		let areas: ScreenBounds[] = [insetBounds(viewport, padding)];
		const overlays = this.controls.overlay.querySelectorAll(
			".gg-search-panel, .gg-quick-actions-panel, .gg-settings-toggle, .gg-zoom-controls, .gg-panel:not([hidden]), .gg-task-dock:not([hidden])",
		);
		for (const overlay of overlays) {
			const box = overlay.getBoundingClientRect();
			if (
				box.width > 0 &&
				box.height > 0 &&
				overlay.ownerDocument.defaultView?.getComputedStyle(overlay)
					.visibility !== "hidden"
			) {
				const obstacle = insetBounds(box, -padding);
				areas = areas.flatMap((area) => subtractBounds(area, obstacle));
			}
		}
		return areas;
	}

	private transform(): void {
		this.scene.schedulePointerCheck();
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
		this.applyCamera(
			this.fitBelowToolbar(this.scene.svg.getBoundingClientRect()),
		);
	}

	/** Fit pins, edited objects, or both into the space left by the graph controls. */
	fitSelection(selection?: GraphSelection, includePins?: boolean): boolean {
		const bounds = this.scene.getSelectionBounds(selection, includePins);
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
		const panel = this.controls.panels.visiblePanel;
		const panelBox = panel?.element.getBoundingClientRect();
		let right = viewport.right;
		for (const overlay of [zoom, panelBox]) {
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
		if (panelBox && panelBox.height > 0) {
			const below = Math.max(top, panelBox.bottom);
			areas.push({
				top: Math.max(below, zoom?.bottom ?? top),
				right: viewport.right,
			});
			if (panel?.isRelease && zoom && zoom.bottom > below) {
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
		this.applyCamera(fit);
		return fit !== undefined;
	}

	/** Preserve zoom even if a vault edit triggers a pin refit before the write resolves. */
	captureSelectionPan() {
		const { scale, maximumScale } = this;
		const origin = { scale, offset: { ...this.offset } };
		return (
			targets: readonly GraphEntityTarget[],
			destination?: string,
		): GraphSelection | undefined => {
			// A root deletion has no frame to reveal. A pin refit may have happened already.
			if (targets[0]?.path === "/") {
				this.applyCamera(origin, maximumScale);
				return;
			}
			let selection = this.scene.visibleSelection(targets, true);
			let bounds = selection && this.scene.getSelectionBounds(selection);
			const viewport = this.scene.svg.getBoundingClientRect();
			if (!bounds || viewport.width <= 0 || viewport.height <= 0) {
				return;
			}
			const areas = this.unobscuredAreas(viewport);
			const fits = (size: Size) =>
				areas.some(
					(area) =>
						area.right - area.left >= size.width * scale &&
						area.bottom - area.top >= size.height * scale,
				);
			if (destination && targets.length > 1 && !fits(bounds)) {
				// The top-left corner of a sparse group can be entirely empty.
				const fallback: GraphEntityTarget | undefined =
					destination === "/"
						? targets.find((target) =>
								this.scene.layoutAnchorElements(target),
							)
						: { kind: "folder", path: destination };
				const focus =
					fallback && this.scene.visibleSelection([fallback], true);
				const focusBounds =
					focus && this.scene.getSelectionBounds(focus);
				if (focusBounds) {
					selection = focus;
					bounds = focusBounds;
				}
			}
			const width = bounds.width * scale;
			const height = bounds.height * scale;
			// Prefer a complete view, then the largest clear area around the toolbar.
			const visible = (box: ScreenBounds) =>
				Math.min(width, box.right - box.left) *
				Math.min(height, box.bottom - box.top);
			areas.sort(
				(a, b) =>
					visible(b) - visible(a) ||
					(b.right - b.left) * (b.bottom - b.top) -
						(a.right - a.left) * (a.bottom - a.top),
			);
			const area = areas[0] ?? viewport;
			// Keep the heading visible when the folder is larger than the available space.
			const offset = {
				x:
					area.left -
					viewport.left +
					Math.max(0, (area.right - area.left - width) / 2) -
					bounds.x * scale,
				y:
					area.top -
					viewport.top +
					Math.max(0, (area.bottom - area.top - height) / 2) -
					bounds.y * scale,
			};
			this.applyCamera({ scale, offset }, maximumScale);
			return selection;
		};
	}

	private applyCamera(
		camera: CameraState | undefined,
		maximumScale?: number,
	): void {
		if (!camera) {
			return;
		}
		this.scale = camera.scale;
		this.maximumScale =
			maximumScale ?? Math.max(DEFAULT_MAX_ZOOM, camera.scale);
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

	/** Pan only as far as necessary to expose the keyboard target around the controls. */
	revealFocus(target: Element, layoutRefresh = false): void {
		const viewport = this.scene.svg.getBoundingClientRect();
		if (viewport.width <= 0 || viewport.height <= 0) {
			return;
		}
		const header = target.closest(".gg-folder-header");
		const figure =
			header ??
			target.closest(".gg-note-pin-box, .gg-folder-pin-box") ??
			target.querySelector(".gg-note-card") ??
			target;
		let box = figure.getBoundingClientRect();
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
		const panel = this.controls.panels.visiblePanel;
		const panelBox = panel?.element.getBoundingClientRect();
		const notes = panel?.isRelease ? panelBox : undefined;
		// A wide header can leave the focused controls clipped at its far end.
		if (header) {
			const fitsBelow =
				notes && box.height <= bottom - notes.bottom - padding;
			const limit =
				panelBox && panelBox.bottom > top && !fitsBelow
					? Math.min(right, panelBox.left - padding)
					: right;
			if (box.width > limit - left || box.height > bottom - top) {
				box = target.getBoundingClientRect();
			}
		}
		const settingsBox = panel?.isRelease ? undefined : panelBox;
		if (settingsBox && settingsBox.height > 0 && settingsBox.bottom > top) {
			const beforeSettings = settingsBox.left - padding;
			if (beforeSettings - left < Math.min(box.width, right - left)) {
				this.controls.panels.dismissForFocus();
				this.revealFocus(target, layoutRefresh);
				return;
			}
			right = Math.min(right, beforeSettings);
		}
		let dx = keepVisible(box.left, box.right, left, right);
		let dy = keepVisible(box.top, box.bottom, top, bottom);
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
			if (!layoutRefresh) {
				this.actions.cancelPendingCameraFit();
			}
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
			this.revealFocus(active, true);
		}
	}

	/** Keep the previous camera if a rendered search result cannot take focus. */
	focusSearchMatch(item: GraphEntityTarget, fit: boolean): boolean {
		if (!fit) {
			return this.scene.keyboard.focusSearchTarget(item);
		}
		this.actions.cancelPendingCameraFit();
		const before = this.captureCamera();
		this.searchOrigin ??= before;
		const target =
			item.kind === "file" ? this.scene.fileFitTarget(item.path) : item;
		if (!target) {
			return false;
		}
		const selection = this.scene.visibleSelection([target], false);
		if (!selection || !this.fitSelection(selection, false)) {
			return false;
		}
		if (this.scene.keyboard.focusSearchTarget(item)) {
			return true;
		}
		this.applyCamera(before, before.maximumScale);
		return false;
	}

	/** Capture the camera before opening a folded search result's path. */
	rememberSearchOrigin(): void {
		this.searchOrigin ??= this.captureCamera();
	}

	private captureCamera(): CameraState & { maximumScale: number } {
		return {
			scale: this.scale,
			maximumScale: this.maximumScale,
			offset: { ...this.offset },
		};
	}

	/** End search navigation and restore the starting view when canceled. */
	finishSearchNavigation(): void {
		const origin = this.searchOrigin;
		this.searchOrigin = undefined;
		if (origin) {
			this.actions.cancelPendingCameraFit();
			this.applyCamera(origin, origin.maximumScale);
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
		this.fitPending = false;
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

	/** Carry keyboard focus across a visit to this graph's controls. */
	private bindPanelFocus(): void {
		const { overlay, viewport } = this.controls;
		const signal = this.signal;
		const svg = this.scene.svg;
		viewport.addEventListener(
			"focusin",
			(event) => {
				const element = event.target as Element;
				if (overlay.contains(element)) {
					if (svg.contains(event.relatedTarget as Node | null)) {
						this.panelLayoutTarget =
							this.keyboardFocus?.element === event.relatedTarget
								? this.keyboardFocus.target
								: undefined;
					}
					return;
				}
				this.panelLayoutTarget = undefined;
				this.rememberKeyboardFocus(element);
			},
			{ signal },
		);
		svg.addEventListener(
			"keydown",
			(event) => {
				this.rememberKeyboardFocus(event.target as Element);
			},
			{ capture: true, signal },
		);
		svg.addEventListener(
			"pointerdown",
			() => {
				this.keyboardFocus = undefined;
				this.panelLayoutTarget = undefined;
			},
			{ signal },
		);
		overlay.addEventListener(
			"focusout",
			() => {
				queueMicrotask(() => {
					if (
						!overlay.contains(overlay.ownerDocument.activeElement)
					) {
						this.panelLayoutTarget = undefined;
					}
				});
			},
			{ signal },
		);
	}

	private rememberKeyboardFocus(element: Element): void {
		const item = this.scene.keyboard.itemAt(element);
		this.keyboardFocus =
			item && element.matches(":focus-visible")
				? { element, target: { kind: item.kind, path: item.path } }
				: undefined;
	}

	/** Move in screen pixels and relinquish pending camera fits, also during file drops. */
	pan(dx: number, dy: number): void {
		this.fitPending = false;
		this.actions.cancelPendingCameraFit();
		this.offset.x += dx;
		this.offset.y += dy;
		this.transform();
	}

	cancelPan(release?: PointerEvent): void {
		const drag = this.drag;
		if (!drag) {
			return;
		}
		this.drag = undefined;
		const { svg } = this.scene;
		svg.classList.remove("is-dragging");
		if (svg.hasPointerCapture(drag.id)) {
			svg.releasePointerCapture(drag.id);
		}
		this.scene.finishPan(release);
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
					this.drag ||
					event.defaultPrevented ||
					event.button !== 0 ||
					target.closest(
						".gg-note, .gg-folder-toggle, .gg-folder-grid-toggle, .gg-folder-properties-toggle, .gg-folder-pin-box",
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
				if (!(event.buttons & 1)) {
					this.cancelPan(event);
					return;
				}
				this.pan(
					event.clientX - this.drag.x,
					event.clientY - this.drag.y,
				);
				this.drag.x = event.clientX;
				this.drag.y = event.clientY;
			},
			{ signal },
		);
		const endDrag = (event: PointerEvent) => {
			if (event.pointerId === this.drag?.id) {
				this.cancelPan(event.type === "pointerup" ? event : undefined);
			}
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
					this.pan(
						axis === "x" ? -60 * sign : 0,
						axis === "y" ? -60 * sign : 0,
					);
					return;
				}
				if (event.key === "+" || event.key === "=") {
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

function layoutAnchorPoint(target: LayoutAnchorTarget, box: DOMRect): Point {
	if (target.kind === "folder" && !target.control) {
		return { x: box.left, y: box.top };
	}
	return {
		x: box.left + box.width / 2,
		y: box.top + box.height / 2,
	};
}

function insetBounds(box: ScreenBounds, padding: number): ScreenBounds {
	return {
		left: box.left + padding,
		top: box.top + padding,
		right: box.right - padding,
		bottom: box.bottom - padding,
	};
}

/** Split a free rectangle into the usable strips around an overlapping control. */
function subtractBounds(
	area: ScreenBounds,
	obstacle: ScreenBounds,
): ScreenBounds[] {
	if (
		area.right <= obstacle.left ||
		area.left >= obstacle.right ||
		area.bottom <= obstacle.top ||
		area.top >= obstacle.bottom
	) {
		return [area];
	}
	return [
		{ ...area, right: obstacle.left },
		{ ...area, left: obstacle.right },
		{ ...area, bottom: obstacle.top },
		{ ...area, top: obstacle.bottom },
	].filter((box) => box.right > box.left && box.bottom > box.top);
}

/** Find the smallest correction that exposes the target in one of the free areas. */
function nearestPlacement(
	box: DOMRect,
	shift: Point,
	areas: readonly ScreenBounds[],
	allowClipping = false,
): Point | undefined {
	let best: Point | undefined;
	let distance = Infinity;
	for (const area of areas) {
		if (
			!allowClipping &&
			(box.width > area.right - area.left ||
				box.height > area.bottom - area.top)
		) {
			continue;
		}
		const x = keepVisible(
			box.left + shift.x,
			box.right + shift.x,
			area.left,
			area.right,
		);
		const y = keepVisible(
			box.top + shift.y,
			box.bottom + shift.y,
			area.top,
			area.bottom,
		);
		const candidate = x * x + y * y;
		if (candidate < distance) {
			best = { x, y };
			distance = candidate;
		}
	}
	return best;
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
