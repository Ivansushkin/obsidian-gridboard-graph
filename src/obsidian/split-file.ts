import {
	FileView,
	type Workspace,
	type WorkspaceLeaf,
	type WorkspaceParent,
} from "obsidian";

/** Only the board's own group in the same window can host a split file. */
export function isSplitTab(
	tab: WorkspaceLeaf,
	board: WorkspaceLeaf,
	group: WorkspaceParent | undefined,
): boolean {
	return (
		tab.parent === group &&
		tab.parent !== board.parent &&
		tab.getContainer() === board.getContainer()
	);
}

/** Prefer a loaded file over serialized state and exclude linked panes. */
export function splitFilePath(tab: WorkspaceLeaf): string | undefined {
	if (!tab.view.navigation) {
		return;
	}
	const path =
		tab.view instanceof FileView
			? tab.view.file?.path
			: tab.getViewState().state?.file;
	return typeof path === "string" ? path : undefined;
}

/** Follow this board's split independently of focus in the rest of the workspace. */
export function watchSplitFile(
	workspace: Workspace,
	board: WorkspaceLeaf,
	getGroup: () => WorkspaceParent | undefined,
	show: (path?: string) => void,
) {
	const elements = new Map<WorkspaceLeaf, HTMLElement>();
	let visible = new WeakSet<Element>();
	const recent = new Set<WorkspaceLeaf>();
	let outlined: WorkspaceLeaf | undefined;
	let observer: IntersectionObserver | undefined;
	let owner: Document | undefined;
	let disposed = false;

	/** In a stack, prefer the last activated tab that still has visible content. */
	function select(): void {
		const candidates = new Set<WorkspaceLeaf>();
		for (const [tab, element] of elements) {
			if (
				visible.has(element) &&
				element.checkVisibility({ visibilityProperty: true })
			) {
				candidates.add(tab);
			}
		}
		let selected: WorkspaceLeaf | undefined;
		for (const tab of recent) {
			if (candidates.has(tab)) {
				selected = tab;
			}
		}
		let path = selected && splitFilePath(selected);
		// Restore supplies only one activation. Prefer the previous fallback when still visible.
		if (!selected) {
			for (const tab of candidates) {
				if (selected && tab !== outlined) {
					continue;
				}
				const file = splitFilePath(tab);
				if (file) {
					selected = tab;
					path = file;
				}
			}
		}
		outlined = selected;
		show(path);
	}

	function disconnect(): void {
		observer?.disconnect();
		observer = undefined;
		elements.clear();
		visible = new WeakSet();
		recent.clear();
		outlined = undefined;
	}

	const onVisibility: IntersectionObserverCallback = (entries, source) => {
		if (source !== observer) {
			return;
		}
		for (const { target, isIntersecting, intersectionRatio } of entries) {
			if (isIntersecting && intersectionRatio > 0) {
				visible.add(target);
			} else {
				visible.delete(target);
			}
		}
		select();
	};

	/** Reconcile live leaves after restore, tab moves and view replacement without loading background tabs. */
	function refresh(active?: WorkspaceLeaf | null): void {
		if (disposed || !workspace.layoutReady) {
			return;
		}
		const group = getGroup();
		const document = board.getContainer().doc;
		if (owner !== document) {
			disconnect();
			owner = document;
		}
		if (!group || group === board.parent || !document.defaultView) {
			disconnect();
			show();
			return;
		}
		// An edge touching the viewport has zero visible area.
		observer ??= new document.defaultView.IntersectionObserver(
			onVisibility,
			{
				threshold: Number.EPSILON,
			},
		);
		const tabs = new Set<WorkspaceLeaf>();
		workspace.iterateAllLeaves((tab) => {
			if (!tab.isDeferred && isSplitTab(tab, board, group)) {
				tabs.add(tab);
			}
		});
		for (const [tab, element] of elements) {
			if (!tabs.has(tab)) {
				recent.delete(tab);
			} else if (tab.view.containerEl === element) {
				continue;
			}
			observer.unobserve(element);
			elements.delete(tab);
			visible.delete(element);
		}
		for (const tab of tabs) {
			if (!elements.has(tab)) {
				elements.set(tab, tab.view.containerEl);
				observer.observe(tab.view.containerEl);
			}
		}
		if (!recent.size && tabs.size && (!active || !tabs.has(active))) {
			active = workspace.getMostRecentLeaf(group);
		}
		if (active && tabs.has(active)) {
			recent.delete(active);
			recent.add(active);
		}
		select();
	}

	const refs = [
		workspace.on("active-leaf-change", refresh),
		workspace.on("file-open", () => refresh()),
		workspace.on("layout-change", () => refresh()),
	];
	workspace.onLayoutReady(() => refresh());
	return {
		refresh,
		dispose() {
			disposed = true;
			for (const ref of refs) {
				workspace.offref(ref);
			}
			disconnect();
		},
	};
}
