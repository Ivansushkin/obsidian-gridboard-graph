import type { Point, Size } from "../camera";
import type { GraphEntityTarget } from "../layout/model";

type FocusTarget = HTMLElement | SVGElement;

export interface NavigationItem extends GraphEntityTarget {
	target: FocusTarget;
	pin?: HTMLInputElement;
	gridToggle?: HTMLButtonElement;
	propertiesToggle?: HTMLButtonElement;
	displayButtons?: readonly HTMLButtonElement[];
	box: Point & Size;
	folderLabel?: HTMLElement;
}

export type SearchNavigationStep = "next" | "previous" | "first" | "last";

const directions = {
	ArrowLeft: ["x", -1],
	ArrowRight: ["x", 1],
	ArrowUp: ["y", -1],
	ArrowDown: ["y", 1],
} as const;

type Direction = (typeof directions)[keyof typeof directions];

export function arrowDirection(key: string): Direction | undefined {
	return Object.hasOwn(directions, key)
		? directions[key as keyof typeof directions]
		: undefined;
}

function visualOrder(a: NavigationItem, b: NavigationItem): number {
	return (
		a.box.y - b.box.y ||
		a.box.x - b.box.x ||
		Number(a.path > b.path) - Number(a.path < b.path)
	);
}

function center(item: NavigationItem): Point {
	const { x, y, width, height } = item.box;
	return { x: x + width / 2, y: y + height / 2 };
}

/** A folder's primary target can also be one of its display buttons. */
function* tabStops(item: NavigationItem): Iterable<FocusTarget> {
	yield item.target;
	if (item.pin) {
		yield item.pin;
	}
	if (item.gridToggle) {
		yield item.gridToggle;
	}
	if (item.propertiesToggle) {
		yield item.propertiesToggle;
	}
	if (item.displayButtons) {
		for (const button of item.displayButtons) {
			if (button !== item.target) {
				yield button;
			}
		}
	}
}

/** Prefer overlapping rows or columns and break ties in visual order. */
function neighbor(
	items: readonly NavigationItem[],
	current: NavigationItem,
	[axis, sign]: Direction,
): NavigationItem | undefined {
	const cross = axis === "x" ? "y" : "x";
	const size = axis === "x" ? "height" : "width";
	const from = center(current);
	let closest: NavigationItem | undefined;
	let closestAligned = false;
	let closestDistance = Infinity;
	for (const item of items) {
		const to = center(item);
		const ahead = (to[axis] - from[axis]) * sign;
		if (ahead <= 0) {
			continue;
		}
		const sideways = Math.abs(to[cross] - from[cross]);
		const aligned = sideways < (current.box[size] + item.box[size]) / 2;
		const distance = ahead ** 2 + sideways ** 2;
		if (
			!closest ||
			(aligned && !closestAligned) ||
			(aligned === closestAligned && distance < closestDistance)
		) {
			closest = item;
			closestAligned = aligned;
			closestDistance = distance;
		}
	}
	return closest;
}

/** Keep a single graph entry and its optional controls in the document's Tab order. */
export class GraphKeyboardNavigation {
	private items: NavigationItem[] = [];
	private readonly byTarget = new Map<Element, NavigationItem>();
	private current?: NavigationItem;
	private exists?: (item: GraphEntityTarget) => boolean;
	private browsingMatches = false;
	private searchRevision = 0;
	private popup?: { item?: NavigationItem };
	private restoringLayoutFocus = false;

	constructor(
		private readonly canvas: SVGSVGElement,
		private readonly reveal: (target: Element) => void,
		private readonly returnToSearch: () => void,
		signal: AbortSignal,
		private readonly searchNavigate: (
			step: SearchNavigationStep,
			focused: GraphEntityTarget,
		) => void,
	) {
		canvas.addEventListener("focusin", (event) => this.onFocus(event), {
			signal,
		});
		canvas.addEventListener(
			"focusout",
			(event) => {
				if (event.relatedTarget) {
					if (!canvas.contains(event.relatedTarget as Node)) {
						this.browsingMatches = false;
					}
					return;
				}
				// Wait for a layout update to restore focus if it moved a card.
				queueMicrotask(() => {
					if (!canvas.contains(canvas.ownerDocument.activeElement)) {
						this.browsingMatches = false;
					}
				});
			},
			{ signal },
		);
		canvas.addEventListener("keydown", (event) => this.onKey(event), {
			signal,
		});
	}

