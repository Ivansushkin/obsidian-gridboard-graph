import type { Point } from "../camera";
import type { Translate } from "../i18n";
import type { GraphEntityTarget } from "../layout/model";
import { MoveSelection } from "../layout/move-selection";
import type { GraphDom } from "./dom";
import type { LayoutSession } from "./layout-session";
import type { GraphScene } from "./svg-scene";
import type { GraphViewport } from "./viewport";

export interface FileDropActions {
	importFiles?: (data: DataTransfer, destination: string) => void;
	beginMove?: (
		selection: MoveSelection,
	) => ((destination: string) => void) | undefined;
}

interface Move {
	id: number;
	selection: MoveSelection;
}

type Target = NonNullable<ReturnType<GraphScene["dropTargetAt"]>> & {
	origin?: boolean;
};

const distanceThreshold = 5;
const expandDelay = 700;

/** Share destination feedback between OS drops and graph-local pointer gestures. */
export class GraphFileDrop {
	private readonly svg: SVGSVGElement;
	private readonly hint: HTMLElement;
	private readonly label: HTMLElement;
	private readonly count: HTMLElement;
	private move?: Move;
	private gesture?: AbortController;
	private active = false;
	private trailingClick?: AbortController;
	private point: Point = { x: 0, y: 0 };
	private target?: Target;
	private timer?: number;
	private frame?: number;
	private window?: Window;
	private resume?: () => void;

	constructor(
		dom: GraphDom,
		private readonly scene: GraphScene,
		private readonly viewport: GraphViewport,
		private readonly layout: LayoutSession,
		private readonly actions: FileDropActions,
		private readonly t: Translate,
		signal: AbortSignal,
	) {
		const { svg } = scene;
		this.svg = svg;
		this.hint = dom.html("div", "gg-drop-hint", svg.parentElement!);
		this.hint.hidden = true;
		this.hint.setAttribute("role", "status");
		const icon = dom.strokeIcon(1.8, {
			class: "gg-drop-icon",
			width: "20",
			height: "20",
		});
		icon.append(
			dom.vector("path", {
				class: "gg-drop-file",
				d: "M5 4a2 2 0 0 1 2-2h7l5 5v13a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2z M14 2v6h5 M9 12h6 M9 16h4",
			}),
			dom.vector("path", {
				class: "gg-drop-move",
				d: "M12 2v20 M2 12h20 M8 6l4-4 4 4 M8 18l4 4 4-4 M6 8l-4 4 4 4 M18 8l4 4-4 4",
			}),
			dom.vector("path", { class: "gg-drop-slash", d: "M2 2l20 20" }),
		);
		this.hint.append(icon);
		this.count = dom.html("span", "gg-drop-count", this.hint);
		this.label = dom.html("span", "gg-drop-path", this.hint);
		const capture = { signal, capture: true };
		svg.addEventListener(
			"pointerdown",
			(event) => this.startMove(event),
			capture,
		);
		for (const type of ["dragenter", "dragover", "drop"] as const) {
			svg.addEventListener(
				type,
				(event) => this.external(event),
				capture,
			);
		}
		svg.addEventListener(
			"dragleave",
			(event) => {
				if (
					!this.move &&
					!svg.contains(event.relatedTarget as Node | null)
				) {
					this.finish(null);
				}
			},
			{ signal },
		);
		signal.addEventListener(
			"abort",
			() => {
				this.trailingClick?.abort();
				this.finish(null);
			},
			{ once: true },
		);
	}

	/** Intercept the drag's click before document-level outside-click handlers. */
	private suppressDragClick(): void {
		const window = this.window!;
		const click = (this.trailingClick = new AbortController());
		const options = { capture: true, signal: click.signal };
		window.addEventListener("pointerdown", () => click.abort(), options);
		window.addEventListener(
			"click",
			(event) => {
				if (
					event.detail > 0 &&
					event.composedPath().includes(this.svg)
				) {
					event.preventDefault();
					event.stopPropagation();
				}
				click.abort();
			},
			options,
		);
	}

	/** Bind cancellation to the owning window only for the lifetime of this gesture. */
	private start(move?: Move): AbortSignal {
		this.move = move;
		const count = move?.selection.count ?? 0;
		this.count.textContent = count > 1 ? String(count) : "";
		this.window = this.svg.ownerDocument.defaultView!;
		this.gesture = new AbortController();
		const { signal } = this.gesture;

		this.window.addEventListener(
			"keydown",
			(event) => {
				if (event.key === "Escape") {
					event.preventDefault();
					event.stopPropagation();
					this.finish(null);
				}
			},
			{ signal, capture: true },
		);
		return signal;
	}

