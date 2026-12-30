import type { NotePropertySummary } from "../note-properties";
import {
	containsGraphTarget,
	remapGraphTarget,
	sameGraphData,
	type GraphData,
	type GraphEntityTarget,
	type GraphPathChange,
} from "../layout/model";
import { DEFAULT_FILE_SORT_ORDER } from "../layout/file-sort";
import { LayoutClient, isLayoutCancelled } from "../layout-client";
import {
	DEFAULT_IMAGE_PREVIEWS,
	DEFAULT_GRID_PREFERENCES,
	sameGridPreferences,
	DEFAULT_SHOW_NOTE_PROPERTIES,
	propertyModeFor,
	sameFolderPaths,
	type FolderDisplayMode,
	type LayoutOptions,
	type PropertyOptions,
	type LayoutPreferences,
} from "../settings/model";
import type { GraphControls } from "./controls";
import type {
	GraphScene,
	GraphSelection,
	LayoutAnchorTarget,
	SelectionFitTarget,
} from "./svg-scene";
import type { GraphViewport, LayoutCameraAnchor } from "./viewport";

interface LayoutSelection extends LayoutOptions {
	wrappedFolders: readonly string[];
	snapshot: GraphData;
	preferences: LayoutPreferences;
	visibleCollapsed: readonly string[];
	visibleFolded: readonly string[];
}

interface LayoutCameraIntent {
	camera?: LayoutCameraAnchor;
	refitPins: boolean;
	matches: (options: LayoutOptions) => boolean;
	cameraRevision: number;
}

export function samePreferences(
	a: LayoutPreferences,
	b: LayoutPreferences,
): boolean {
	return (
		a.layoutBalance === b.layoutBalance &&
		a.blockSpacing === b.blockSpacing &&
		a.gridColumns === b.gridColumns
	);
}

/** Schedule layout for one graph and retain its canonical snapshot across slider updates. */
export class LayoutSession {
	collapsedFolders: readonly string[] = [];
	foldedFolders: readonly string[] = [];
	grid = DEFAULT_GRID_PREFERENCES;
	imagePreviews = DEFAULT_IMAGE_PREVIEWS;
	fileSortOrder = DEFAULT_FILE_SORT_ORDER;
	showNoteProperties = DEFAULT_SHOW_NOTE_PROPERTIES;
	notePropertyExceptions: readonly string[] = [];
	private folderPaths = new Set<string>();
	private folderOwners = new Set<string>();
	private hasRootFiles = false;
	private visibleCollapsed: readonly string[] = [];
	private visibleFolded: readonly string[] = [];
	private wrappedFolders: readonly string[] = [];
	private revealedFolders: readonly string[] = [];
	private appliedReveals: readonly string[] = [];
	private readonly dropReveals = new Set<string>();
	private readonly client = new LayoutClient();
	private snapshot?: GraphData;
	private summaries: ReadonlyMap<string, NotePropertySummary> = new Map();
	private workerSnapshot?: GraphData;
	private readonly pathChanges: GraphPathChange[] = [];

	private get hasProperties(): boolean {
		return (
			this.showNoteProperties || this.notePropertyExceptions.length > 0
		);
	}

	/** Changes already published to this view but not yet reflected in its pins. */
	get pendingPathChanges(): readonly GraphPathChange[] {
		return this.pathChanges;
	}

	/** A reused path may already point at a different file while the old scene is visible. */
	isCurrentFile(path: string): boolean {
		const target = { kind: "file" as const, path };
		return remapGraphTarget(target, this.pathChanges) === target;
	}

