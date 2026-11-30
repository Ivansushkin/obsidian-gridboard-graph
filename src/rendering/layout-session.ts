import { sameGraphData, type GraphData } from "../layout/model";
import { DEFAULT_FILE_SORT_ORDER } from "../layout/file-sort";
import { LayoutClient, isLayoutCancelled } from "../layout-client";
import {
	DEFAULT_IMAGE_PREVIEWS,
	DEFAULT_GRID_PREFERENCES,
	sameGridPreferences,
	DEFAULT_SHOW_NOTE_PROPERTIES,
	sameFolderPaths,
	type LayoutOptions,
	type LayoutPreferences,
} from "../settings/model";
import type { GraphControls } from "./controls";
import type { GraphEntityTarget, GraphScene } from "./svg-scene";
import type { GraphViewport } from "./viewport";

interface LayoutSelection extends LayoutOptions {
	snapshot: GraphData;
	preferences: LayoutPreferences;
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
	grid = DEFAULT_GRID_PREFERENCES;
	imagePreviews = DEFAULT_IMAGE_PREVIEWS;
	fileSortOrder = DEFAULT_FILE_SORT_ORDER;
	showNoteProperties = DEFAULT_SHOW_NOTE_PROPERTIES;
	private folderOwners = new Set<string>();
	private hasRootFiles = false;
	private visibleCollapsed: readonly string[] = [];
	private readonly client = new LayoutClient();
	private snapshot?: GraphData;
	private workerSnapshot?: GraphData;
	private applied?: LayoutSelection;
	private flight?: LayoutSelection & { fit: boolean; settled: Promise<void> };
	status: "busy" | "failed" | "ready" = "ready";
	private disposed = false;
	previewActive = false;
	private previewRunning = false;
	private previewQueued = false;
	private queuedFit = false;
	private queuedPinFit = false;
	private cameraRevision = 0;
	private creationRevision = 0;
	private latestCreation = 0;
	private pendingCreation?: GraphEntityTarget;
	private creationHighlight?: {
		target: GraphEntityTarget;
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
			this.viewport.fitSelection();
		}
	}

	cancelPendingPinFit(): void {
		this.queuedPinFit = false;
	}

	cancelPendingCameraFit(): void {
		this.cameraRevision++;
		this.cancelPendingPinFit();
		this.pendingCreation = undefined;
	}

	/** Keep manual camera changes authoritative while a creation is still running. */
	captureCreationReveal(
		refresh?: () => void,
	): (target: GraphEntityTarget) => void {
		const cameraRevision = this.cameraRevision;
		const request = ++this.creationRevision;
		return (target) => {
			if (
				this.disposed ||
				cameraRevision !== this.cameraRevision ||
				request < this.latestCreation
			) {
				return;
			}
			this.latestCreation = request;
			refresh?.();
			this.clearCreationHighlight();
			this.pendingCreation = target;
			this.flushCreationFit();
		};
	}

	private flushCreationFit(): void {
		const target = this.pendingCreation;
		if (!target || this.status === "busy" || this.previewQueued) {
			return;
		}
		this.pendingCreation = undefined;
		const svg = this.scene.svg;
		const window = svg.ownerDocument.defaultView;
		if (
			this.status !== "ready" ||
			!window ||
			!svg.isConnected ||
			svg.checkVisibility?.({ visibilityProperty: true }) === false ||
			!this.viewport.fitSelection(target)
		) {
			return;
		}
		this.scene.setCreationHighlight(target);
		const timer = window.setTimeout(
			() => this.clearCreationHighlight(true),
			1000,
		);
		const visibility = new window.ResizeObserver(([entry]) => {
			if (
				!entry ||
				entry.contentRect.width <= 0 ||
				entry.contentRect.height <= 0
			) {
				this.clearCreationHighlight();
			}
		});
		visibility.observe(svg);
		this.creationHighlight = { target, window, timer, visibility };
	}

	private clearCreationHighlight(fade = false): void {
		const active = this.creationHighlight;
		if (active) {
			active.window.clearTimeout(active.timer);
			active.visibility.disconnect();
			this.creationHighlight = undefined;
			this.scene.setCreationHighlight(undefined, fade);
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
		this.desired = { ...value };
		this.controls.updateSliders(this.desired);
	}

	/** Keep equivalent settings notifications on the same layout selection. */
	private selectFolders(paths: readonly string[]): boolean {
		if (sameFolderPaths(paths, this.collapsedFolders)) {
			return false;
		}
		this.viewport.foldersChanged(this.collapsedFolders, paths);
		this.collapsedFolders = paths;
		return this.updateVisibleCollapsed();
	}

	/** Other vaults can share preferences for paths that have no geometry here. */
	private updateVisibleCollapsed(): boolean {
		const visible = this.collapsedFolders.filter((path) =>
			this.folderOwners.has(path),
		);
		if (sameFolderPaths(visible, this.visibleCollapsed)) {
			return false;
		}
		this.visibleCollapsed = visible;
		return true;
	}

	/** Apply saved layout options and report whether they change the visible selection. */
	private selectOptions({
		collapsedFolders = this.collapsedFolders,
		grid = this.grid,
		imagePreviews = this.imagePreviews,
		fileSortOrder = this.fileSortOrder,
		showNoteProperties = this.showNoteProperties,
	}: Partial<LayoutOptions> = {}): boolean {
		const foldersChanged = this.selectFolders(collapsedFolders);
		const gridChanged = !sameGridPreferences(this.grid, grid);
		if (gridChanged) {
			this.viewport.gridChanged(this.grid, grid);
			this.grid = grid;
		}
		const sortChanged = this.fileSortOrder !== fileSortOrder;
		const imagesChanged = this.imagePreviews !== imagePreviews;
		const propertiesChanged =
			this.showNoteProperties !== showNoteProperties;
		this.fileSortOrder = fileSortOrder;
		this.imagePreviews = imagePreviews;
		this.showNoteProperties = showNoteProperties;
		if (sortChanged || propertiesChanged) {
			this.syncWorkerSnapshot();
		}
		return (
			foldersChanged ||
			gridChanged ||
			sortChanged ||
			imagesChanged ||
			propertiesChanged
		);
	}

	/** Use the latest snapshot for bulk density changes, even before it is rendered. */
	densityTargets(): { paths: string[]; hasRootFiles: boolean } {
		return {
			paths: [...this.folderOwners],
			hasRootFiles: this.hasRootFiles,
		};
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
	setSnapshot(next: GraphData): Promise<void> {
		if (this.disposed) {
			return Promise.resolve();
		}
		if (this.snapshot !== next) {
			this.snapshot = next;
			this.syncWorkerSnapshot();
		}
		const fit = this.queuedFit || Boolean(this.flight?.fit);
		this.clearQueuedPreview();
		return this.requestLayout(fit, false);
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
		this.folderOwners.clear();
		this.hasRootFiles = false;
		for (const note of next.notes) {
			if (note.folder && note.folder !== "/") {
				this.folderOwners.add(note.folder);
			} else {
				this.hasRootFiles = true;
			}
		}
		this.updateVisibleCollapsed();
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
				selection.collapsedFolders,
				this.visibleCollapsed,
			) &&
			samePreferences(selection.preferences, this.desired)
		);
	}

	/** Reuse an identical calculation already shown or underway, including across save notifications. */
	private requestLayout(fit: boolean, final: boolean): Promise<void> {
		if (!this.workerSnapshot) {
			return Promise.resolve();
		}
		if (this.matches(this.applied)) {
			if (this.flight) {
				this.flight = undefined;
				this.client.cancel();
			}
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
			collapsedFolders: this.visibleCollapsed,
			grid: this.grid,
			imagePreviews: this.imagePreviews,
			fileSortOrder: this.fileSortOrder,
			showNoteProperties: this.showNoteProperties,
			fit,
			settled: Promise.resolve(),
		};
		this.flight = selection;
		selection.settled = this.client
			.layoutSnapshot(
				this.desired.layoutBalance,
				this.desired.blockSpacing,
				final,
				selection.collapsedFolders,
				selection.imagePreviews,
				selection.fileSortOrder,
				selection.showNoteProperties,
				selection.grid,
				selection.preferences.gridColumns,
			)
			.then((layout) => {
				if (this.flight !== selection) {
					return;
				}
				this.scene.applyLayout(layout);
				if (
					this.creationHighlight &&
					!this.scene.getSelectionBounds(
						this.creationHighlight.target,
					)
				) {
					this.clearCreationHighlight();
				}
				this.applied = selection;
				this.controls.setEmpty(
					layout.folders.length === 0 && layout.notes.length === 0,
				);
				this.viewport.layoutApplied(selection.fit && !this.pinFitReady);
				this.viewport.revealActiveFocus();
				this.setStatus("ready");
			})
			.catch((error: unknown) => {
				if (this.flight === selection && !isLayoutCancelled(error)) {
					if (this.previewActive && !this.pinFitReady) {
						this.queuedFit ||= selection.fit;
					}
					this.viewport.layoutFailed(
						selection.collapsedFolders,
						selection.grid,
					);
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

	private setStatus(status: typeof this.status): void {
		this.status = status;
		this.scene.svg.setAttribute("aria-busy", String(status === "busy"));
		this.controls.setStatus(this.scene.layout, status, this.grid);
		if (status !== "busy" && this.pinFitReady) {
			this.cancelPendingPinFit();
			this.viewport.fitSelection();
		}
		this.flushCreationFit();
	}

	dispose(): void {
		this.disposed = true;
		this.clearQueuedPreview();
		this.cancelPendingCameraFit();
		this.clearCreationHighlight();
		this.flight = undefined;
		this.snapshot = undefined;
		this.workerSnapshot = undefined;
		this.applied = undefined;
		this.client.dispose();
	}
}
