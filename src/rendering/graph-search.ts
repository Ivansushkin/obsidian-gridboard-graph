import {
	comparePaths,
	type GraphData,
	type GraphEntityTarget,
} from "../layout/model";
import { DEFAULT_SEARCH_SCOPE, type SearchScope } from "../settings/model";
import type { GraphControls } from "./controls";
import type { SearchNavigationStep } from "./keyboard-navigation";
import type { LayoutSession } from "./layout-session";
import type { GraphScene } from "./svg-scene";
import type { GraphViewport } from "./viewport";

/** Match canonical and rendered targets with the same scope and text rules. */
export function matchesGraphSearchText(
	query: string,
	scope: SearchScope,
	kind: GraphEntityTarget["kind"],
	path: string,
	text: readonly string[],
): boolean {
	const category =
		kind === "folder" ? "folders" : /\.md$/i.test(path) ? "notes" : "files";
	return (
		Boolean(query) &&
		(scope === "all" || scope === category) &&
		text.some((value) => value.includes(query))
	);
}

function key({ kind, path }: GraphEntityTarget): string {
	return `${kind}:${path}`;
}

function foldedAncestors(path: string, folded: ReadonlySet<string>): string[] {
	const ancestors: string[] = [];
	for (let index = path.lastIndexOf("/"); index > 0;) {
		const ancestor = path.slice(0, index);
		if (folded.has(ancestor)) {
			ancestors.push(ancestor);
		}
		index = ancestor.lastIndexOf("/");
	}
	return ancestors.reverse();
}

/** Search the vault snapshot and materialize only the selected result's path. */
export class GraphSearch {
	private snapshot?: GraphData;
	private query = "";
	private scope: SearchScope = DEFAULT_SEARCH_SCOPE;
	private matches: GraphEntityTarget[] = [];
	private order: GraphEntityTarget[] = [];
	private orderRevision?: number;
	private position = -1;
	private revealed: readonly string[] = [];
	private revision = 0;
	private pendingFocus?: AbortController;

	constructor(
		private readonly scene: GraphScene,
		private readonly layout: LayoutSession,
		private readonly viewport: GraphViewport,
		private readonly controls: GraphControls,
		private readonly signal: AbortSignal,
	) {}

	setSnapshot(snapshot: GraphData): void {
		if (snapshot === this.snapshot) {
			return;
		}
		const selected = this.order[this.position];
		this.snapshot = snapshot;
		this.updateMatches();
		if (!selected) {
			return;
		}
		const remaining = new Set(this.matches.map(key));
		this.order = this.order.filter((target) => remaining.has(key(target)));
		this.position = this.order.findIndex(
			(target) => key(target) === key(selected),
		);
		if (this.position === -1) {
			void this.endNavigation();
		}
	}

	setQuery(query: string, restoreCamera = false): void {
		if (query === this.query) {
			return;
		}
		const pending = this.endNavigation();
		const revision = this.revision;
		this.query = query;
		this.updateMatches();
		if (!query) {
			if (pending) {
				void pending.then(() => {
					if (!this.signal.aborted && this.revision === revision) {
						this.viewport.finishSearchNavigation(restoreCamera);
					}
				});
			} else {
				this.viewport.finishSearchNavigation(restoreCamera);
			}
		}
	}

	setScope(scope: SearchScope): void {
		this.scope = scope;
		void this.endNavigation();
		this.updateMatches();
	}

	/** Restore the folded view when leaving results and keep the query ready to edit. */
	returnToSearch(): boolean {
		const focused = this.controls.focusSearch();
		void this.endNavigation();
		return focused;
	}

	submit(): boolean {
		this.refreshOrder();
		return this.activate(0, true);
	}

	/** Group results by their saved visibility, using the current canvas order. */
	private refreshOrder(): void {
		const selected = this.order[this.position];
		const unmatched = new Map(
			this.matches.map((target) => [key(target), target]),
		);
		const folded = new Set(this.layout.foldedFolders);
		const visible = this.scene.keyboard
			.visibleTargets()
			.filter((target) => {
				return (
					unmatched.has(key(target)) &&
					foldedAncestors(target.path, folded).length === 0 &&
					unmatched.delete(key(target))
				);
			});
		this.order = [...visible, ...unmatched.values()];
		this.position = selected
			? this.order.findIndex((target) => key(target) === key(selected))
			: -1;
		this.orderRevision =
			this.layout.status === "busy"
				? undefined
				: this.layout.searchOrderRevision;
	}