	private applied?: LayoutSelection;
	private flight?: LayoutSelection & {
		fit: boolean;
		cameraRevision: number;
		settled: Promise<void>;
	};
	status: "busy" | "failed" | "ready" = "ready";
	private disposed = false;
	previewActive = false;
	private previewRunning = false;
	private previewQueued = false;
	private queuedFit = false;
	private queuedSelectionFit?: SelectionFitTarget;
	private fittedPins: GraphEntityTarget[] = [];
	private cameraRevision = 0;
	private layoutAnchor?: LayoutCameraIntent;
	private revealRevision = 0;
	private latestReveal = 0;
	private pendingReveal?: {
		targets: readonly GraphEntityTarget[];
		pan?: ReturnType<GraphViewport["captureSelectionPan"]>;
		destination?: string;
		origin?: GraphEntityTarget;
	};
	private revealHighlight?: {
		selection: GraphSelection;
		window: Window;
		timer: number;
	};
	private previewFrame?: { window: Window; id: number };

	constructor(
		public desired: LayoutPreferences,
		private readonly scene: GraphScene,
		private readonly viewport: GraphViewport,
		private readonly controls: GraphControls,
	) {}

	/** Fit the requested selection after the latest layout settles. */
	fit(target: "graph" | "selection"): void {
		this.cancelPendingCameraFit();
		if (target === "graph") {
			this.viewport.fit();
			return;
		}
		this.queuedSelectionFit = this.scene.selectionFitTarget;
		if (!this.previewQueued && this.status !== "busy") {
			this.flushSelectionFit();
		}
	}

	/** Fitting a split file is a one-off camera action and never creates a pin. */
	private flushSelectionFit(): void {
		const target = this.queuedSelectionFit;
		this.queuedSelectionFit = undefined;
		if (target === "pins") {
			this.fitPinnedSelection();
		} else if (target) {
			const selection = this.scene.visibleSelection([target], false);
			if (selection) {
				this.viewport.fitSelection(selection);
			}
		}
	}

	/** Keep queued pin fits live, but never redirect a pending folder fit to a new selection. */
	selectionChanged(hasPins: boolean, target?: SelectionFitTarget): void {
		this.fittedPins = this.fittedPins.filter((pin) =>
			this.scene.isPinned(pin),
		);
		const pending = this.queuedSelectionFit;
		if (pending === "pins") {
			if (!hasPins) {
				this.queuedSelectionFit = undefined;
			}
		} else if (
			pending &&
			(!target ||
				target === "pins" ||
				pending.kind !== target.kind ||
				pending.path !== target.path)
		) {
			this.queuedSelectionFit = undefined;
		}
	}

	cancelPendingCameraFit(): void {
		this.cameraRevision++;
		this.queuedSelectionFit = undefined;
		this.fittedPins = [];
		this.pendingReveal = undefined;
		this.viewport.panelLayoutTarget = undefined;
	}

	/** Remember the explicit pins even when the fit also reveals a new item. */
	private fitPinnedSelection(additionalTarget?: GraphSelection): boolean {
		if (!this.viewport.fitSelection(additionalTarget, true)) {
			return false;
		}
		this.fittedPins = this.scene.getPinnedTargets();
		return true;
	}

	/** Match exact files, folder pins, and descendants of those folders. */
	private belongsToFittedPin(target: GraphEntityTarget): boolean {
		return this.fittedPins.some((pin) => containsGraphTarget(pin, target));
	}

	private applyLayoutAnchor({
		camera,
		refitPins,
	}: LayoutCameraIntent): boolean {
		if (
			(refitPins && this.fittedPins.length > 0) ||
			(camera && this.belongsToFittedPin(camera.target))
		) {
			return this.fitPinnedSelection();
		}
		if (!camera || !this.viewport.applyLayoutAnchor(camera)) {
			return false;
		}
		this.fittedPins = [];
		return true;
	}

	/** Tie a local camera correction to the options accepted for its command. */
	anchorLayout(
		target: LayoutAnchorTarget | undefined,
		matches: (options: LayoutOptions) => boolean,
		preferPinFit = false,
	): (failed?: boolean) => void {
		if (matches(this)) {
			return () => {};
		}
		const camera = target && this.viewport.captureLayoutAnchor(target);
		const refitPins = preferPinFit && this.fittedPins.length > 0;
		const anchor =
			camera || refitPins
				? {
						camera,
						refitPins,
						matches,
						cameraRevision: this.cameraRevision,
					}
				: undefined;
		this.layoutAnchor = anchor;
		return (failed) => {
			if (
				anchor &&
				this.layoutAnchor === anchor &&
				(failed || !matches(this))
			) {
				this.layoutAnchor = undefined;
			}
		};
	}

