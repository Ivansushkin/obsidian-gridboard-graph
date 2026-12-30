import {
	propertyModeFor,
	type GridPreferences,
	type LayoutOptions,
} from "../settings/model";

export interface GraphNote {
	id: string;
	label: string;
	folder: string;
	basename?: string;
	mtime?: number;
	ctime?: number;
	siblingIndex?: number;
	hasNoteProperties?: boolean;
	cardSize?: { listHeight: number; squareSize: number };
}

export interface GraphLink {
	source: string;
	target: string;
}

export interface GraphData {
	folders: string[];
	notes: GraphNote[];
	links: GraphLink[];
}

export interface GraphEntityTarget {
	kind: "file" | "folder";
	path: string;
}

export interface GraphPathChange {
	target: GraphEntityTarget;
	newPath?: string;
}

/** Match full paths and distinguish a folder subtree from a shared name prefix. */
export function containsGraphTarget(
	owner: GraphEntityTarget,
	target: GraphEntityTarget,
): boolean {
	return (
		(owner.kind === target.kind && owner.path === target.path) ||
		(owner.kind === "folder" && target.path.startsWith(`${owner.path}/`))
	);
}

/** Carry an entity through ordered vault renames, moves, and deletions. */
export function remapGraphTarget(
	target: GraphEntityTarget,
	changes: readonly GraphPathChange[],
): GraphEntityTarget | undefined {
	for (const change of changes) {
		if (!containsGraphTarget(change.target, target)) {
			continue;
		}
		if (change.newPath === undefined) {
			return undefined;
		}
		target = {
			kind: target.kind,
			path: change.newPath + target.path.slice(change.target.path.length),
		};
	}
	return target;
}

export type CardMode = "list" | "compact-list" | "grid" | "compact-grid";

export function isGridCard(mode: CardMode): boolean {
	return mode === "grid" || mode === "compact-grid";
}

export const SQUARE_GRID = {
	gap: 12,
	expanded: 88,
	titleOnly: 120,
	withProperties: 152,
	collapsed: 63,
};
export const NOTE_PROPERTIES_WIDTH = 260;

export interface GridNote extends GraphNote {
	width: number;
	mode: CardMode;
	height: number;
	propertiesEnabled: boolean;
	showsNoteProperties?: boolean;
	level: number;
	blockId: string | null;
	row: number;
	x: number;
	y: number;
}

