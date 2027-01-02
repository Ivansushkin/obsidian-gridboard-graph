import type { App, TAbstractFile, TFolder } from "obsidian";
import type { Translate } from "../i18n";
import {
	containsGraphTarget,
	remapGraphTarget,
	type GraphEntityTarget,
	type GraphPathChange,
} from "../layout/model";
import type { MoveSelection } from "../layout/move-selection";
import {
	childPath,
	ChildNames,
	nameKey,
	queueOperation,
} from "./folder-operations";
import { captureSources, collectTree, type ImportNode } from "./import-tree";
import { ImportReport, TransferNotices } from "./transfer-report";

interface MoveSource extends GraphEntityTarget {
	item: TAbstractFile;
	name: string;
	current: () => boolean;
}

interface Destination {
	path: string;
	folder: TFolder;
	current: () => boolean;
}

/** Own a dropped operation independently of the view that initiated it. */
export class FileTransfer {
	private readonly notices: TransferNotices;
	private disposed = false;
	private importing = 0;
	private moving = 0;
	private readonly listeners = new Set<
		(importing: boolean, moving: boolean) => void
	>();

	readonly subscribeActivity = (
		listener: (importing: boolean, moving: boolean) => void,
	) => {
		this.listeners.add(listener);
		listener(this.importing > 0, this.moving > 0);
		return () => this.listeners.delete(listener);
	};

	/** Count overlapping drops until the whole batch has left the vault queue. */
	private change(kind: "importing" | "moving", delta: 1 | -1) {
		this[kind] += delta;
		for (const listener of this.listeners) {
			listener(this.importing > 0, this.moving > 0);
		}
	}

	constructor(
		private readonly app: App,
		private readonly t: Translate,
	) {
		this.notices = new TransferNotices(app, t);
	}

	dispose(): void {
		this.disposed = true;
		this.listeners.clear();
		this.notices.dispose();
	}

	private protectedPath(path: string): boolean {
		const config = nameKey(this.app.vault.configDir);
		const key = nameKey(path);
		return key === config || key.startsWith(`${config}/`);
	}

	/** Remember both identity and original path before yielding to the queue. */
	private destination(
		path: string,
		parent?: Destination,
	): Destination | undefined {
		if (this.disposed || this.protectedPath(path)) {
			return;
		}
		const { vault } = this.app;
		const lookup = () =>
			path === "/" ? vault.getRoot() : vault.getFolderByPath(path);
		const folder = lookup();
		if (!folder || folder.path !== path) {
			return;
		}
		return {
			path,
			folder,
			current: () =>
				!this.disposed &&
				(!parent || parent.current()) &&
				folder.path === path &&
				lookup() === folder,
		};
	}

	/** Bind the original vault objects at pointer down so replacements cannot be moved. */
	captureMove(
		selection: MoveSelection,
		vaultChanges: readonly GraphPathChange[] = [],
	): ((destination: string) => Promise<GraphEntityTarget[]>) | undefined {
		if (this.disposed) {
			return;
		}
		const { vault, fileManager } = this.app;
		// The scene can lag behind its snapshot, which can in turn lag behind the vault.
		const changes = [...selection.pendingChanges, ...vaultChanges];
		const sources: MoveSource[] = [];
		const unavailable: string[] = [];
		for (const root of selection.roots) {
			const pins: { path: string; item: TAbstractFile }[] = [];
			const capture = (pin: GraphEntityTarget) => {
				const { kind, path } = pin;
				if (
					path === "/" ||
					this.protectedPath(path) ||
					remapGraphTarget(pin, changes)?.path !== path
				) {
					return;
				}
				const item =
					kind === "file"
						? vault.getFileByPath(path)
						: vault.getFolderByPath(path);
				if (item?.path !== path) {
					return;
				}
				pins.push({ path, item });
				return item;
			};
			const item = capture(root);
			if (!item || !selection.descendants(root.path).every(capture)) {
				if (containsGraphTarget(root, selection.source)) {
					this.notices.showMove(
						0,
						[root.path],
						new Map(),
						selection.count,
					);
					return;
				}
				unavailable.push(root.path);
				continue;
			}
			sources.push({
				...root,
				item,
				name: item.name,
				current: () =>
					pins.every(
						({ path, item }) =>
							item.path === path &&
							vault.getAbstractFileByPath(path) === item,
					),
			});
		}
		return async (destination) => {
			if (
				this.disposed ||
				selection.destination(destination) !== "move"
			) {
				return [];
			}
			const target = this.destination(destination);
			if (!target) {
				this.notices.show(this.t("folderItemUnavailable"));
				return [];
			}
			const moved: GraphEntityTarget[] = [];
			const failed = [...unavailable];
			const renamed = new Map<string, string>();
			// Reserve all original names and serialize the entire batch with other vault edits.
			this.change("moving", 1);
			await queueOperation(vault, async () => {
				const names = new ChildNames(vault, target.folder, sources);
				for (const { kind, path, item, name, current } of sources) {
					if (this.disposed) {
						break;
					}
					try {
						if (
							!target.current() ||
							!current() ||
							this.protectedPath(childPath(destination, name))
						) {
							failed.push(path);
							continue;
						}
						if (item.parent?.path === destination) {
							continue;
						}
						const finalPath = await names.available(
							name,
							kind === "folder",
						);
						if (
							!target.current() ||
							!current() ||
							this.protectedPath(finalPath)
						) {
							failed.push(path);
							continue;
						}
						await fileManager.renameFile(item, finalPath);
						names.remember(finalPath);
						moved.push({ kind, path: finalPath });
						if (finalPath !== childPath(destination, name)) {
							renamed.set(path, finalPath);
						}
					} catch {
						failed.push(path);
					}
				}
			}).finally(() => this.change("moving", -1));
			if (this.disposed) {
				return [];
			}
			this.notices.showMove(
				moved.length,
				failed,
				renamed,
				selection.count,
			);
			return moved;
		};
	}