	private takeLayoutAnchor(options: LayoutOptions) {
		const anchor = this.layoutAnchor;
		if (anchor?.matches(options)) {
			this.layoutAnchor = undefined;
			return anchor;
		}
		return undefined;
	}

	/** Keep manual camera changes authoritative while a vault edit is still running. */
	captureEntityReveal(
		refresh?: () => void,
		origin?: GraphEntityTarget,
		mode: "fit" | "pan" = "fit",
	): (targets: readonly GraphEntityTarget[], destination?: string) => void {
		const cameraRevision = this.cameraRevision;
		const pan =
			mode === "pan" ? this.viewport.captureSelectionPan() : undefined;
		const request = ++this.revealRevision;
		return (targets, destination) => {
			if (
				!targets.length ||
				this.disposed ||
				cameraRevision !== this.cameraRevision ||
				request < this.latestReveal
			) {
				return;
			}
			this.latestReveal = request;
			this.clearRevealHighlight();
			this.pendingReveal = { targets, origin, pan, destination };
			refresh?.();
			this.flushRevealFit();
		};
	}

	private flushRevealFit(): void {
		const pending = this.pendingReveal;
		if (!pending || this.status === "busy" || this.previewQueued) {
			return;
		}
		this.pendingReveal = undefined;
		const { targets, origin, pan } = pending;
		const svg = this.scene.svg;
		const window = svg.ownerDocument.defaultView;
		if (
			this.status !== "ready" ||
			!window ||
			!svg.isConnected ||
			svg.checkVisibility?.({ visibilityProperty: true }) === false
		) {
			return;
		}
		const selection = pan
			? pan(targets, pending.destination)
			: this.scene.visibleSelection(targets, false);
		if (!selection) {
			return;
		}
		const refitPins =
			(origin && this.belongsToFittedPin(origin)) ||
			targets.some((target) => this.belongsToFittedPin(target));
		if (!pan) {
			const fitted = refitPins
				? this.fitPinnedSelection(selection)
				: this.viewport.fitSelection(selection);
			if (!fitted) {
				return;
			}
		}
		if (!refitPins) {
			this.fittedPins = [];
		}
		this.scene.setRevealHighlight(selection);
		const timer = window.setTimeout(() => {
			if (
				this.revealHighlight?.window === window &&
				this.revealHighlight.timer === timer
			) {
				this.clearRevealHighlight(true);
			}
		}, 1000);
		this.revealHighlight = { selection, window, timer };
	}

	/** Invalidate pending callbacks when this scene leaves its window. */
	cancelTransientReveal(): void {
		this.latestReveal = ++this.revealRevision;
		this.pendingReveal = undefined;
		this.clearRevealHighlight();
	}

	private clearRevealHighlight(fade = false): void {
		const active = this.revealHighlight;
		if (active) {
			active.window.clearTimeout(active.timer);
			this.revealHighlight = undefined;
			this.scene.setRevealHighlight(undefined, fade);
		}
	}

	private get selectionFitReady(): boolean {
		return this.queuedSelectionFit !== undefined && !this.previewQueued;
	}

	/** Display completed draft scenes during a drag, retaining just the newest waiting value. */
	preview(value: LayoutPreferences, options?: Partial<LayoutOptions>): void {
		const optionsChanged = this.selectOptions(options);
		const slidersChanged = !samePreferences(this.desired, value);
		if (
			this.previewActive &&
			!optionsChanged &&
			!slidersChanged &&
			this.status !== "failed"
		) {
			return;
		}
		this.previewActive = true;
		this.setDesired(value);
		this.previewQueued = true;
		this.queuedFit ||= slidersChanged;
		this.schedulePreview();
	}

