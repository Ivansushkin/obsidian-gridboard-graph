import {
	debounce,
	getFrontMatterInfo,
	parseYaml,
	TFile,
	TFolder,
	type App,
	type CachedMetadata,
	type TAbstractFile,
} from "obsidian";
import { propertyModeFor, sameFolderPaths } from "../settings/model";
import { getFileType } from "../file-types";
import { originalDates } from "../frontmatter-dates";
import {
	normalizeGraphData,
	sameGraphData,
	type GraphData,
	type GraphPathChange,
} from "../layout/model";
import {
	hasNoteProperties,
	summarizeNoteProperties,
	type NotePropertySummary,
} from "../note-properties";

type GraphListener = (
	data: GraphData,
	summaries: ReadonlyMap<string, NotePropertySummary>,
	pathChanges: readonly GraphPathChange[],
	recoveredDeadlines: boolean,
) => void;
type ImageListener = (path: string) => void;
const MAX_DEADLINE_READS = 4;

interface CachedSummary {
	frontmatter: CachedMetadata["frontmatter"];
	summary?: NotePropertySummary;
}

/** A parsed Date has already lost the author's wall time and offset. */
function originalDeadline(content: string): string | undefined {
	const { frontmatter } = getFrontMatterInfo(content);
	return originalDates(frontmatter, parseYaml)(["deadline"])?.value;
}

function sameSummary(
	first: NotePropertySummary,
	second: NotePropertySummary,
): boolean {
	return (
		first.names?.status === second.names?.status &&
		first.names?.type === second.names?.type &&
		first.names?.deadline === second.names?.deadline &&
		first.names?.tags === second.names?.tags &&
		first.status === second.status &&
		first.type === second.type &&
		first.deadline === second.deadline &&
		first.tags.length === second.tags.length &&
		first.tags.every((tag, index) => tag === second.tags[index])
	);
}

/** Share one metadata snapshot and debounce across every open graph in a vault. */
export class VaultGraphSource {
	private readonly listeners = new Map<GraphListener, ImageListener>();
	private readonly imageUrlEpoch = Date.now();
	private imageRevisions = new WeakMap<TFile, number>();
	private nextImageRevision = 0;
	private snapshot?: GraphData;
	private readonly pathChanges: GraphPathChange[] = [];
	private notePropertiesEnabled = false;
	private notePropertyExceptions: readonly string[] = [];
	private showPropertiesIn: (path: string) => boolean = () => false;
	private summaries = new Map<string, NotePropertySummary>();
	private frontmatterSummaries = new WeakMap<TFile, CachedSummary>();
	private readonly deadlineQueue = new Map<TFile, CachedSummary>();
	private activeDeadlineReads = 0;
	private recoveredDeadlines = false;
	private refresh?: () => void;
	private stop?: () => void;

	constructor(private readonly app: App) {}

