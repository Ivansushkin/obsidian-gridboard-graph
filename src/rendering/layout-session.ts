import { sameGraphData, type GraphData } from "../layout/model";
import {
	DEFAULT_FILE_SORT_ORDER,
	type FileSortOrder,
} from "../layout/file-sort";
import { LayoutClient, isLayoutCancelled } from "../layout-client";
import {
	sameFolderPaths,
	type LayoutOptions,
	type LayoutPreferences,
} from "../settings/model";
import type { GraphControls } from "./controls";
import type { GraphScene } from "./svg-scene";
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
		a.layoutBalance === b.layoutBalance && a.blockSpacing === b.blockSpacing
	);
}

/** Schedule layout for one graph and retain its canonical snapshot across slider updates. */
export class LayoutSession {
	collapsedFolders: readonly string[] = [];
	imagePreviews = false;
	fileSortOrder = DEFAULT_FILE_SORT_ORDER;
	private folderOwners = new Set<string>();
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
	private previewFrame?: { window: Window; id: number };

	constructor(
		public desired: LayoutPreferences,
		private readonly scene: GraphScene,
		private readonly viewport: GraphViewport,
		private readonly controls: GraphControls,
	) {}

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

	private selectFileSortOrder(order: FileSortOrder): boolean {
		if (order === this.fileSortOrder) {
			return false;
		}
		this.fileSortOrder = order;
		this.syncWorkerSnapshot();
		return true;
	}

	/** Apply saved layout options and report whether they change the visible selection. */
	private selectOptions({
		collapsedFolders = this.collapsedFolders,
		imagePreviews = this.imagePreviews,
		fileSortOrder = this.fileSortOrder,
	}: Partial<LayoutOptions> = {}): boolean {
		const foldersChanged = this.selectFolders(collapsedFolders);
		const sortChanged = this.selectFileSortOrder(fileSortOrder);
		const imagesChanged = this.imagePreviews !== imagePreviews;
		this.imagePreviews = imagePreviews;
		return foldersChanged || sortChanged || imagesChanged;
	}

	/** Include every direct file owner in the current snapshot, even during a search. */
	foldersWithFiles(): string[] {
		return [...this.folderOwners];
	}

	finish(
		value: LayoutPreferences,
		forceFit = false,
		options?: Partial<LayoutOptions>,
	): Promise<void> {
		this.selectOptions(options);
		const fit =
			forceFit ||
			!samePreferences(this.desired, value) ||
			this.previewActive;
		this.previewActive = false;
		this.clearQueuedPreview();
		if (fit) {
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
				sameGraphData(this.workerSnapshot, next, this.fileSortOrder))
		) {
			return;
		}
		this.workerSnapshot = next;
		this.folderOwners.clear();
		for (const note of next.notes) {
			if (note.folder && note.folder !== "/") {
				this.folderOwners.add(note.folder);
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
			this.setStatus("ready");
			this.viewport.resize(fit);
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
			imagePreviews: this.imagePreviews,
			fileSortOrder: this.fileSortOrder,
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
			)
			.then((layout) => {
				if (this.flight !== selection) {
					return;
				}
				this.scene.applyLayout(layout);
				this.applied = selection;
				this.controls.setEmpty(
					layout.folders.length === 0 && layout.notes.length === 0,
				);
				this.viewport.layoutApplied(selection.fit);
				this.viewport.revealActiveFocus();
				this.setStatus("ready");
			})
			.catch((error: unknown) => {
				if (this.flight === selection && !isLayoutCancelled(error)) {
					this.viewport.layoutFailed(selection.collapsedFolders);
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
		this.controls.setStatus(this.scene.layout, status);
	}

	dispose(): void {
		this.disposed = true;
		this.clearQueuedPreview();
		this.flight = undefined;
		this.snapshot = undefined;
		this.workerSnapshot = undefined;
		this.applied = undefined;
		this.client.dispose();
	}
}