	private schedulePreview(): void {
		const window = this.scene.svg.ownerDocument.defaultView;
		if (
			!window ||
			!this.previewQueued ||
			this.previewRunning ||
			this.previewFrame ||
			this.disposed
		) {
			return;
		}
		const id = window.requestAnimationFrame(() => {
			this.previewFrame = undefined;
			this.previewQueued = false;
			this.previewRunning = true;
			const fit = this.queuedFit;
			this.queuedFit = false;
			void this.requestLayout(fit, false).finally(() => {
				this.previewRunning = false;
				this.schedulePreview();
			});
		});
		this.previewFrame = { window, id };
	}

	private clearQueuedPreview(): void {
		this.previewQueued = false;
		this.queuedFit = false;
		if (this.previewFrame) {
			this.previewFrame.window.cancelAnimationFrame(this.previewFrame.id);
			this.previewFrame = undefined;
		}
	}

	private setDesired(value: LayoutPreferences): void {
		this.desired = { ...value };
		this.controls.updateSliders(this.desired);
	}

	/** Search and drag gestures reveal folders independently of the saved display mode. */
	private updateVisibleFolders(): boolean {
		const collapsed = this.collapsedFolders.filter((path) =>
			this.folderPaths.has(path),
		);
		const revealed = new Set(this.revealedFolders);
		const folded = this.foldedFolders.filter(
			(path) =>
				this.folderPaths.has(path) &&
				!revealed.has(path) &&
				!this.dropReveals.has(path),
		);
		const foldedChanged = !sameFolderPaths(folded, this.visibleFolded);
		if (foldedChanged) {
			this.wrappedFolders = this.scene.measureFoldedTitles(folded);
		}
		const changed =
			foldedChanged || !sameFolderPaths(collapsed, this.visibleCollapsed);
		this.visibleCollapsed = collapsed;
		this.visibleFolded = folded;
		return changed;
	}

	/** Select the confirmed mode before measuring a snapshot published by the same settings change. */
	private selectProperties({
		showNoteProperties,
		notePropertyExceptions,
	}: PropertyOptions): boolean {
		if (
			this.showNoteProperties === showNoteProperties &&
			sameFolderPaths(this.notePropertyExceptions, notePropertyExceptions)
		) {
			return false;
		}
		this.showNoteProperties = showNoteProperties;
		this.notePropertyExceptions = notePropertyExceptions;
		return true;
	}

	/** Apply saved layout options and report whether they change the visible selection. */
	private selectOptions({
		collapsedFolders = this.collapsedFolders,
		foldedFolders = this.foldedFolders,
		grid = this.grid,
		imagePreviews = this.imagePreviews,
		fileSortOrder = this.fileSortOrder,
		showNoteProperties = this.showNoteProperties,
		notePropertyExceptions = this.notePropertyExceptions,
	}: Partial<LayoutOptions> = {}): boolean {
		const confirmed = this.layoutAnchor?.matches(this);
		const pathsChanged =
			!sameFolderPaths(collapsedFolders, this.collapsedFolders) ||
			!sameFolderPaths(foldedFolders, this.foldedFolders);
		this.collapsedFolders = collapsedFolders;
		this.foldedFolders = foldedFolders;
		const foldersChanged = pathsChanged && this.updateVisibleFolders();
		const gridChanged = !sameGridPreferences(this.grid, grid);
		if (gridChanged) {
			this.grid = grid;
		}
		const sortChanged = this.fileSortOrder !== fileSortOrder;
		const imagesChanged = this.imagePreviews !== imagePreviews;
		const propertiesChanged = this.selectProperties({
			showNoteProperties,
			notePropertyExceptions,
		});
		this.fileSortOrder = fileSortOrder;
		this.imagePreviews = imagePreviews;
		if (confirmed && !this.layoutAnchor?.matches(this)) {
			this.layoutAnchor = undefined;
		}
		if (
			sortChanged ||
			propertiesChanged ||
			(this.hasProperties && (foldersChanged || gridChanged))
		) {
			this.syncWorkerSnapshot();
		}
		const otherOptionsChanged =
			gridChanged || sortChanged || imagesChanged || propertiesChanged;
		return foldersChanged || otherOptionsChanged;
	}

