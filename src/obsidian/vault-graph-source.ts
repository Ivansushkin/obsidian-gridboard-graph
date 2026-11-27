import {
	debounce,
	TFile,
	TFolder,
	type App,
	type TAbstractFile,
} from "obsidian";
import { getFileType } from "../file-types";
import {
	normalizeGraphData,
	sameGraphData,
	type GraphData,
} from "../layout/model";

type GraphListener = (data: GraphData) => void;
type ImageListener = (path: string) => void;

/** Share one metadata snapshot and debounce across every open graph in a vault. */
export class VaultGraphSource {
	private readonly listeners = new Map<GraphListener, ImageListener>();
	private readonly imageUrlEpoch = Date.now();
	private imageRevisions = new WeakMap<TFile, number>();
	private nextImageRevision = 0;
	private snapshot?: GraphData;
	private stop?: () => void;

	constructor(private readonly app: App) {}

	/** Deliver the current snapshot immediately and stop observing after the last view closes. */
	subscribe(
		listener: GraphListener,
		imageChanged: ImageListener,
	): () => void {
		this.listeners.set(listener, imageChanged);
		if (!this.stop) {
			const { vault, metadataCache } = this.app;
			const pendingPaths = new Set<string>();
			const refresh = debounce(
				() => {
					const next = this.collect();
					if (!this.snapshot || !sameGraphData(this.snapshot, next)) {
						this.snapshot = next;
					}
					if (pendingPaths.size) {
						const paths = [...pendingPaths];
						pendingPaths.clear();
						this.refreshImages(paths);
					}
					for (const subscriber of this.listeners.keys()) {
						subscriber(this.snapshot);
					}
				},
				200,
				true,
			);
			const refreshPath = (
				file: TAbstractFile,
				previousPath?: string,
			) => {
				pendingPaths.add(file.path);
				if (previousPath !== undefined) {
					pendingPaths.add(previousPath);
				}
				refresh();
			};
			const resolved = metadataCache.on("resolved", refresh);
			const refs = [
				vault.on("create", refreshPath),
				vault.on("delete", refreshPath),
				vault.on("rename", refreshPath),
				vault.on("modify", (file) => {
					this.refreshImage(file);
					refresh();
				}),
			];
			this.stop = () => {
				refresh.cancel();
				metadataCache.offref(resolved);
				for (const ref of refs) {
					vault.offref(ref);
				}
			};
		}
		this.snapshot ??= this.collect();
		listener(this.snapshot);
		return () => {
			this.listeners.delete(listener);
			if (!this.listeners.size) {
				this.dispose();
			}
		};
	}

	/** Reuse an image URL across views until the vault reports a change. */
	getImageResource(path: string): string | undefined {
		const { vault } = this.app;
		const file = vault.getFileByPath(path);
		if (!file) {
			return;
		}
		let revision = this.imageRevisions.get(file);
		if (revision === undefined) {
			revision = ++this.nextImageRevision;
			this.imageRevisions.set(file, revision);
		}
		const url = new URL(vault.getResourcePath(file));
		url.searchParams.set("gridboard-mtime", String(file.stat.mtime));
		url.searchParams.set(
			"gridboard-revision",
			`${this.imageUrlEpoch}-${revision}`,
		);
		return url.href;
	}

	/** Resolve final paths and walk each affected folder once per event batch. */
	private refreshImages(paths: readonly string[]): void {
		const changed = new Set<TAbstractFile>();
		for (const path of paths) {
			const entry = this.app.vault.getAbstractFileByPath(path);
			if (entry) {
				changed.add(entry);
			}
		}
		for (const entry of changed) {
			if (entry instanceof TFolder) {
				for (const child of entry.children) {
					changed.add(child);
				}
			} else {
				this.refreshImage(entry);
			}
		}
	}

	/** Invalidate the browser cache even when the file keeps the same mtime. */
	private refreshImage(file: TAbstractFile): void {
		if (!(file instanceof TFile) || getFileType(file.path).id !== "image") {
			return;
		}
		this.imageRevisions.set(file, ++this.nextImageRevision);
		for (const notify of this.listeners.values()) {
			notify(file.path);
		}
	}

	dispose(): void {
		this.stop?.();
		this.stop = undefined;
		this.snapshot = undefined;
		this.imageRevisions = new WeakMap();
		this.listeners.clear();
	}

	private collect(): GraphData {
		const { vault, metadataCache } = this.app;
		const files = vault.getFiles();
		const siblingIndexes = new Map<string, number>();
		for (const folder of new Set(files.map((file) => file.parent))) {
			folder?.children?.forEach((child, index) => {
				siblingIndexes.set(child.path, index);
			});
		}
		return normalizeGraphData({
			folders: vault.getAllFolders(false).map((folder) => folder.path),
			notes: files.map((file) => ({
				id: file.path,
				basename: file.basename,
				mtime: file.stat?.mtime,
				ctime: file.stat?.ctime,
				siblingIndex: siblingIndexes.get(file.path),
				label:
					file.extension.toLowerCase() === "md"
						? file.basename
						: file.name,
				folder:
					file.parent?.path === "/" ? "" : (file.parent?.path ?? ""),
			})),
			links: Object.entries(metadataCache.resolvedLinks).flatMap(
				([source, targets]) =>
					Object.keys(targets).map((target) => ({ source, target })),
			),
		});
	}
}
