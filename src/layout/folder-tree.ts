import {
	BLOCK,
	COMPACT,
	FOLDER,
	GRID,
	NOTE_BOTTOM_PADDING,
	SQUARE_GRID,
	type BlockSpacing,
	type GraphData,
	type GraphNote,
	type GridBlock,
	type GridNote,
	type GridFolder,
	type GridLayout,
} from "./model";
import type { GridPreferences } from "../settings/model";
import { getFileType } from "../file-types";
import { compareFiles, type FileSortOrder } from "./file-sort";

const DEPTH_GAP = 44;
const ROOT_FOLDER_GAP = 20;
const NOTE_PROPERTIES_HEIGHT = 92;
const GRID_FOLDER_MIN_COLUMNS = 2;
// Move some of the folder's vertical padding from below the cards to above them.
const FOLDER_FIRST_CARD_OFFSET = FOLDER.header + 8;

interface FolderBranch {
	folder: GridFolder;
	children: FolderBranch[];
	notes: GridNote[];
}

/** Measure each frame from the rows occupied by its cards and child frames. */
function measureFolder(
	branch: FolderBranch,
	gridColumns: number,
	imagePreviews: boolean,
	showNoteProperties: boolean,
	compare: (a: GraphNote, b: GraphNote) => number,
): void {
	const folder = branch.folder;
	folder.width = folder.contentWidth + 2 * FOLDER.padding;
	if (folder.folded) {
		folder.height = FOLDER.foldedHeight;
		return;
	}
	const notesHeight = measureNotes(
		branch.notes,
		folder.grid,
		folder.collapsed,
		gridColumns,
		imagePreviews,
		showNoteProperties,
		compare,
	);
	let childrenHeight = FOLDER.gap;
	for (const child of branch.children) {
		folder.width = Math.max(
			folder.width,
			child.folder.x - folder.x + child.folder.width + FOLDER.gap,
		);
		childrenHeight += child.folder.height + FOLDER.gap;
	}
	folder.height = Math.max(FOLDER.header + notesHeight, childrenHeight);
}

/** Measure card positions using their actual heights and a constant gap. */
function measureNotes(
	notes: GridNote[],
	grid: boolean,
	collapsed: boolean,
	columns: number,
	imagePreviews: boolean,
	showNoteProperties: boolean,
	compare: (a: GraphNote, b: GraphNote) => number,
): number {
	notes.sort(compare);
	if (grid && notes.length) {
		const size = collapsed ? SQUARE_GRID.collapsed : SQUARE_GRID.expanded;
		for (const [index, note] of notes.entries()) {
			note.mode = collapsed ? "compact-grid" : "grid";
			note.width = size;
			note.height = size;
			note.row = Math.floor(index / columns);
			note.x += (index % columns) * (size + SQUARE_GRID.gap);
			note.y = note.row * (size + SQUARE_GRID.gap);
		}
		return (
			(Math.ceil(notes.length / columns) - 1) * (size + SQUARE_GRID.gap) +
			size +
			NOTE_BOTTOM_PADDING
		);
	}
	const rows = collapsed ? COMPACT : GRID;
	const gap = rows.row - rows.height;
	let row = 0;
	let offset = 0;
	for (const note of notes) {
		note.mode = collapsed ? "compact-list" : "list";
		const fileType =
			!collapsed &&
			(imagePreviews || (showNoteProperties && note.hasNoteProperties))
				? getFileType(note.id).id
				: undefined;
		const hasPreview = imagePreviews && fileType === "image";
		const hasProperties =
			showNoteProperties &&
			note.hasNoteProperties &&
			fileType === "markdown";
		note.row = row;
		note.y = offset;
		note.height = rows.height + (hasPreview ? rows.row : 0);
		if (hasProperties) {
			note.showsNoteProperties = true;
			note.height = NOTE_PROPERTIES_HEIGHT;
		}
		row += hasPreview || hasProperties ? 2 : 1;
		offset += note.height + gap;
	}
	return notes.length ? offset - gap + NOTE_BOTTOM_PADDING : FOLDER.padding;
}

/** Translate measured positions to the column's origin. */
function positionNotes(notes: GridNote[], top: number, left = 0): void {
	for (const note of notes) {
		note.x += left;
		note.y += top;
	}
}