	/** Use the latest snapshot for bulk density changes, even before it is rendered. */
	densityTargets(): { paths: string[]; hasRootFiles: boolean } {
		return {
			paths: [...this.folderPaths],
			hasRootFiles: this.hasRootFiles,
		};
	}

	get searchReveals(): readonly string[] {
		return this.revealedFolders;
	}

	/** A failed reveal must not silently retry on an unrelated vault refresh. */
	restoreAppliedReveals(): void {
		this.revealedFolders = this.appliedReveals;
		if (
			this.updateVisibleFolders() &&
			this.hasProperties &&
			this.summaries.size
		) {
			this.syncWorkerSnapshot();
		}
	}

	/** Temporarily exclude folded ancestors from layout without changing saved options. */
	revealFolders(paths: readonly string[]): Promise<void> {
		this.revealedFolders = paths;
		return this.refreshReveals(this.updateVisibleFolders());
	}

	/** Keep the hovered header still when opening a branch or restoring the first one. */
	async revealForDrop(path?: string): Promise<void> {
		if (this.disposed) {
			return;
		}
		const anchor = path ?? this.dropReveals.values().next().value;
		if (path) {
			this.dropReveals.add(path);
		} else {
			this.dropReveals.clear();
		}
		if (!anchor || !this.updateVisibleFolders()) {
			return;
		}
		const revision = this.cameraRevision;
		const reveal = this.latestReveal;
		const camera = this.viewport.captureLayoutAnchor({
			kind: "folder",
			path: anchor,
		});
		await this.refreshReveals(true);
		if (
			camera &&
			!this.disposed &&
			this.status === "ready" &&
			revision === this.cameraRevision &&
			reveal === this.latestReveal &&
			this.dropReveals.has(anchor) === Boolean(path)
		) {
			this.viewport.applyLayoutAnchor(camera);
		}
	}

	private refreshReveals(foldersChanged: boolean): Promise<void> {
		if (foldersChanged && this.hasProperties && this.summaries.size) {
			this.syncWorkerSnapshot();
		}
		const fit = this.queuedFit || Boolean(this.flight?.fit);
		this.clearQueuedPreview();
		return this.requestLayout(fit, true);
	}

	finish(
		value: LayoutPreferences,
		forceFit = false,
		options?: Partial<LayoutOptions>,
	): Promise<void> {
		this.selectOptions(options);
		const slidersChanged = !samePreferences(this.desired, value);
		const fit =
			forceFit ||
			slidersChanged ||
			this.queuedFit ||
			(this.status === "busy" && this.flight?.fit === true);
		this.previewActive = false;
		this.clearQueuedPreview();
		if (slidersChanged) {
			this.setDesired(value);
		}
		return this.requestLayout(fit, true);
	}

	/** Retain new metadata even when the current file order does not use it. */
	setSnapshot(
		next: GraphData,
		pathChanges: readonly GraphPathChange[],
		summaries: ReadonlyMap<string, NotePropertySummary>,
		recoveredDeadlines: boolean,
		properties?: PropertyOptions,
	): Promise<void> {
		if (this.disposed) {
			return Promise.resolve();
		}
		if (pathChanges.length) {
			this.pathChanges.push(...pathChanges);
			this.invalidateTransientTargets(pathChanges);
		}
		const propertiesChanged =
			properties && this.selectProperties(properties);
		if (
			propertiesChanged ||
			this.snapshot !== next ||
			this.summaries !== summaries
		) {
			this.summaries = summaries;
			if (this.snapshot !== next) {
				this.snapshot = next;
				this.folderPaths = new Set(next.folders);
				this.updateVisibleFolders();
			}
			const previous = this.workerSnapshot;
			this.syncWorkerSnapshot();
			// A late deadline can grow a fitted folder after the toggle's anchor was consumed.
			if (
				recoveredDeadlines &&
				this.hasProperties &&
				previous !== this.workerSnapshot &&
				this.fittedPins.length
			) {
				this.queuedSelectionFit = "pins";
			}
		}
		const fit = this.queuedFit || Boolean(this.flight?.fit);
		this.clearQueuedPreview();
		return this.requestLayout(fit, false);
	}

