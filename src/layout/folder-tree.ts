import {
	BLOCK,
	COMPACT,
	FOLDER,
	GRID,
	NOTE_BOTTOM_PADDING,
	type BlockSpacing,
	type GraphData,
	type GraphNote,
	type GridBlock,
	type GridNote,
	type GridFolder,
	type GridLayout,
} from "./model";
import { getFileType } from "../file-types";
import { compareFiles, type FileSortOrder } from "./file-sort";

const NESTED_COLUMN_STEP = 280;
const NOTE_PROPERTIES_HEIGHT = 92;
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
	imagePreviews: boolean,
	showNoteProperties: boolean,
	compare: (a: GraphNote, b: GraphNote) => number,
): void {
	const folder = branch.folder;
	folder.width = GRID.width + 2 * FOLDER.padding;
	const notesHeight = measureNotes(
		branch.notes,
		folder.collapsed,
		imagePreviews,
		showNoteProperties,
		compare,
	);
	let childrenHeight = FOLDER.gap;
	for (const child of branch.children) {
		folder.width = Math.max(
			folder.width,
			NESTED_COLUMN_STEP + child.folder.width + FOLDER.gap,
		);
		childrenHeight += child.folder.height + FOLDER.gap;
	}
	folder.height = Math.max(FOLDER.header + notesHeight, childrenHeight);
}

/** Measure card positions using their actual heights and a constant gap. */
function measureNotes(
	notes: GridNote[],
	collapsed: boolean,
	imagePreviews: boolean,
	showNoteProperties: boolean,
	compare: (a: GraphNote, b: GraphNote) => number,
): number {
	const rows = collapsed ? COMPACT : GRID;
	const gap = rows.row - rows.height;
	let row = 0;
	let offset = 0;
	notes.sort(compare);
	for (const note of notes) {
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
function positionNotes(notes: GridNote[], top: number): void {
	for (const note of notes) {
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
): GridLayout {
	const { notes, links, folders: folderPaths } = data;
	const compare = compareFiles(fileSortOrder);
	const folders = folderPaths.map((id): GridFolder => {
		const separator = id.lastIndexOf("/");
		const level = id.split("/").length;
		return {
			id,
			label: id.slice(separator + 1),
			parentId: separator < 0 ? null : id.slice(0, separator),
			level,
			hasDirectFiles: false,
			collapsed: false,
			x: (level - 1) * NESTED_COLUMN_STEP,
			y: 0,
			width: 0,
			height: 0,
		};
	});
	const branches = new Map(
		folders.map((folder): [string, FolderBranch] => [
			folder.id,
			{
				folder,
				children: [],
				notes: [],
			},
		]),
	);
	const roots: FolderBranch[] = [];
	for (const branch of branches.values()) {
		const parentId = branch.folder.parentId;
		if (parentId === null) {
			roots.push(branch);
		} else {
			branches.get(parentId)!.children.push(branch);
		}
	}
	const rootNotes: GridNote[] = [];
	for (const note of notes) {
		const branch = branches.get(note.folder);
		const level = branch?.folder.level ?? 0;
		(branch?.notes ?? rootNotes).push({
			...note,
			level,
			blockId: branch ? note.folder.split("/")[0]! : null,
			row: 0,
			x: branch ? branch.folder.x + FOLDER.padding : 0,
			y: GRID.top,
			height: GRID.height,
		});
	}
	const byDepth = [...branches.values()].sort(
		(a, b) => b.folder.level - a.folder.level,
	);

	for (const branch of byDepth) {
		branch.folder.hasDirectFiles = branch.notes.length > 0;
		branch.folder.collapsed =
			branch.folder.hasDirectFiles &&
			collapsedFolders.has(branch.folder.id);
		measureFolder(branch, imagePreviews, showNoteProperties, compare);
	}
	const pending = [...roots];
	for (let index = 0; index < pending.length; index++) {
		const branch = pending[index]!;
		positionNotes(branch.notes, branch.folder.y + FOLDER_FIRST_CARD_OFFSET);
		let childY = branch.folder.y + FOLDER.gap;
		for (const child of branch.children) {
			child.folder.y = childY;
			childY += child.folder.height + FOLDER.gap;
			pending.push(child);
		}
	}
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
	}
	const blockById = new Map(blocks.map((block) => [block.id, block]));
	for (const folder of folders) {
		const block = blockById.get(folder.id.split("/")[0]!)!;
		folder.x += block.x;
		folder.y += block.y;
	}
	const rootHeight = measureNotes(
		rootNotes,
		false,
		imagePreviews,
		showNoteProperties,
		compare,
	);
	positionNotes(rootNotes, GRID.top);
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

	return {
		folders,
		notes: positioned,
		links,
		columns,
		blocks,
		width: blocks.reduce(
			(width, block) => Math.max(width, block.x + block.width),
			rootNotes.length > 0 ? GRID.width + BLOCK.edgePadding : 0,
		),
		height: blocks.reduce(
			(height, block) =>
				Math.max(height, block.y + block.height + BLOCK.bottomPadding),
			rootNotes.length > 0 ? GRID.top + rootHeight : 0,
		),
	};
}