export interface GridBlock {
	id: string;
	label: string;
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface GridLayout {
	hasRootFiles: boolean;
	blocks: GridBlock[];
	folders: GridFolder[];
	notes: GridNote[];
	links: GraphLink[];
	columns: number[];
	width: number;
	height: number;
}

export interface GridFolder {
	id: string;
	label: string;
	parentId: string | null;
	level: number;
	hasDirectFiles: boolean;
	hasDirectMarkdown: boolean;
	propertiesEnabled: boolean;
	grid: boolean;
	contentWidth: number;
	headerHeight: number;
	collapsed: boolean;
	folded: boolean;
	x: number;
	y: number;
	width: number;
	height: number;
}

const NOTE_HEIGHT = 48;
const NOTE_GAP = (25.6 * 2) / 3;
export const NOTE_BOTTOM_PADDING = 25.6;
export const GRID = {
	width: 204,
	height: NOTE_HEIGHT,
	row: NOTE_HEIGHT + NOTE_GAP,
	top: 80,
};
export const COMPACT = { height: 24, row: 24 + 2 };
const headerTop = 12;
const headerBottom = 12;
const titleLineHeight = 16;
const headerHeight = titleLineHeight + 9 + 24;
export const FOLDER = {
	padding: 16,
	gap: 8,
	headerTop,
	headerBottom,
	titleLineHeight,
	headerHeight,
	firstCardOffset: headerTop + headerHeight + headerBottom,
	foldedContentWidth: 244,
};
export const BLOCK = {
	gap: 32,
	edgePadding: 80,
	topPadding: 52,
	bottomPadding: FOLDER.gap,
};

/** Order exact path strings independently of the host locale. */
export function comparePaths(a: string, b: string): number {
	return a < b ? -1 : a > b ? 1 : 0;
}

/** Own a canonical snapshot with the last description per note and valid directed links. */
export function normalizeGraphData(data: GraphData): GraphData {
	const byId = new Map<string, GraphNote>();
	for (const note of data.notes) {
		const copy = { ...note };
		if (note.cardSize) {
			copy.cardSize = { ...note.cardSize };
		}
		byId.set(note.id, copy);
	}
	const notes = [...byId.values()].sort((a, b) => comparePaths(a.id, b.id));
	const outgoing = new Map(notes.map(({ id }) => [id, new Set<string>()]));
	const links: GraphLink[] = [];
	for (const { source, target } of data.links) {
		const targets = outgoing.get(source);
		if (
			source === target ||
			!targets ||
			!outgoing.has(target) ||
			targets.has(target)
		) {
			continue;
		}
		targets.add(target);
		links.push({ source, target });
	}
	links.sort(
		(a, b) =>
			comparePaths(a.source, b.source) ||
			comparePaths(a.target, b.target),
	);

	const paths = new Set<string>();
	for (const path of [...data.folders, ...notes.map((note) => note.folder)]) {
		let current = path;
		while (current && current !== "/" && !paths.has(current)) {
			paths.add(current);
			const separator = current.lastIndexOf("/");
			current = separator < 0 ? "" : current.slice(0, separator);
		}
	}
	return { folders: [...paths].sort(comparePaths), notes, links };
}

export interface BlockSpacing {
	horizontalGap: number;
	verticalGap: number;
	edgePadding: number;
}

/** Resolve folder overrides once per pass through a snapshot. */
export function gridModeFor(grid: GridPreferences): (path: string) => boolean {
	const exceptions = new Set(grid.exceptions);
	return (path) => grid.enabled !== exceptions.has(path);
}

/** Compare snapshots, optionally considering only metadata used by the current layout. */
export function sameGraphData(
	a: GraphData,
	b: GraphData,
	options?: Pick<
		LayoutOptions,
		| "fileSortOrder"
		| "showNoteProperties"
		| "notePropertyExceptions"
		| "grid"
	>,
): boolean {
	if (a === b) {
		return true;
	}
	const order = options?.fileSortOrder;
	const useGrid = options && gridModeFor(options.grid);
	const useProperties = options && propertyModeFor(options);
	function sameCard(note: GraphNote, other: GraphNote): boolean {
		if (useProperties && !useProperties(note.folder)) {
			return true;
		}
		if (
			Boolean(note.hasNoteProperties) !== Boolean(other.hasNoteProperties)
		) {
			return false;
		}
		if (note.cardSize === other.cardSize) {
			return true;
		}
		if (useGrid) {
			const key = useGrid(note.folder) ? "squareSize" : "listHeight";
			return note.cardSize?.[key] === other.cardSize?.[key];
		}
		return (
			note.cardSize?.listHeight === other.cardSize?.listHeight &&
			note.cardSize?.squareSize === other.cardSize?.squareSize
		);
	}
	const compareName =
		order === undefined ||
		order.startsWith("name") ||
		order.startsWith("extension");
	const compareModified = order === undefined || order.startsWith("modified");
	const compareCreated = order === undefined || order.startsWith("created");
	return (
		a.folders.length === b.folders.length &&
		a.notes.length === b.notes.length &&
		a.links.length === b.links.length &&
		a.folders.every((id, i) => id === b.folders[i]) &&
		a.notes.every((note, i) => {
			const other = b.notes[i]!;
			return (
				note.id === other.id &&
				note.label === other.label &&
				note.folder === other.folder &&
				(!compareName || note.basename === other.basename) &&
				(!compareModified || note.mtime === other.mtime) &&
				(!compareCreated || note.ctime === other.ctime) &&
				sameCard(note, other) &&
				note.siblingIndex === other.siblingIndex
			);
		}) &&
		a.links.every(
			(link, i) =>
				link.source === b.links[i]!.source &&
				link.target === b.links[i]!.target,
		)
	);
}