	/** Forget transient targets as soon as the vault publishes their replacement. */
	private invalidateTransientTargets(
		changes: readonly GraphPathChange[],
	): void {
		const changed = (target: GraphEntityTarget) =>
			remapGraphTarget(target, changes) !== target;
		this.scene.invalidateTargets(changed);
		const pending = this.pendingReveal;
		if (pending) {
			pending.targets = pending.targets.filter(
				(target) => !changed(target),
			);
			if (!pending.targets.length) {
				this.pendingReveal = undefined;
			}
		}
		const active = this.revealHighlight;
		if (active) {
			const keep = (
				paths: ReadonlySet<string>,
				kind: GraphEntityTarget["kind"],
			) => new Set([...paths].filter((path) => !changed({ kind, path })));
			const files = keep(active.selection.files, "file");
			const folders = keep(active.selection.folders, "folder");
			if (!files.size && !folders.size) {
				this.clearRevealHighlight();
			} else if (
				files.size !== active.selection.files.size ||
				folders.size !== active.selection.folders.size
			) {
				active.selection = { files, folders };
				this.scene.setRevealHighlight(active.selection);
			}
		}
	}

	/** Refit after a vault command changes a fitted entity or its subtree. */
	private takePathChanges(): GraphPathChange[] {
		const changes = this.pathChanges.splice(0);
		if (changes.length) {
			// The user may have re-entered the old scene while the worker was busy.
			this.scene.invalidateTargets(
				(target) => remapGraphTarget(target, changes) !== target,
			);
		}
		for (const change of changes) {
			const { target, newPath } = change;
			if (
				this.belongsToFittedPin(target) ||
				this.fittedPins.some((pin) =>
					containsGraphTarget(target, pin),
				) ||
				(newPath !== undefined &&
					this.belongsToFittedPin({ ...target, path: newPath }))
			) {
				this.queuedSelectionFit = "pins";
			}
			this.fittedPins = this.fittedPins.flatMap(
				(pin) => remapGraphTarget(pin, [change]) ?? [],
			);
		}
		return changes;
	}

	/** Repeat per-window measurements without resetting the camera or search. */
	async refreshCardSizes(): Promise<void> {
		if (this.disposed || !this.snapshot) {
			return;
		}
		const wrapped = this.scene.measureFoldedTitles(this.visibleFolded);
		const changed = !sameFolderPaths(wrapped, this.wrappedFolders);
		this.wrappedFolders = wrapped;
		if (this.hasProperties && this.summaries.size) {
			this.syncWorkerSnapshot();
		} else if (!changed) {
			return;
		}
		await this.requestLayout(
			this.queuedFit || Boolean(this.flight?.fit),
			false,
		);
	}

	/** Send the latest snapshot once a change affects the selected layout. */
	private syncWorkerSnapshot(): void {
		let next = this.snapshot;
		if (!next) {
			return;
		}
		if (this.hasProperties && this.summaries.size) {
			// Canonical folder paths put every parent before its descendants.
			const hidden = new Set(this.visibleFolded);
			if (hidden.size) {
				for (const path of next.folders) {
					const slash = path.lastIndexOf("/");
					if (slash > 0 && hidden.has(path.slice(0, slash))) {
						hidden.add(path);
					}
				}
			}
			for (const path of this.visibleCollapsed) {
				hidden.add(path);
			}
			const enabled = propertyModeFor(this);
			for (const path of next.folders) {
				if (!enabled(path)) {
					hidden.add(path);
				}
			}
			if (this.grid.rootCollapsed || !this.showNoteProperties) {
				hidden.add("/");
			}
			next = this.scene.measureCards(next, this.summaries, hidden);
		} else {
			this.scene.cardMeasurer.clear();
		}
		if (
			this.workerSnapshot &&
			sameGraphData(this.workerSnapshot, next, this)
		) {
			return;
		}
		this.workerSnapshot = next;
		this.folderOwners.clear();
		this.hasRootFiles = false;
		for (const { folder } of next.notes) {
			if (folder && folder !== "/") {
				this.folderOwners.add(folder);
			} else {
				this.hasRootFiles = true;
			}
		}
		this.client.setSnapshot(next);
	}

