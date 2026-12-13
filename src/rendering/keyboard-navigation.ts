import type { Point } from "../camera";

type FocusTarget = HTMLElement | SVGElement;

export interface NavigationItem {
	path: string;
	kind: "file" | "folder";
	target: FocusTarget;
	pin?: HTMLInputElement;
	properties?: HTMLButtonElement;
	gridToggle?: HTMLButtonElement;
	box: Point & { width: number; height: number };
}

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

	/** Reconcile entry and DOM focus by identity, including replaced folder controls. */
	replace(items: NavigationItem[], previousFocus: Element | null): void {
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
		}
		const surviving = this.find(previousItem);
		this.setCurrent(surviving ?? this.find(this.current) ?? this.items[0]);
		const entryIndex = this.current ? -1 : 0;
		if (this.canvas.tabIndex !== entryIndex) {
			this.canvas.tabIndex = entryIndex;
		}
		if (previousItem) {
			const target =
				previousFocus === previousItem.pin
					? surviving?.pin
					: previousFocus === previousItem.properties
						? (surviving?.properties ?? surviving?.target)
						: previousFocus === previousItem.gridToggle
							? (surviving?.gridToggle ?? surviving?.target)
							: surviving?.target;
			if (!target) {
				this.browsingMatches = false;
			}
			const replacement = target ?? this.canvas;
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
	updateMatches(isMatch: (item: NavigationItem) => boolean): number {
		this.matches = this.items.filter(isMatch);
		if (this.matches.length === 0) {
			this.browsingMatches = false;
		}
		return this.matches.length;
	}

	/** Center the first match before moving focus so both actions use the same target. */
	startResults(centerOn: (point: Point) => boolean): boolean {
		const first = this.matches[0];
		if (!first || !centerOn(center(first))) {
			return false;
		}
		this.browsingMatches = true;
		this.focus(first);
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
			const control =
				target === previous?.pin
					? item?.pin
					: target === previous?.properties
						? item?.properties
						: target === previous?.gridToggle
							? item?.gridToggle
							: item?.target;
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

	private find(item: NavigationItem | undefined): NavigationItem | undefined {
		return (
			item &&
			(this.byTarget.get(item.target) ??
				this.items.find(
					(candidate) =>
						candidate.kind === item.kind &&
						candidate.path === item.path,
				))
		);
	}

	private setCurrent(item: NavigationItem | undefined): void {
		if (
			this.current?.target === item?.target &&
			this.current?.pin === item?.pin &&
			this.current?.properties === item?.properties &&
			this.current?.gridToggle === item?.gridToggle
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
			next = event.key === "Home" ? items[0] : items.at(-1);
		} else if (direction) {
			if (this.browsingMatches) {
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
