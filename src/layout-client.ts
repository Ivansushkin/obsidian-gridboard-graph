import {
	DEFAULT_BLOCK_SPACING,
	DEFAULT_GRID_PREFERENCES,
	DEFAULT_GRID_COLUMNS,
	sameFolderPaths,
	sameGridPreferences,
} from "./settings/model";
import { DEFAULT_FILE_SORT_ORDER } from "./layout/file-sort";
import {
	normalizeGraphData,
	type GraphData,
	type GridLayout,
} from "./layout/model";
import type {
	LayoutWorkerRequest,
	LayoutWorkerResponse,
} from "./layout/protocol";

const workerSource = "__GRIDBOARD_LAYOUT_WORKER_SOURCE__";

interface LayoutRequest extends LayoutWorkerRequest {
	data: GraphData;
	resolve: (layout: GridLayout) => void;
	reject: (error: Error) => void;
}

/** Identify cancellation without relying on an error's originating window. */
export function isLayoutCancelled(error: unknown): boolean {
	return (
		typeof error === "object" &&
		error !== null &&
		"name" in error &&
		error.name === "AbortError"
	);
}

/** Create a cancellation error that also works in detached window documents. */
function cancelled(): Error {
	const error = new Error("Graph layout request was cancelled");
	error.name = "AbortError";
	return error;
}

/** Keep one calculation running and retain only the newest pending snapshot. */
export class LayoutClient {
	private worker?: Worker;
	private workerUrl?: string;
	private active?: LayoutRequest;
	private pending?: LayoutRequest;
	private nextId = 0;
	private revision = 0;
	private sentRevision?: number;
	private snapshot?: GraphData;
	private disposed = false;

	/** Submit raw data from callers that may mutate it as soon as this method returns. */
	layout(
		data: GraphData,
		balance: number,
		blockSpacing = DEFAULT_BLOCK_SPACING,
		collapsedFolders: readonly string[] = [],
		imagePreviews = false,
		fileSortOrder = DEFAULT_FILE_SORT_ORDER,
		showNoteProperties = false,
		grid = DEFAULT_GRID_PREFERENCES,
		gridColumns = DEFAULT_GRID_COLUMNS,
		foldedFolders: readonly string[] = [],
		notePropertyExceptions: readonly string[] = [],
		wrappedFolders: readonly string[] = [],
	): Promise<GridLayout> {
		if (this.disposed) {
			return Promise.reject(cancelled());
		}
		this.setSnapshot(normalizeGraphData(data));
		return this.layoutSnapshot(
			balance,
			blockSpacing,
			false,
			collapsedFolders,
			imagePreviews,
			fileSortOrder,
			showNoteProperties,
			grid,
			gridColumns,
			foldedFolders,
			notePropertyExceptions,
			wrappedFolders,
		);
	}

	/** Adopt a canonical snapshot that its caller will no longer mutate. */
	setSnapshot(data: GraphData): void {
		if (!this.disposed && this.snapshot !== data) {
			this.snapshot = data;
			this.revision++;
		}
	}

	/** Queue preferences for the current snapshot. Final requests may preempt obsolete packing. */
	layoutSnapshot(
		balance: number,
		blockSpacing: number,
		final = false,
		collapsedFolders: readonly string[] = [],
		imagePreviews = false,
		fileSortOrder = DEFAULT_FILE_SORT_ORDER,
		showNoteProperties = false,
		grid = DEFAULT_GRID_PREFERENCES,
		gridColumns = DEFAULT_GRID_COLUMNS,
		foldedFolders: readonly string[] = [],
		notePropertyExceptions: readonly string[] = [],
		wrappedFolders: readonly string[] = [],
	): Promise<GridLayout> {
		if (this.disposed) {
			return Promise.reject(cancelled());
		}
		const data = this.snapshot;
		if (!data) {
			return Promise.reject(new Error("Missing graph snapshot"));
		}
		return new Promise((resolve, reject) => {
			const request = {
				id: ++this.nextId,
				revision: this.revision,
				data,
				balance,
				blockSpacing,
				gridColumns,
				collapsedFolders: [...collapsedFolders],
				foldedFolders: [...foldedFolders],
				notePropertyExceptions: [...notePropertyExceptions],
				wrappedFolders: [...wrappedFolders],
				grid: { ...grid, exceptions: [...grid.exceptions] },
				imagePreviews,
				fileSortOrder,
				showNoteProperties,
				resolve,
				reject,
			};
			if (!this.active) {
				this.start(request);
				return;
			}
			this.active.reject(cancelled());
			this.pending?.reject(cancelled());
			this.pending = request;
			if (final) {
				this.prioritizePending();
			}
		});
	}