	private matches(selection?: LayoutSelection): boolean {
		return (
			selection !== undefined &&
			selection.snapshot === this.workerSnapshot &&
			selection.imagePreviews === this.imagePreviews &&
			selection.fileSortOrder === this.fileSortOrder &&
			sameGridPreferences(selection.grid, this.grid) &&
			selection.showNoteProperties === this.showNoteProperties &&
			sameFolderPaths(
				selection.notePropertyExceptions,
				this.notePropertyExceptions,
			) &&
			sameFolderPaths(
				selection.visibleCollapsed,
				this.visibleCollapsed,
			) &&
			sameFolderPaths(selection.visibleFolded, this.visibleFolded) &&
			sameFolderPaths(selection.wrappedFolders, this.wrappedFolders) &&
			samePreferences(selection.preferences, this.desired)
		);
	}

	/** Reuse an identical calculation already shown or underway, including across save notifications. */
	private requestLayout(fit: boolean, final: boolean): Promise<void> {
		if (!this.workerSnapshot) {
			return Promise.resolve();
		}
		if (fit && !this.selectionFitReady) {
			this.layoutAnchor = undefined;
			this.viewport.panelLayoutTarget = undefined;
			this.fittedPins = [];
		}
		if (this.matches(this.applied)) {
			this.scene.refreshCards(this.summaries);
			if (this.flight) {
				this.flight = undefined;
				this.client.cancel();
			}
			this.scene.applyPinPathChanges(
				this.takePathChanges(),
				this.snapshot,
			);
			this.takeLayoutAnchor(this);
			this.viewport.resize(fit && !this.selectionFitReady);
			this.setStatus("ready");
			return Promise.resolve();
		}
		if (this.flight && this.matches(this.flight)) {
			if (final) {
				this.client.prioritizePending();
			}
			this.flight.fit ||= fit;
			return this.flight.settled;
		}
		this.setStatus("busy");
		const selection = {
			snapshot: this.workerSnapshot,
			preferences: this.desired,
			collapsedFolders: this.collapsedFolders,
			foldedFolders: this.foldedFolders,
			visibleCollapsed: this.visibleCollapsed,
			visibleFolded: this.visibleFolded,
			wrappedFolders: this.wrappedFolders,
			grid: this.grid,
			imagePreviews: this.imagePreviews,
			fileSortOrder: this.fileSortOrder,
			showNoteProperties: this.showNoteProperties,
			notePropertyExceptions: this.notePropertyExceptions,
			fit,
			cameraRevision: this.cameraRevision,
			settled: Promise.resolve(),
		};
		this.flight = selection;
		selection.settled = this.client
			.layoutSnapshot(
				this.desired.layoutBalance,
				this.desired.blockSpacing,
				final,
				selection.visibleCollapsed,
				selection.imagePreviews,
				selection.fileSortOrder,
				selection.showNoteProperties,
				selection.grid,
				selection.preferences.gridColumns,
				selection.visibleFolded,
				selection.notePropertyExceptions,
				selection.wrappedFolders,
			)
			.then((layout) => {
				if (this.flight !== selection) {
					return;
				}
				this.scene.applyLayout(
					layout,
					this.summaries,
					selection,
					this.takePathChanges(),
					this.snapshot,
				);
				const panelTarget = this.viewport.panelLayoutTarget;
				if (
					panelTarget &&
					!this.scene.layoutAnchorElements(panelTarget)
				) {
					this.viewport.panelLayoutTarget = undefined;
				}
				const anchor = this.takeLayoutAnchor(selection);
				if (
					(selection.fit && !this.selectionFitReady) ||
					(this.layoutAnchor?.camera &&
						!this.scene.layoutAnchorElements(
							this.layoutAnchor.camera.target,
						))
				) {
					this.layoutAnchor = undefined;
				}
				if (
					this.revealHighlight &&
					!this.scene.hasVisibleSelection(
						this.revealHighlight.selection,
					)
				) {
					this.clearRevealHighlight();
				}
				this.applied = selection;
				this.controls.setEmpty(
					layout.folders.length === 0 && layout.notes.length === 0,
				);
				const fitGraph = selection.fit && !this.selectionFitReady;
				const anchored =
					!fitGraph &&
					!this.selectionFitReady &&
					!this.pendingReveal &&
					anchor?.cameraRevision === this.cameraRevision &&
					this.applyLayoutAnchor(anchor);
				if (!anchored) {
					this.viewport.resize(fitGraph);
					if (
						(selection.cameraRevision === this.cameraRevision &&
							(!anchor ||
								anchor.cameraRevision ===
									this.cameraRevision)) ||
						fitGraph
					) {
						this.viewport.revealActiveFocus();
					}
				}
				this.setStatus("ready");
			})
			.catch((error: unknown) => {
				if (this.flight === selection && !isLayoutCancelled(error)) {
					if (this.previewActive && !this.selectionFitReady) {
						this.queuedFit ||= selection.fit;
					}
					this.takeLayoutAnchor(selection);
					this.viewport.resize();
					this.setStatus("failed");
				}
			})
			.finally(() => {
				if (this.flight === selection) {
					this.flight = undefined;
				}
			});
		return selection.settled;
	}