/** Pack nested folder blocks into fixed depth columns, retaining note links. */
export function buildLayout(
	data: GraphData,
	spacing: BlockSpacing,
	collapsedFolders: ReadonlySet<string>,
	imagePreviews: boolean,
	fileSortOrder: FileSortOrder,
	showNoteProperties: boolean,
	placeBlocks: (blocks: GridBlock[]) => void,
	grid: GridPreferences,
	gridColumns: number,
	foldedFolders: ReadonlySet<string>,
): GridLayout {
	const { notes, links, folders: folderPaths } = data;
	const compare = compareFiles(fileSortOrder);
	const exceptions = new Set(grid.exceptions);
	const folders: GridFolder[] = [];
	const branches = new Map<string, FolderBranch>();
	const roots: FolderBranch[] = [];
	// The canonical paths are sorted, so every parent precedes its children.
	for (const id of folderPaths) {
		const separator = id.lastIndexOf("/");
		const parentId = separator < 0 ? null : id.slice(0, separator);
		const parent = parentId === null ? undefined : branches.get(parentId);
		if (parentId !== null && (!parent || parent.folder.folded)) {
			continue;
		}
		const folder: GridFolder = {
			id,
			label: id.slice(separator + 1),
			parentId,
			level: (parent?.folder.level ?? 0) + 1,
			hasDirectFiles: false,
			collapsed: collapsedFolders.has(id),
			folded: foldedFolders.has(id),
			grid: grid.enabled !== exceptions.has(id),
			contentWidth: GRID.width,
			x: 0,
			y: 0,
			width: 0,
			height: 0,
		};
		folders.push(folder);
		const branch: FolderBranch = { folder, children: [], notes: [] };
		branches.set(id, branch);
		(parent?.children ?? roots).push(branch);
	}
	const rootNotes: GridNote[] = [];
	for (const note of notes) {
		const atRoot = !note.folder || note.folder === "/";
		const branch = atRoot ? undefined : branches.get(note.folder);
		if (branch) {
			branch.folder.hasDirectFiles = true;
		}
		if (!atRoot && (!branch || branch.folder.folded)) {
			continue;
		}
		const level = branch?.folder.level ?? 0;
		(branch?.notes ?? rootNotes).push({
			...note,
			level,
			blockId: branch ? note.folder.split("/")[0]! : null,
			row: 0,
			x: 0,
			y: GRID.top,
			height: GRID.height,
			width: GRID.width,
			mode: "list",
		});
	}
	const byDepth = [...branches.values()].sort(
		(a, b) => b.folder.level - a.folder.level,
	);

	const depthWidths = new Map<string, number[]>();
	for (const { folder, notes } of branches.values()) {
		if (folder.folded) {
			folder.contentWidth = FOLDER.foldedContentWidth;
		} else if (folder.grid) {
			const size =
				folder.hasDirectFiles && folder.collapsed
					? SQUARE_GRID.collapsed
					: SQUARE_GRID.expanded;
			const columns = Math.max(
				GRID_FOLDER_MIN_COLUMNS,
				Math.min(notes.length, gridColumns),
			);
			folder.contentWidth =
				columns * (size + SQUARE_GRID.gap) - SQUARE_GRID.gap;
		}
		const block = folder.id.split("/")[0]!;
		const depth = folder.level - 1;
		const widths = depthWidths.get(block) ?? [];
		widths[depth] = Math.max(widths[depth] ?? 0, folder.contentWidth);
		depthWidths.set(block, widths);
	}
	for (const widths of depthWidths.values()) {
		let offset = 0;
		for (const [depth, width] of widths.entries()) {
			widths[depth] = offset;
			offset += width + 2 * FOLDER.padding + DEPTH_GAP;
		}
	}
	for (const branch of byDepth) {
		const { folder } = branch;
		folder.x = depthWidths.get(folder.id.split("/")[0]!)![
			folder.level - 1
		]!;
		// Child positions were computed earlier in this bottom-up pass.
		measureFolder(
			branch,
			gridColumns,
			imagePreviews,
			showNoteProperties,
			compare,
		);
	}
	const pending = [...roots];
	for (let index = 0; index < pending.length; index++) {
		const branch = pending[index]!;
		positionNotes(
			branch.notes,
			branch.folder.y + FOLDER_FIRST_CARD_OFFSET,
			branch.folder.x + FOLDER.padding,
		);
		let childY = branch.folder.y + FOLDER.gap;
		for (const child of branch.children) {
			child.folder.y = childY;
			childY += child.folder.height + FOLDER.gap;
			pending.push(child);
		}
	}
	const rootHeight = measureNotes(
		rootNotes,
		grid.enabled,
		grid.rootCollapsed,
		gridColumns,
		imagePreviews,
		showNoteProperties,
		compare,
	);
	positionNotes(rootNotes, GRID.top);
	const rootRight = rootNotes.reduce(
		(right, note) => Math.max(right, note.x + note.width),
		0,
	);
	const folderOffset =
		rootRight > 0 ? rootRight + ROOT_FOLDER_GAP + spacing.verticalGap : 0;
	const blocks: GridBlock[] = roots.map(({ folder }) => ({
		id: folder.id,
		label: folder.label,
		x: 0,
		y: 0,
		width: folder.width + spacing.edgePadding,
		height: folder.height,
	}));
	placeBlocks(blocks);
	for (const block of blocks) {
		block.y += BLOCK.topPadding;
		block.x += folderOffset;
	}
	const blockById = new Map(blocks.map((block) => [block.id, block]));
	for (const folder of folders) {
		const block = blockById.get(folder.id.split("/")[0]!)!;
		folder.x += block.x;
		folder.y += block.y;
	}
	const positioned = [
		...rootNotes,
		...Array.from(branches.values()).flatMap((branch) => branch.notes),
	];
	const columnCount = folders.reduce(
		(count, folder) => Math.max(count, folder.level + 1),
		positioned.length > 0 ? 1 : 0,
	);
	const columns: number[] = Array.from({ length: columnCount }, () => 0);
	for (const note of positioned) {
		if (note.blockId !== null) {
			const block = blockById.get(note.blockId)!;
			note.x += block.x;
			note.y += block.y;
		}
		columns[note.level]!++;
	}
	let visibleLinks = links;
	if (positioned.length !== notes.length) {
		const visibleNotes = new Set(positioned.map(({ id }) => id));
		visibleLinks = links.filter(
			({ source, target }) =>
				visibleNotes.has(source) && visibleNotes.has(target),
		);
	}

	return {
		hasRootFiles: rootNotes.length > 0,
		folders,
		notes: positioned,
		links: visibleLinks,
		columns,
		blocks,
		width: blocks.reduce(
			(width, block) => Math.max(width, block.x + block.width),
			rootRight > 0 ? rootRight + BLOCK.edgePadding : 0,
		),
		height: blocks.reduce(
			(height, block) =>
				Math.max(height, block.y + block.height + BLOCK.bottomPadding),
			rootNotes.length > 0 ? GRID.top + rootHeight : 0,
		),
	};
}