	itemAt(target: Element | null): NavigationItem | undefined {
		return target ? this.byTarget.get(target) : undefined;
	}

	/** Cancel pending search focus on fresh input but let layout repair restore graph controls. */
	watchFocusHandoff(cancel: () => void, signal: AbortSignal): void {
		const document = this.canvas.ownerDocument;
		document.addEventListener(
			"focusin",
			() => {
				if (!this.restoringLayoutFocus) {
					cancel();
				}
			},
			{ signal, capture: true },
		);
		document.addEventListener("pointerdown", cancel, {
			signal,
			capture: true,
		});
		document.defaultView?.addEventListener("blur", cancel, { signal });
	}

	/** Reconcile entry and DOM focus by identity, including replaced folder controls. */
	replace(
		items: NavigationItem[],
		previousFocus: Element | null,
		exists?: (item: GraphEntityTarget) => boolean,
	): void {
		const previousItem = this.itemAt(previousFocus);
		this.exists = exists;
		this.items = items.sort(visualOrder);
		this.byTarget.clear();
		for (const item of this.items) {
			for (const control of tabStops(item)) {
				this.byTarget.set(control, item);
			}
			if (item.folderLabel && item.folderLabel !== item.target) {
				this.byTarget.set(item.folderLabel, item);
			}
		}
		const surviving = this.find(previousItem);
		const ancestor = surviving
			? undefined
			: this.hiddenParent(previousItem);
		this.setCurrent(
			surviving ?? ancestor ?? this.find(this.current) ?? this.items[0],
		);
		const entryIndex = this.current ? -1 : 0;
		if (this.canvas.tabIndex !== entryIndex) {
			this.canvas.tabIndex = entryIndex;
		}
		if (previousItem) {
			const target = this.restoreControl(
				previousFocus,
				previousItem,
				surviving,
			);
			if (!surviving) {
				this.browsingMatches = false;
			}
			const replacement = target ?? ancestor?.target ?? this.canvas;
			if (replacement.ownerDocument.activeElement !== replacement) {
				this.restoringLayoutFocus = true;
				try {
					replacement.focus({ preventScroll: true });
				} finally {
					this.restoringLayoutFocus = false;
				}
			}
		}
	}

	get isBrowsingMatches(): boolean {
		return this.browsingMatches;
	}

	/** Only the search owner can distinguish a lost result from a partial response. */
	endSearchNavigation(): void {
		this.browsingMatches = false;
		this.searchRevision++;
	}

	/** Focus the requested result after any needed folder path has been revealed. */
	focusSearchTarget(target: GraphEntityTarget): boolean {
		const item = this.itemFor(target);
		if (!item || !this.focus(item.folderLabel ?? item.target)) {
			return false;
		}
		this.browsingMatches = true;
		return true;
	}

	/** Prevent a path reused by another entity from inheriting activation. */
	invalidateTargets(changed: (target: GraphEntityTarget) => boolean): void {
		if (this.popup?.item && changed(this.popup.item)) {
			this.popup = undefined;
		}
		const item = this.itemAt(this.canvas.ownerDocument.activeElement);
		if (item && changed(item)) {
			this.endSearchNavigation();
			this.canvas.focus({ preventScroll: true });
		}
	}

	/** Restore the invoking card or control and its search traversal after a popup. */
	restoreAfterPopup(target: FocusTarget): () => void {
		const previous = this.itemAt(target);
		const doc = this.canvas.ownerDocument;
		const popup = (this.popup = { item: previous });
		const wasBrowsing = this.browsingMatches;
		const revision = this.searchRevision;
		return () => {
			if (
				!this.canvas.isConnected ||
				this.canvas.ownerDocument !== doc ||
				this.popup !== popup
			) {
				return;
			}
			this.popup = undefined;
			const item = this.find(previous);
			const control = this.restoreControl(target, previous, item);
			this.browsingMatches =
				wasBrowsing && !!item && revision === this.searchRevision;
			const replacement =
				control ?? this.hiddenParent(previous)?.target ?? this.canvas;
			this.focus(replacement);
		};
	}

	private hiddenParent(item?: NavigationItem): NavigationItem | undefined {
		return item && this.exists?.(item)
			? this.visibleAncestor(item.path)
			: undefined;
	}