	private startMove(event: PointerEvent): void {
		if (this.gesture && !this.move) {
			this.finish(null);
		}
		if (
			event.button !== 0 ||
			!event.shiftKey ||
			this.gesture ||
			!this.actions.beginMove
		) {
			return;
		}
		const element = event.target as Element;
		if (element.closest("button, input, .gg-note-pin-box")) {
			return;
		}
		const file = element.closest("[data-note]")?.getAttribute("data-note");
		const folder = element
			.closest(".gg-folder-label")
			?.closest("[data-folder]")
			?.getAttribute("data-folder");
		if (!file && !folder) {
			return;
		}
		event.preventDefault();
		const source: GraphEntityTarget = file
			? { kind: "file", path: file }
			: { kind: "folder", path: folder! };
		const selection = new MoveSelection(
			source,
			this.scene.isPinned(source)
				? this.scene.getPinnedTargets()
				: undefined,
			this.layout.pendingPathChanges,
		);
		const commit = this.actions.beginMove(selection);
		if (!commit) {
			return;
		}
		const start = { x: event.clientX, y: event.clientY };
		const id = event.pointerId;
		const signal = this.start({ id, selection });
		const document = this.svg.ownerDocument;
		const options = { signal, capture: true };
		document.addEventListener(
			"pointermove",
			(e) => {
				if (e.pointerId !== id) {
					return;
				}
				if (!e.shiftKey || !(e.buttons & 1)) {
					this.finish(
						e.pointerType === "touch"
							? null
							: { x: e.clientX, y: e.clientY },
					);
					return;
				}
				if (!this.active) {
					if (
						Math.hypot(e.clientX - start.x, e.clientY - start.y) <
						distanceThreshold
					) {
						return;
					}
					if (e.isTrusted) {
						this.svg.setPointerCapture(id);
					}
					this.suppressDragClick();
				}
				this.track(e);
			},
			options,
		);
		document.addEventListener(
			"pointerup",
			(e) => {
				if (e.pointerId === id) {
					const destination =
						this.active && e.shiftKey && this.destination(e)?.path;
					this.finish(
						e.pointerType === "touch"
							? null
							: { x: e.clientX, y: e.clientY },
					);
					if (destination) {
						commit(destination);
					}
				}
			},
			options,
		);
		for (const type of ["pointercancel", "lostpointercapture"] as const) {
			document.addEventListener(
				type,
				(e) => {
					if (e.pointerId === id) {
						this.finish(null);
					}
				},
				options,
			);
		}
		document.addEventListener(
			"keyup",
			(e) => {
				if (e.key === "Shift" && !e.shiftKey) {
					this.finish(null);
				}
			},
			options,
		);
	}