	/** Commit the queued request immediately when the running dense calculation cannot help it. */
	prioritizePending(): void {
		const { active, pending } = this;
		if (!active || !pending || Math.abs(active.balance) === 100) {
			return;
		}
		const canReuseBank =
			active.revision === pending.revision &&
			active.blockSpacing === pending.blockSpacing &&
			active.gridColumns === pending.gridColumns &&
			active.imagePreviews === pending.imagePreviews &&
			active.showNoteProperties === pending.showNoteProperties &&
			sameFolderPaths(
				active.notePropertyExceptions,
				pending.notePropertyExceptions,
			) &&
			sameGridPreferences(active.grid, pending.grid) &&
			sameFolderPaths(
				active.collapsedFolders,
				pending.collapsedFolders,
			) &&
			sameFolderPaths(active.foldedFolders, pending.foldedFolders) &&
			sameFolderPaths(active.wrappedFolders, pending.wrappedFolders) &&
			Math.abs(pending.balance) !== 100;
		if (!canReuseBank) {
			this.closeWorker();
			this.advance();
		}
	}

	/** Stop unnecessary work when the desired scene is already displayed, retaining an idle bank. */
	cancel(): void {
		if (this.active) {
			this.stop();
		}
	}

	/** Cancel outstanding requests and release this graph's worker resources. */
	dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		this.snapshot = undefined;
		this.stop();
	}

	private stop(): void {
		this.active?.reject(cancelled());
		this.pending?.reject(cancelled());
		this.active = undefined;
		this.pending = undefined;
		this.closeWorker();
	}

	private start(request: LayoutRequest): void {
		this.active = request;
		try {
			if (!this.worker) {
				this.workerUrl = URL.createObjectURL(
					new Blob([workerSource], { type: "text/javascript" }),
				);
				this.worker = new Worker(this.workerUrl);
				this.worker.onmessage = (
					event: MessageEvent<LayoutWorkerResponse>,
				) => {
					this.receive(event.data);
				};
				this.worker.onerror = (event) => {
					event.preventDefault();
					this.fail();
				};
				this.worker.onmessageerror = () => this.fail();
			}
			const message: LayoutWorkerRequest = {
				id: request.id,
				revision: request.revision,
				balance: request.balance,
				blockSpacing: request.blockSpacing,
				gridColumns: request.gridColumns,
				collapsedFolders: request.collapsedFolders,
				foldedFolders: request.foldedFolders,
				grid: request.grid,
				imagePreviews: request.imagePreviews,
				fileSortOrder: request.fileSortOrder,
				showNoteProperties: request.showNoteProperties,
				notePropertyExceptions: request.notePropertyExceptions,
				wrappedFolders: request.wrappedFolders,
			};
			if (request.revision !== this.sentRevision) {
				message.data = request.data;
			}
			this.sentRevision = request.revision;
			this.worker.postMessage(message);
		} catch {
			this.fail();
		}
	}

	private receive(response: LayoutWorkerResponse): void {
		if (!this.active || response?.id !== this.active.id) {
			return;
		}
		if ("layout" in response && response.layout) {
			this.active.resolve(response.layout);
		} else {
			this.active.reject(new Error("Could not calculate graph layout"));
		}
		this.advance();
	}

	private fail(): void {
		this.active?.reject(new Error("Could not calculate graph layout"));
		this.closeWorker();
		this.advance();
	}

	private advance(): void {
		this.active = undefined;
		const pending = this.pending;
		this.pending = undefined;
		if (pending) {
			this.start(pending);
		}
	}

	private closeWorker(): void {
		this.sentRevision = undefined;
		if (this.worker) {
			this.worker.onmessage = null;
			this.worker.onerror = null;
			this.worker.onmessageerror = null;
			this.worker.terminate();
			this.worker = undefined;
		}
		if (this.workerUrl) {
			URL.revokeObjectURL(this.workerUrl);
			this.workerUrl = undefined;
		}
	}
}