	private restoreControl(
		target: Element | null,
		previous: NavigationItem | undefined,
		item: NavigationItem | undefined,
	): FocusTarget | undefined {
		if (!target || !previous || !item) {
			return item?.target;
		}
		if (target === previous.folderLabel) {
			return item.folderLabel ?? item.target;
		}
		if (target === previous.pin) {
			return item.pin ?? item.target;
		}
		if (target === previous.gridToggle) {
			return item.gridToggle ?? item.target;
		}
		if (target === previous.propertiesToggle) {
			return item.propertiesToggle ?? item.target;
		}
		const displayIndex = previous.displayButtons?.indexOf(
			target as HTMLButtonElement,
		);
		return displayIndex !== undefined && displayIndex >= 0
			? (item.displayButtons?.[displayIndex] ?? item.target)
			: item.target;
	}

	/** Find the nearest folder still on screen after a branch folds. */
	visibleAncestor(path: string): NavigationItem | undefined {
		let parent = path.lastIndexOf("/");
		while (parent >= 0) {
			path = path.slice(0, parent);
			const item = this.itemFor({ kind: "folder", path });
			if (item) {
				return item;
			}
			parent = path.lastIndexOf("/");
		}
		return undefined;
	}

	private itemFor(target: GraphEntityTarget): NavigationItem | undefined {
		return this.items.find(
			({ kind, path }) => kind === target.kind && path === target.path,
		);
	}

	private find(item: NavigationItem | undefined): NavigationItem | undefined {
		return item && (this.byTarget.get(item.target) ?? this.itemFor(item));
	}

	private setCurrent(item: NavigationItem | undefined): void {
		if (
			this.current?.target === item?.target &&
			this.current?.pin === item?.pin &&
			this.current?.gridToggle === item?.gridToggle &&
			this.current?.propertiesToggle === item?.propertiesToggle &&
			this.current?.displayButtons === item?.displayButtons
		) {
			this.current = item;
			return;
		}
		if (this.current) {
			for (const control of tabStops(this.current)) {
				control.tabIndex = -1;
			}
		}
		this.current = item;
		if (item) {
			for (const control of tabStops(item)) {
				control.tabIndex = 0;
			}
		}
	}

	private onFocus(event: FocusEvent): void {
		if (!this.restoringLayoutFocus) {
			this.popup = undefined;
		}
		const target = event.target as Element;
		const item = this.itemAt(target);
		if (item) {
			if (item !== this.current) {
				this.setCurrent(item);
			}
			if (
				!this.restoringLayoutFocus &&
				target.matches(":focus-visible")
			) {
				this.reveal(target);
			}
		}
	}

	private focus(target: FocusTarget): boolean {
		target.focus({ preventScroll: true });
		if (target.ownerDocument.activeElement !== target) {
			return false;
		}
		if (target !== this.canvas && !target.matches(":focus-visible")) {
			this.reveal(target);
		}
		return true;
	}

	private onKey(event: KeyboardEvent): void {
		const focused = this.itemAt(event.target as Element);
		if (
			!focused ||
			event.defaultPrevented ||
			event.isComposing ||
			event.altKey ||
			event.ctrlKey ||
			event.metaKey
		) {
			return;
		}
		if (event.shiftKey) {
			return;
		}
		if (
			event.repeat &&
			event.key === "Enter" &&
			focused.kind === "folder"
		) {
			event.preventDefault();
			event.stopPropagation();
			return;
		}
		const direction = arrowDirection(event.key);
		let next: NavigationItem | undefined;
		if (event.key === "Escape") {
			if (!event.repeat) {
				if (this.browsingMatches) {
					this.browsingMatches = false;
					this.returnToSearch();
				} else {
					this.canvas.focus({ preventScroll: true });
				}
			}
		} else if (event.key === "Home" || event.key === "End") {
			if (this.browsingMatches) {
				this.searchNavigate(
					event.key === "Home" ? "first" : "last",
					focused,
				);
			} else {
				next = event.key === "Home" ? this.items[0] : this.items.at(-1);
			}
		} else if (direction) {
			if (this.browsingMatches) {
				this.searchNavigate(
					direction[1] > 0 ? "next" : "previous",
					focused,
				);
			} else {
				next = neighbor(this.items, focused, direction);
			}
		} else {
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		if (next) {
			this.focus(next.target);
		}
	}
}