	/** Capture the OS payload synchronously. A rejected file drop must not open it in the host. */
	private external(event: DragEvent): void {
		const data = event.dataTransfer;
		if (
			!this.actions.importFiles ||
			this.move ||
			!data ||
			!data.types.includes("Files")
		) {
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		if (event.type === "drop") {
			const destination = this.destination(event)?.path;
			this.finish({ x: event.clientX, y: event.clientY });
			if (destination) {
				this.actions.importFiles(data, destination);
			}
			return;
		}
		if (!this.gesture) {
			this.start();
		}
		this.track(event);
		data.dropEffect = this.target ? "copy" : "none";
	}

	/** Recheck the painted element instead of trusting a captured pointer or a previous hover. */
	private destination(event: MouseEvent): Target | undefined {
		const target = this.hit({ x: event.clientX, y: event.clientY });
		return target?.origin ||
			(this.active && this.target?.path !== target?.path)
			? undefined
			: target;
	}

	private hit({ x, y }: Point): Target | undefined {
		const target = this.scene.dropTargetAt(
			this.svg.ownerDocument.elementFromPoint(x, y),
		);
		if (target && this.move) {
			const state = this.move.selection.destination(target.path);
			if (state === "origin") {
				return { ...target, origin: true };
			}
			if (state === "blocked") {
				return;
			}
		}
		return target;
	}

	private track(event: MouseEvent): void {
		this.point = { x: event.clientX, y: event.clientY };
		if (!this.active) {
			this.active = true;
			this.resume = this.scene.pauseInteraction(this.point);
			this.svg.classList.add("is-transferring");
			this.watchGeometry();
		}
		this.update();
	}

	/** A stationary pointer can change targets after a pan, resize or worker result. */
	private watchGeometry(): void {
		const refresh = () => this.update();
		const changes = new MutationObserver(refresh);
		changes.observe(this.scene.stage, { attributeFilter: ["transform"] });
		changes.observe(this.svg, { attributeFilter: ["aria-busy"] });
		const resize = new ResizeObserver(refresh);
		resize.observe(this.svg);
		this.gesture!.signal.addEventListener(
			"abort",
			() => {
				changes.disconnect();
				resize.disconnect();
			},
			{ once: true },
		);
	}

	/** Keep the hint out of hit testing and wait for a stable hover before expanding. */
	private update(): void {
		const target = this.hit(this.point);
		if (
			this.target?.frame !== target?.frame ||
			this.target?.folded !== target?.folded ||
			this.hint.hidden
		) {
			this.clearTarget();
			this.target = target;
			this.svg.classList.toggle("is-drop-blocked", !target);
			this.hint.classList.toggle("is-blocked", !target);
			this.hint.classList.toggle("is-origin", Boolean(target?.origin));
			this.label.textContent =
				target && !target.origin
					? this.t(this.move ? "dropMove" : "dropCopy", {
							path: target.path,
						})
					: "";
			if (target && !target.origin) {
				target.frame.classList.add(
					target.path === "/" ? "is-drop-root" : "is-drop-target",
				);
				if (target.folded) {
					this.timer = this.window!.setTimeout(() => {
						if (this.hit(this.point)?.frame === target.frame) {
							void this.layout.revealForDrop(target.path);
						}
					}, expandDelay);
				}
			}
		}
		const rect = this.svg.getBoundingClientRect();
		const x = this.point.x - rect.left;
		const y = this.point.y - rect.top;
		this.hint.hidden =
			x < 0 || y < 0 || x >= rect.width || y >= rect.height;
		if (this.hint.hidden) {
			return;
		}
		this.positionHint(x, y, rect);
		if (this.frame === undefined) {
			const dx = edgeSpeed(x, rect.width);
			const dy = edgeSpeed(y, rect.height);
			if (dx || dy) {
				const start = this.window!.performance.now();
				this.frame = this.window!.requestAnimationFrame(() => {
					this.frame = undefined;
					const elapsed = Math.min(
						40,
						this.window!.performance.now() - start,
					);
					this.viewport.pan(dx * elapsed, dy * elapsed);
				});
			}
		}
	}

	/** Keep the file glyph beside the cursor even when the path must extend to the left. */
	private positionHint(x: number, y: number, rect: DOMRect): void {
		const width = this.hint.offsetWidth;
		const height = this.hint.offsetHeight;
		const left = x + 8 + width > rect.width;
		this.hint.classList.toggle("is-left", left);
		const offsetX = left ? Math.max(0, x - 8 - width) : x + 8;
		// Native drags bring their own thumbnail below the pointer.
		const gap = this.move ? 16 : 34;
		const offsetY =
			y + gap + height > rect.height
				? Math.max(0, y - 10 - height)
				: y + gap;
		this.hint.style.transform = `translate(${offsetX}px, ${offsetY}px)`;
	}

	private clearTarget(): void {
		this.window?.clearTimeout(this.timer);
		this.target?.frame.classList.remove("is-drop-target", "is-drop-root");
		this.target = undefined;
	}

	finish(dropPoint: Point | null): void {
		if (!this.gesture) {
			return;
		}
		this.gesture.abort();
		this.gesture = undefined;
		if (this.active) {
			this.scene.setDragHover(dropPoint);
		}
		if (this.move && this.svg.hasPointerCapture(this.move.id)) {
			this.svg.releasePointerCapture(this.move.id);
		}
		this.move = undefined;
		this.active = false;
		this.clearTarget();
		if (this.frame !== undefined) {
			this.window?.cancelAnimationFrame(this.frame);
			this.frame = undefined;
		}
		this.window = undefined;
		this.hint.hidden = true;
		this.svg.classList.remove("is-transferring", "is-drop-blocked");
		this.resume?.();
		this.resume = undefined;
		void this.layout.revealForDrop();
	}
}

/** Ramp toward 600 screen pixels per second at the viewport boundary. */
function edgeSpeed(position: number, size: number): number {
	const edge = Math.min(40, size / 5);
	return (
		0.6 *
		(Math.max(0, 1 - position / edge) -
			Math.max(0, 1 - (size - position) / edge))
	);
}