	/** Refresh control labels with committed modes and the current layout status. */
	refreshStatus(): void {
		const folded = new Set(this.foldedFolders);
		const collapsed = new Set(this.collapsedFolders);
		const modes = new Set<FolderDisplayMode>();
		for (const path of this.folderPaths) {
			modes.add(
				folded.has(path)
					? "folded"
					: collapsed.has(path)
						? "compact"
						: "full",
			);
		}
		const allFolded = modes.size === 1 && modes.has("folded");
		if (!allFolded && this.hasRootFiles) {
			modes.add(this.grid.rootCollapsed ? "compact" : "full");
		}
		const { enabled, exceptions } = this.grid;
		const ownerCount = this.folderOwners.size + Number(this.hasRootFiles);
		const overrides = exceptions.filter((path) =>
			this.folderOwners.has(path),
		).length;
		const mixedGrid = overrides > 0 && overrides < ownerCount;
		const gridIcons = overrides > 0 && !mixedGrid ? !enabled : enabled;
		this.controls.setStatus(
			this.status,
			{
				mode:
					modes.size === 1 ? modes.values().next().value : undefined,
				hasFolders: this.folderPaths.size > 0,
				hasFiles: ownerCount > 0,
			},
			mixedGrid ? "mixed" : gridIcons ? "true" : "false",
			gridIcons,
		);
	}

	private setStatus(status: typeof this.status): void {
		this.status = status;
		if (status === "ready") {
			this.appliedReveals = this.revealedFolders;
		}
		this.scene.svg.setAttribute("aria-busy", String(status === "busy"));
		this.refreshStatus();
		if (status !== "busy" && this.selectionFitReady) {
			if (this.pendingReveal?.pan) {
				this.queuedSelectionFit = undefined;
			} else {
				this.flushSelectionFit();
			}
		}
		this.flushRevealFit();
	}

	dispose(): void {
		this.disposed = true;
		this.clearQueuedPreview();
		this.cancelPendingCameraFit();
		this.layoutAnchor = undefined;
		this.clearRevealHighlight();
		this.flight = undefined;
		this.snapshot = undefined;
		this.workerSnapshot = undefined;
		this.pathChanges.length = 0;
		this.applied = undefined;
		this.client.dispose();
	}
}