	/** Include vault events that have not yet reached any graph tab. */
	get pendingPathChanges(): readonly GraphPathChange[] {
		return this.pathChanges;
	}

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
					const snapshot = this.updateSnapshot();
					if (pendingPaths.size) {
						const paths = [...pendingPaths];
						pendingPaths.clear();
						this.refreshImages(paths);
					}
					this.publishSnapshot(snapshot);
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
			const changePath = (file: TAbstractFile, oldPath?: string) => {
				this.pathChanges.push({
					target: {
						kind: file instanceof TFolder ? "folder" : "file",
						path: oldPath ?? file.path,
					},
					newPath: oldPath === undefined ? undefined : file.path,
				});
				refreshPath(file, oldPath);
			};
			this.refresh = refresh;
			const resolved = metadataCache.on("resolved", refresh);
			const changed = metadataCache.on("changed", (file, data, cache) => {
				if (this.showPropertiesIn(file.parent?.path ?? "")) {
					this.frontmatterSummaries.delete(file);
					if (
						cache?.frontmatter &&
						file.extension.toLowerCase() === "md"
					) {
						this.collectSummary(file, cache, data);
					}
					refresh();
				}
			});
			const refs = [
				vault.on("create", refreshPath),
				vault.on("delete", (file) => changePath(file)),
				vault.on("rename", changePath),
				vault.on("modify", (file) => {
					this.refreshImage(file);
					refresh();
				}),
			];
			this.stop = () => {
				refresh.cancel();
				metadataCache.offref(resolved);
				metadataCache.offref(changed);
				for (const ref of refs) {
					vault.offref(ref);
				}
			};
		}
		this.snapshot ??= this.collect();
		listener(this.snapshot, this.summaries, [], false);
		return () => {
			this.listeners.delete(listener);
			if (!this.listeners.size) {
				this.dispose();
			}
		};
	}

	/** Switch the vault's in-memory property projection with its confirmed preference. */
	setNotePropertiesEnabled(
		enabled: boolean,
		exceptions: readonly string[] = [],
	): void {
		if (
			enabled === this.notePropertiesEnabled &&
			sameFolderPaths(exceptions, this.notePropertyExceptions)
		) {
			return;
		}
		this.notePropertiesEnabled = enabled;
		this.notePropertyExceptions = exceptions;
		this.showPropertiesIn = propertyModeFor({
			showNoteProperties: enabled,
			notePropertyExceptions: exceptions,
		});
		if (!enabled && !exceptions.length) {
			this.clearSummaries();
		}
		if (this.listeners.size) {
			this.publishSnapshot(this.updateSnapshot());
		}
	}

	/** Publish the finished edit, including every descendant of a copied or moved folder. */
	refreshAfterEdit(): void {
		if (this.listeners.size) {
			this.publishSnapshot(this.updateSnapshot());
		}
	}

	private updateSnapshot(): GraphData {
		const next = this.collect();
		if (!this.snapshot || !sameGraphData(this.snapshot, next)) {
			this.snapshot = next;
		}
		return this.snapshot;
	}

	private publishSnapshot(snapshot: GraphData): void {
		const pathChanges = this.pathChanges.splice(0);
		const recovered = this.recoveredDeadlines;
		this.recoveredDeadlines = false;
		for (const subscriber of this.listeners.keys()) {
			subscriber(snapshot, this.summaries, pathChanges, recovered);
		}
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
		this.refresh = undefined;
		this.snapshot = undefined;
		this.pathChanges.length = 0;
		this.clearSummaries();
		this.imageRevisions = new WeakMap();
		this.listeners.clear();
	}

	private clearSummaries(): void {
		this.summaries = new Map();
		this.frontmatterSummaries = new WeakMap();
		this.deadlineQueue.clear();
		this.recoveredDeadlines = false;
	}

	/** Bound cold-start reads and skip files superseded while waiting. */
	private startDeadlineReads(): void {
		for (const [file, entry] of this.deadlineQueue) {
			if (this.activeDeadlineReads >= MAX_DEADLINE_READS) {
				break;
			}
			this.deadlineQueue.delete(file);
			if (
				!this.showPropertiesIn(file.parent?.path ?? "") ||
				this.frontmatterSummaries.get(file) !== entry ||
				this.app.vault.getFileByPath(file.path) !== file
			) {
				continue;
			}
			this.activeDeadlineReads++;
			void this.recoverDeadline(file, entry).finally(() => {
				this.activeDeadlineReads--;
				this.startDeadlineReads();
			});
		}
	}

	/** Read once on initial load only if the cache replaced a timestamp with a Date. */
	private async recoverDeadline(
		file: TFile,
		entry: CachedSummary,
	): Promise<void> {
		let content: string;
		try {
			content = await this.app.vault.cachedRead(file);
		} catch {
			// Retry on the next ordinary scan, without scheduling a retry loop.
			if (this.frontmatterSummaries.get(file) === entry) {
				this.frontmatterSummaries.delete(file);
			}
			return;
		}
		if (
			!this.showPropertiesIn(file.parent?.path ?? "") ||
			this.frontmatterSummaries.get(file) !== entry ||
			this.app.vault.getFileByPath(file.path) !== file
		) {
			return;
		}
		const deadline = originalDeadline(content);
		if (deadline) {
			entry.summary = { ...(entry.summary ?? { tags: [] }), deadline };
			this.recoveredDeadlines = true;
			this.refresh?.();
		}
	}

	/** Reuse each summary across vault scans and equivalent metadata edits. */
	private collectSummary(
		file: TFile,
		cache: CachedMetadata | null,
		data?: string,
	): NotePropertySummary | undefined {
		const frontmatter = cache?.frontmatter;
		const cached = this.frontmatterSummaries.get(file);
		if (cached && cached.frontmatter === frontmatter) {
			return cached.summary;
		}
		const entry: CachedSummary = { frontmatter };
		this.frontmatterSummaries.set(file, entry);
		if (!frontmatter) {
			return undefined;
		}
		const summary = summarizeNoteProperties(frontmatter, () => {
			if (data !== undefined) {
				return originalDeadline(data);
			}
			this.deadlineQueue.set(file, entry);
			this.startDeadlineReads();
			return undefined;
		});
		if (hasNoteProperties(summary)) {
			const previous = this.summaries.get(file.path);
			entry.summary =
				previous && sameSummary(previous, summary) ? previous : summary;
		}
		return entry.summary;
	}

	private collect(): GraphData {
		const { vault, metadataCache } = this.app;
		const files = vault.getFiles();
		const summaries = new Map<string, NotePropertySummary>();
		let summariesChanged = false;
		const siblingIndexes = new Map<string, number>();
		for (const folder of new Set(files.map((file) => file.parent))) {
			folder?.children?.forEach((child, index) => {
				siblingIndexes.set(child.path, index);
			});
		}
		const data = normalizeGraphData({
			folders: vault.getAllFolders(false).map((folder) => folder.path),
			notes: files.map((file) => {
				const markdown = file.extension.toLowerCase() === "md";
				const folder =
					file.parent?.path === "/" ? "" : (file.parent?.path ?? "");
				const enabled = markdown && this.showPropertiesIn(folder);
				if (!enabled && this.frontmatterSummaries.has(file)) {
					this.frontmatterSummaries.delete(file);
					this.deadlineQueue.delete(file);
				}
				const summary = enabled
					? this.collectSummary(
							file,
							metadataCache.getFileCache(file),
						)
					: undefined;
				if (summary) {
					summaries.set(file.path, summary);
					summariesChanged ||=
						this.summaries.get(file.path) !== summary;
				}
				return {
					id: file.path,
					basename: file.basename,
					mtime: file.stat?.mtime,
					ctime: file.stat?.ctime,
					siblingIndex: siblingIndexes.get(file.path),
					label: markdown ? file.basename : file.name,
					folder,
					hasNoteProperties: summary ? true : undefined,
				};
			}),
			links: Object.entries(metadataCache.resolvedLinks).flatMap(
				([source, targets]) =>
					Object.keys(targets).map((target) => ({ source, target })),
			),
		});
		if (summariesChanged || summaries.size !== this.summaries.size) {
			this.summaries = summaries;
		}
		return data;
	}
}