	navigate(step: SearchNavigationStep, focused: GraphEntityTarget): boolean {
		if (this.position < 0) {
			return false;
		}
		if (
			this.layout.status !== "busy" &&
			this.orderRevision !== this.layout.searchOrderRevision
		) {
			this.refreshOrder();
		}
		const position = this.pendingFocus
			? this.position
			: this.order.findIndex(
					({ kind, path }) =>
						kind === focused.kind && path === focused.path,
				);
		const index = {
			first: 0,
			last: this.order.length - 1,
			next: position + 1,
			previous: position === -1 ? 0 : position - 1,
		}[step];
		if (index >= 0 && index < this.order.length) {
			this.activate(index, false);
		}
		return true;
	}

	/** A direct Hide command takes precedence over the temporary search view. */
	closeRevealedPath(paths: readonly string[]): void {
		if (
			this.revealed.some((revealed) =>
				paths.some(
					(path) =>
						revealed === path || revealed.startsWith(`${path}/`),
				),
			)
		) {
			void this.endNavigation();
		}
	}

	private updateMatches(): void {
		this.scene.setSearch(this.query, this.scope);
		const matches: GraphEntityTarget[] = [];
		const { query, scope, snapshot } = this;
		if (query && snapshot) {
			for (const { id, label } of snapshot.notes) {
				if (
					matchesGraphSearchText(query, scope, "file", id, [
						label.toLocaleLowerCase(),
						id.toLocaleLowerCase(),
					])
				) {
					matches.push({ kind: "file", path: id });
				}
			}
			for (const path of snapshot.folders) {
				if (
					matchesGraphSearchText(query, scope, "folder", path, [
						path.toLocaleLowerCase(),
					])
				) {
					matches.push({ kind: "folder", path });
				}
			}
			matches.sort((a, b) => comparePaths(a.path, b.path));
		}
		this.matches = matches;
		this.controls.setSearchMatches(query ? matches.length : undefined);
	}

	private activate(index: number, center: boolean): boolean {
		const target = this.order[index];
		if (!target) {
			return false;
		}
		const next = foldedAncestors(
			target.path,
			new Set(this.layout.foldedFolders),
		);
		this.revision++;
		this.cancelPendingFocus();
		if (
			next.length === this.revealed.length &&
			next.every((path, position) => path === this.revealed[position]) &&
			this.layout.status !== "busy"
		) {
			const focused = this.scene.keyboard.focusSearchTarget(
				target,
				(point) =>
					center ? this.viewport.centerOnSearchMatch(point) : true,
			);
			if (focused) {
				this.position = index;
			}
			return focused;
		}

		this.revealed = next;
		this.position = index;
		this.viewport.rememberSearchOrigin();
		const pending = new AbortController();
		this.pendingFocus = pending;
		const signal = AbortSignal.any([this.signal, pending.signal]);
		this.scene.keyboard.watchFocusHandoff(
			() => this.cancelPendingFocus(),
			signal,
		);
		void this.focusAfterReveal(target, next, pending, signal);
		return true;
	}

	/** Retain the requested result if a newer vault snapshot supersedes its layout. */
	private async focusAfterReveal(
		target: GraphEntityTarget,
		ancestors: readonly string[],
		pending: AbortController,
		signal: AbortSignal,
	): Promise<void> {
		try {
			do {
				await this.layout.revealFolders(ancestors);
				if (signal.aborted || this.layout.status === "failed") {
					return;
				}
			} while (this.layout.status === "busy");
		} finally {
			if (this.pendingFocus === pending) {
				this.cancelPendingFocus();
			}
		}
		this.scene.keyboard.focusSearchTarget(target, (point) =>
			this.viewport.centerOnSearchMatch(point),
		);
	}

	private cancelPendingFocus(): void {
		this.pendingFocus?.abort();
		this.pendingFocus = undefined;
	}

	private endNavigation(): Promise<void> | undefined {
		this.revision++;
		this.cancelPendingFocus();
		this.position = -1;
		this.order = [];
		if (this.revealed.length) {
			this.revealed = [];
			return this.layout.revealFolders([]);
		}
		return undefined;
	}
}