	/** Snapshot the entire input tree before creating anything in the vault. */
	async importFiles(
		transfer: DataTransfer,
		destination: string,
	): Promise<GraphEntityTarget[]> {
		if (this.disposed) {
			return [];
		}
		const target = this.destination(destination);
		if (!target) {
			this.notices.show(this.t("folderItemUnavailable"));
			return [];
		}
		const sources = captureSources(transfer);
		if (!sources.length) {
			return [];
		}
		this.change("importing", 1);
		try {
			const report = new ImportReport(this.t);
			const nodes = await collectTree(
				sources,
				target.current,
				(path, reason) => report.issue(path, reason),
				(path) => this.protectedPath(childPath(destination, path)),
			);
			const imported: GraphEntityTarget[] = [];
			if (!target.current()) {
				report.issue(destination, "transferDestinationLost");
			} else if (nodes.length) {
				await queueOperation(this.app.vault, () =>
					this.writeChildren(target, nodes, report, imported),
				);
			}
			if (this.disposed) {
				return [];
			}
			const result = sources.length === 1 ? imported[0]?.path : undefined;
			this.notices.showImport(report, result ?? destination);
			return imported;
		} finally {
			this.change("importing", -1);
		}
	}

	/** Skip failed children independently, keeping valid siblings and empty folders. */
	private async writeChildren(
		target: Destination,
		nodes: ImportNode[],
		report: ImportReport,
		topLevel?: GraphEntityTarget[],
	): Promise<void> {
		const { vault } = this.app;
		const names = new ChildNames(vault, target.folder, nodes);
		for (const node of nodes) {
			if (!target.current()) {
				break;
			}
			let bytes: ArrayBuffer | undefined;
			if (node.kind === "file") {
				try {
					bytes = await node.read();
				} catch {
					report.issue(node.path, "transferReadError");
					continue;
				}
				if (!target.current()) {
					break;
				}
			}
			let folder: TFolder | undefined;
			let path: string;
			try {
				path = await names.available(node.name, node.kind === "folder");
				if (!target.current()) {
					break;
				}
				if (this.protectedPath(path)) {
					report.issue(node.path, "transferSkipped");
					continue;
				}
				if (bytes) {
					await vault.createBinary(path, bytes);
					report.files++;
					if (!vault.getFileByPath(path)) {
						report.issue(path, "transferNotIndexed");
					}
				} else {
					folder = await vault.createFolder(path);
					report.folders++;
				}
			} catch {
				report.issue(node.path, "transferWriteError");
				continue;
			}
			topLevel?.push({ kind: node.kind, path });
			names.remember(path);
			if (childPath(target.path, node.name) !== path) {
				report.rename(node.path, path);
			}
			if (node.kind === "folder" && folder) {
				const child = this.destination(path, target);
				if (!child || child.folder !== folder) {
					report.issue(path, "transferDestinationLost");
					continue;
				}
				if (node.children.length) {
					await this.writeChildren(child, node.children, report);
				}
			}
		}
		if (!target.current()) {
			report.issue(target.path, "transferDestinationLost");
		}
	}
}
