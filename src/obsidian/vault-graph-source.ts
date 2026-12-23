import {
	debounce,
	TFile,
	TFolder,
	type App,
	type CachedMetadata,
	type TAbstractFile,
} from "obsidian";
import { getFileType } from "../file-types";
import {
	normalizeGraphData,
	sameGraphData,
	type GraphData,
	type GraphPathChange,
} from "../layout/model";
import {
	hasNoteProperties,
	isFilledNoteProperty,
	normalizeNotePropertyValue,
	summarizeNoteProperties,
	type NoteProperties,
	type NotePropertyEntry,
	type NotePropertyLink,
	type NotePropertySummary,
} from "../note-properties";

type GraphListener = (
	data: GraphData,
	summaries: ReadonlyMap<string, NotePropertySummary>,
	pathChanges: readonly GraphPathChange[],
) => void;
type ImageListener = (path: string) => void;

/** Recognize the legacy cache position without discarding a textual position field. */
function isCachePosition(value: unknown): boolean {
	if (
		!value ||
		typeof value !== "object" ||
		!("start" in value) ||
		!("end" in value)
	) {
		return false;
	}
	return [value.start, value.end].every(
		(point) =>
			point &&
			typeof point === "object" &&
			"line" in point &&
			"col" in point &&
			"offset" in point &&
			[point.line, point.col, point.offset].every(Number.isInteger),
	);
}

/** Obsidian may supply a separate position or embed it in older caches. */
function propertyFields(cache: CachedMetadata | null): [string, unknown][] {
	const fields: Readonly<Record<string, unknown>> = cache?.frontmatter ?? {};
	return Object.entries(fields).filter(
		([key, value]) =>
			key !== "position" ||
			cache?.frontmatterPosition ||
			!isCachePosition(value),
	);
}

/** Read frontmatter fields and associate Obsidian's indexed links. */
function propertyEntries(cache: CachedMetadata | null): NotePropertyEntry[] {
	const values = propertyFields(cache);
	const linksByKey = new Map<string, NotePropertyLink[]>();
	if (cache?.frontmatterLinks?.length) {
		const keys = values
			.map(([key]) => key)
			.sort((a, b) => b.length - a.length);
		for (const {
			key,
			original,
			link,
			displayText,
		} of cache.frontmatterLinks) {
			if (
				!original ||
				!link ||
				/^(?:[a-z][a-z\d+.-]*:|\/\/)/iu.test(link)
			) {
				continue;
			}
			const property = keys.find(
				(field) =>
					key === field ||
					key.startsWith(`${field}.`) ||
					key.startsWith(`${field}[`),
			);
			if (property) {
				const links = linksByKey.get(property) ?? [];
				links.push({
					original,
					target: link,
					label: displayText || link,
				});
				linksByKey.set(property, links);
			}
		}
	}
	return values.map(([key, value]) => ({
		key,
		value: normalizeNotePropertyValue(value),
		links: linksByKey.get(key),
	}));
}

function sameSummary(
	first: NotePropertySummary,
	second: NotePropertySummary,
): boolean {
	return (
		first.status === second.status &&
		first.type === second.type &&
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
	private summaries = new Map<string, NotePropertySummary>();
	private frontmatterSummaries = new WeakMap<
		TFile,
		{
			frontmatter: CachedMetadata["frontmatter"];
			summary?: NotePropertySummary;
		}
	>();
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
			const resolved = metadataCache.on("resolved", refresh);
			const changed = metadataCache.on("changed", (file) => {
				if (this.notePropertiesEnabled) {
					this.frontmatterSummaries.delete(file);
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
		listener(this.snapshot, this.summaries, []);
		return () => {
			this.listeners.delete(listener);
			if (!this.listeners.size) {
				this.dispose();
			}
		};
	}

	/** Switch the vault's in-memory property projection with its confirmed preference. */
	setNotePropertiesEnabled(enabled: boolean): void {
		if (enabled === this.notePropertiesEnabled) {
			return;
		}
		this.notePropertiesEnabled = enabled;
		if (!enabled) {
			this.frontmatterSummaries = new WeakMap();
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
		for (const subscriber of this.listeners.keys()) {
			subscriber(snapshot, this.summaries, pathChanges);
		}
	}

	/** Read the latest cache only when a graph requests the full properties. */
	getNoteProperties(path: string): NoteProperties | undefined {
		const { vault, metadataCache } = this.app;
		const file = vault.getFileByPath(path);
		if (
			!this.notePropertiesEnabled ||
			!file ||
			file.extension.toLowerCase() !== "md"
		) {
			return undefined;
		}
		const entries = propertyEntries(metadataCache.getFileCache(file));
		return hasNoteProperties(entries)
			? { title: file.basename, entries }
			: undefined;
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
		this.pathChanges.length = 0;
		this.summaries = new Map();
		this.frontmatterSummaries = new WeakMap();
		this.imageRevisions = new WeakMap();
		this.listeners.clear();
	}

	/** Reuse each summary across vault scans and preserve its identity across equivalent edits. */
	private collectSummary(file: TFile): NotePropertySummary | undefined {
		const cache = this.app.metadataCache.getFileCache(file);
		const cached = this.frontmatterSummaries.get(file);
		if (cached && cached.frontmatter === cache?.frontmatter) {
			return cached.summary;
		}
		const fields = propertyFields(cache);
		let summary: NotePropertySummary | undefined;
		if (fields.some(([, value]) => isFilledNoteProperty(value))) {
			summary = summarizeNoteProperties(
				fields.map(([key, value]) => ({ key, value })),
			);
			const previous = this.summaries.get(file.path);
			if (previous && sameSummary(previous, summary)) {
				summary = previous;
			}
		}
		this.frontmatterSummaries.set(file, {
			frontmatter: cache?.frontmatter,
			summary,
		});
		return summary;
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
				const summary =
					markdown && this.notePropertiesEnabled
						? this.collectSummary(file)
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
					folder:
						file.parent?.path === "/"
							? ""
							: (file.parent?.path ?? ""),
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
