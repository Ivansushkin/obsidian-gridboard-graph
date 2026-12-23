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
	sameFolderPaths,
	type FolderDisplayMode,
	type LayoutOptions,
	type LayoutPreferences,
} from "../settings/model";
import type { GraphControls } from "./controls";
import type {
	GraphScene,
	GraphSelection,
	LayoutAnchorTarget,
} from "./svg-scene";
import type { GraphViewport, LayoutCameraAnchor } from "./viewport";

interface LayoutSelection extends LayoutOptions {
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
	private folderPaths = new Set<string>();
	private folderOwners = new Set<string>();
	private hasRootFiles = false;
	private visibleCollapsed: readonly string[] = [];
	private visibleFolded: readonly string[] = [];
	private revealedFolders = new Set<string>();
	private readonly dropReveals = new Set<string>();
	private readonly client = new LayoutClient();
	private snapshot?: GraphData;
	private workerSnapshot?: GraphData;
	private readonly pathChanges: GraphPathChange[] = [];

	/** Changes already published to this view but not yet reflected in its pins. */
	get pendingPathChanges(): readonly GraphPathChange[] {
		return this.pathChanges;
	}

	private applied?: LayoutSelection;
	private flight?: LayoutSelection & {
		fit: boolean;
		cameraRevision: number;
		settled: Promise<void>;
	};
	status: "busy" | "failed" | "ready" = "ready";
	/** Track layout inputs that can reorder results outside a search reveal. */
	searchOrderRevision = 0;
	private disposed = false;
	previewActive = false;
	private previewRunning = false;
	private previewQueued = false;
	private queuedFit = false;
	private queuedPinFit = false;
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
		visibility: ResizeObserver;
	};
	private previewFrame?: { window: Window; id: number };

	constructor(
		public desired: LayoutPreferences,
		private readonly scene: GraphScene,
		private readonly viewport: GraphViewport,
		private readonly controls: GraphControls,
	) {}

	/** Fit pins once the current layout settles, giving explicit toolbar actions priority. */
	fit(target: "graph" | "pins"): void {
		this.cancelPendingCameraFit();
		if (target === "graph") {
			this.viewport.fit();
			return;
		}
		this.queuedPinFit = this.previewQueued || this.status === "busy";
		if (!this.queuedPinFit) {
			this.fitPinnedSelection();
		}
	}

	pinsChanged(hasPins: boolean): void {
		this.fittedPins = this.fittedPins.filter((target) =>
			this.scene.isPinned(target),
		);
		if (!hasPins) {
			this.queuedPinFit = false;
		}
	}

	cancelPendingCameraFit(): void {
		this.cameraRevision++;
		this.queuedPinFit = false;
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
		const timer = window.setTimeout(
			() => this.clearRevealHighlight(true),
			1000,
		);
		const visibility = new window.ResizeObserver(([entry]) => {
			if (
				!entry ||
				entry.contentRect.width <= 0 ||
				entry.contentRect.height <= 0
			) {
				this.clearRevealHighlight();
			}
		});
		visibility.observe(svg);
		this.revealHighlight = { selection, window, timer, visibility };
	}

	private clearRevealHighlight(fade = false): void {
		const active = this.revealHighlight;
		if (active) {
			active.window.clearTimeout(active.timer);
			active.visibility.disconnect();
			this.revealHighlight = undefined;
			this.scene.setRevealHighlight(undefined, fade);
		}
	}

	private get pinFitReady(): boolean {
		return this.queuedPinFit && !this.previewQueued;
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
		if (!samePreferences(this.desired, value)) {
			this.searchOrderRevision++;
		}
		this.desired = { ...value };
		this.controls.updateSliders(this.desired);
	}

	/** Search and drag gestures reveal folders independently of the saved display mode. */
	private updateVisibleFolders(): boolean {
		const collapsed = this.collapsedFolders.filter((path) =>
			this.folderPaths.has(path),
		);
		const folded = this.foldedFolders.filter(
			(path) =>
				this.folderPaths.has(path) &&
				!this.revealedFolders.has(path) &&
				!this.dropReveals.has(path),
		);
		const changed =
			!sameFolderPaths(collapsed, this.visibleCollapsed) ||
			!sameFolderPaths(folded, this.visibleFolded);
		this.visibleCollapsed = collapsed;
		this.visibleFolded = folded;
		return changed;
	}

	/** Apply saved layout options and report whether they change the visible selection. */
	private selectOptions({
		collapsedFolders = this.collapsedFolders,
		foldedFolders = this.foldedFolders,
		grid = this.grid,
		imagePreviews = this.imagePreviews,
		fileSortOrder = this.fileSortOrder,
		showNoteProperties = this.showNoteProperties,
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
		const propertiesChanged =
			this.showNoteProperties !== showNoteProperties;
		this.fileSortOrder = fileSortOrder;
		this.imagePreviews = imagePreviews;
		this.showNoteProperties = showNoteProperties;
		if (confirmed && !this.layoutAnchor?.matches(this)) {
			this.layoutAnchor = undefined;
		}
		if (sortChanged || propertiesChanged) {
			this.syncWorkerSnapshot();
		}
		const otherOptionsChanged =
			gridChanged || sortChanged || imagesChanged || propertiesChanged;
		if (pathsChanged || otherOptionsChanged) {
			this.searchOrderRevision++;
		}
		return foldersChanged || otherOptionsChanged;
	}

	/** Use the latest snapshot for bulk density changes, even before it is rendered. */
	densityTargets(): { paths: string[]; hasRootFiles: boolean } {
		return {
			paths: [...this.folderPaths],
			hasRootFiles: this.hasRootFiles,
		};
	}

	/** Temporarily exclude folded ancestors from layout without changing saved options. */
	revealFolders(paths: readonly string[]): Promise<void> {
		this.revealedFolders = new Set(paths);
		this.updateVisibleFolders();
		return this.refreshReveals();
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
		await this.refreshReveals();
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

	private refreshReveals(): Promise<void> {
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
	): Promise<void> {
		if (this.disposed) {
			return Promise.resolve();
		}
		this.pathChanges.push(...pathChanges);
		if (this.snapshot !== next) {
			this.snapshot = next;
			this.syncWorkerSnapshot();
		}
		const fit = this.queuedFit || Boolean(this.flight?.fit);
		this.clearQueuedPreview();
		return this.requestLayout(fit, false);
	}

	/** Refit after a vault command changes a fitted entity or its subtree. */
	private takePathChanges(): GraphPathChange[] {
		const changes = this.pathChanges.splice(0);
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
				this.queuedPinFit = true;
			}
			this.fittedPins = this.fittedPins.flatMap(
				(pin) => remapGraphTarget(pin, [change]) ?? [],
			);
		}
		return changes;
	}

	/** Send the latest snapshot once a change affects the selected layout. */
	private syncWorkerSnapshot(): void {
		const next = this.snapshot;
		if (
			!next ||
			(this.workerSnapshot &&
				sameGraphData(
					this.workerSnapshot,
					next,
					this.fileSortOrder,
					this.showNoteProperties,
				))
		) {
			return;
		}
		this.workerSnapshot = next;
		this.searchOrderRevision++;
		this.folderPaths = new Set(next.folders);
		this.folderOwners.clear();
		this.hasRootFiles = false;
		for (const { folder } of next.notes) {
			if (folder && folder !== "/") {
				this.folderOwners.add(folder);
			} else {
				this.hasRootFiles = true;
			}
		}
		this.updateVisibleFolders();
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
				selection.visibleCollapsed,
				this.visibleCollapsed,
			) &&
			sameFolderPaths(selection.visibleFolded, this.visibleFolded) &&
			samePreferences(selection.preferences, this.desired)
		);
	}

	/** Reuse an identical calculation already shown or underway, including across save notifications. */
	private requestLayout(fit: boolean, final: boolean): Promise<void> {
		if (!this.workerSnapshot) {
			return Promise.resolve();
		}
		if (fit && !this.pinFitReady) {
			this.layoutAnchor = undefined;
			this.viewport.panelLayoutTarget = undefined;
			this.fittedPins = [];
		}
		if (this.matches(this.applied)) {
			if (this.flight) {
				this.flight = undefined;
				this.client.cancel();
			}
			this.scene.applyPinPathChanges(
				this.takePathChanges(),
				this.snapshot,
			);
			this.takeLayoutAnchor(this);
			this.viewport.resize(fit && !this.pinFitReady);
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
			grid: this.grid,
			imagePreviews: this.imagePreviews,
			fileSortOrder: this.fileSortOrder,
			showNoteProperties: this.showNoteProperties,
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
			)
			.then((layout) => {
				if (this.flight !== selection) {
					return;
				}
				this.scene.applyLayout(
					layout,
					selection.imagePreviews,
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
					(selection.fit && !this.pinFitReady) ||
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
				const fitGraph = selection.fit && !this.pinFitReady;
				const anchored =
					!fitGraph &&
					!this.pinFitReady &&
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
					if (this.previewActive && !this.pinFitReady) {
						this.queuedFit ||= selection.fit;
					}
					this.takeLayoutAnchor(selection);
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
		this.scene.svg.setAttribute("aria-busy", String(status === "busy"));
		this.refreshStatus();
		if (status !== "busy" && this.pinFitReady) {
			this.queuedPinFit = false;
			if (!this.pendingReveal?.pan) {
				this.fitPinnedSelection();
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
