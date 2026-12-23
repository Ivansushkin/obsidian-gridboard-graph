import type { Point } from "../camera";
import type { GraphEntityTarget } from "../layout/model";

type FocusTarget = HTMLElement | SVGElement;

export interface NavigationItem extends GraphEntityTarget {
	target: FocusTarget;
	pin?: HTMLInputElement;
	properties?: HTMLButtonElement;
	gridToggle?: HTMLButtonElement;
	displayButtons?: readonly HTMLButtonElement[];
	box: Point & { width: number; height: number };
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
	private matches: NavigationItem[] = [];
	private browsingMatches = false;
	private restoringLayoutFocus = false;

	constructor(
		private readonly canvas: SVGSVGElement,
		private readonly reveal: (target: Element) => void,
		private readonly returnToSearch: () => void,
		signal: AbortSignal,
		private readonly searchNavigate?: (
			step: SearchNavigationStep,
			focused: GraphEntityTarget,
		) => boolean,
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

	/** Return current positions in the same visual order used by keyboard navigation. */
	visibleTargets(): GraphEntityTarget[] {
		return this.items.map(({ kind, path }) => ({ kind, path }));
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
		this.items = items.sort(visualOrder);
		this.byTarget.clear();
		for (const item of this.items) {
			this.byTarget.set(item.target, item);
			if (item.pin) {
				this.byTarget.set(item.pin, item);
			}
			if (item.properties) {
				this.byTarget.set(item.properties, item);
			}
			if (item.gridToggle) {
				this.byTarget.set(item.gridToggle, item);
			}
			for (const button of item.displayButtons ?? []) {
				this.byTarget.set(button, item);
			}
		}
		const surviving = this.find(previousItem);
		const ancestor =
			previousItem && !surviving && exists?.(previousItem)
				? this.visibleAncestor(previousItem.path)
				: undefined;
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

	/** Refresh results after changes to the query, scope or layout. */
	updateMatches(isMatch: (item: NavigationItem) => boolean): void {
		this.matches = this.items.filter(isMatch);
		if (this.matches.length === 0) {
			this.browsingMatches = false;
		}
	}

	/** Focus the requested result after any needed folder path has been revealed. */
	focusSearchTarget(
		target: GraphEntityTarget,
		centerOn: (point: Point) => boolean,
	): boolean {
		const item = this.itemFor(target);
		if (!item || !centerOn(center(item))) {
			return false;
		}
		this.browsingMatches = true;
		this.focus(item);
		return true;
	}

	/** Restore the invoking card or control and its search traversal after a popup. */
	restoreAfterPopup(target: FocusTarget): () => void {
		const previous = this.itemAt(target);
		const wasBrowsing = this.browsingMatches;
		return () => {
			if (!this.canvas.isConnected) {
				return;
			}
			const item = this.find(previous);
			const control = this.restoreControl(target, previous, item);
			this.browsingMatches =
				wasBrowsing && !!item && this.matches.includes(item);
			const fallback = item?.target.isConnected
				? item.target
				: this.canvas;
			(control?.isConnected ? control : fallback).focus({
				preventScroll: true,
			});
		};
	}

	private restoreControl(
		target: Element | null,
		previous: NavigationItem | undefined,
		item: NavigationItem | undefined,
	): FocusTarget | undefined {
		if (!target || !previous || !item) {
			return item?.target;
		}
		if (target === previous.pin) {
			return item.pin ?? item.target;
		}
		if (target === previous.properties) {
			return item.properties ?? item.target;
		}
		if (target === previous.gridToggle) {
			return item.gridToggle ?? item.target;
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
			this.current?.properties === item?.properties &&
			this.current?.gridToggle === item?.gridToggle &&
			this.current?.displayButtons === item?.displayButtons
		) {
			this.current = item;
			return;
		}
		if (this.current) {
			this.current.target.tabIndex = -1;
			if (this.current.pin) {
				this.current.pin.tabIndex = -1;
			}
			if (this.current.properties) {
				this.current.properties.tabIndex = -1;
			}
			if (this.current.gridToggle) {
				this.current.gridToggle.tabIndex = -1;
			}
			for (const button of this.current.displayButtons ?? []) {
				button.tabIndex = -1;
			}
		}
		this.current = item;
		if (item) {
			item.target.tabIndex = 0;
			if (item.pin) {
				item.pin.tabIndex = 0;
			}
			if (item.properties) {
				item.properties.tabIndex = 0;
			}
			if (item.gridToggle) {
				item.gridToggle.tabIndex = 0;
			}
			for (const button of item.displayButtons ?? []) {
				button.tabIndex = 0;
			}
		}
	}

	private onFocus(event: FocusEvent): void {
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

	private focus(item: NavigationItem): void {
		item.target.focus({ preventScroll: true });
		if (!item.target.matches(":focus-visible")) {
			this.reveal(item.target);
		}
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
		const items = this.browsingMatches ? this.matches : this.items;
		const direction = arrowDirection(event.key);
		let next: NavigationItem | undefined;
		if (event.key === "Escape" && this.browsingMatches) {
			if (!event.repeat) {
				this.browsingMatches = false;
				this.returnToSearch();
			}
		} else if (event.key === "Home" || event.key === "End") {
			if (
				this.browsingMatches &&
				this.searchNavigate?.(
					event.key === "Home" ? "first" : "last",
					focused,
				)
			) {
				event.preventDefault();
				event.stopPropagation();
				return;
			}
			next = event.key === "Home" ? items[0] : items.at(-1);
		} else if (direction) {
			if (this.browsingMatches) {
				if (
					this.searchNavigate?.(
						direction[1] > 0 ? "next" : "previous",
						focused,
					)
				) {
					event.preventDefault();
					event.stopPropagation();
					return;
				}
				const index = items.indexOf(focused);
				const step = direction[1];
				next = index < 0 ? items[0] : items[index + step];
			} else {
				next = neighbor(items, focused, direction);
			}
		} else {
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		if (next) {
			this.focus(next);
		}
	}
}
