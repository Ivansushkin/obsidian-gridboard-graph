import {
	BLOCK,
	COMPACT,
	FOLDER,
	GRID,
	NOTE_BOTTOM_PADDING,
	NOTE_PROPERTIES_WIDTH,
	SQUARE_GRID,
	gridModeFor,
	type BlockSpacing,
	type GraphData,
	type GraphNote,
	type GridBlock,
	type GridNote,
	type GridFolder,
	type GridLayout,
} from "./model";
import { propertyModeFor, type GridPreferences } from "../settings/model";
import { getFileType } from "../file-types";
import { compareFiles, type FileSortOrder } from "./file-sort";

const DEPTH_GAP = 44;
const ROOT_FOLDER_GAP = 20;
const UNMEASURED_LIST_HEIGHT = 92;
const GRID_FOLDER_MIN_COLUMNS = 2;

interface FolderBranch {
	folder: GridFolder;
	children: FolderBranch[];
	notes: GridNote[];
}

/** Extend the direct files' frame to contain the child frames. */
function measureFolder(branch: FolderBranch): void {
	const folder = branch.folder;
	folder.width = folder.contentWidth + 2 * FOLDER.padding;
	if (folder.folded) {
		folder.height =
			FOLDER.headerTop + folder.headerHeight + FOLDER.headerBottom;
		return;
	}
	let childrenHeight = FOLDER.gap;
	for (const child of branch.children) {
		folder.width = Math.max(
			folder.width,
			child.folder.x - folder.x + child.folder.width + FOLDER.gap,
		);
		childrenHeight += child.folder.height + FOLDER.gap;
	}
	folder.height = Math.max(folder.height, childrenHeight);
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
): { width: number; height: number } {
	if (!notes.length) {
		return { width: 0, height: FOLDER.padding };
	}
	notes.sort(compare);
	const markdown =
		showNoteProperties && !collapsed
			? notes.filter((note) => getFileType(note.id).id === "markdown")
			: [];
	const useProperties = markdown.some((note) => note.hasNoteProperties);
	let size = collapsed ? SQUARE_GRID.collapsed : SQUARE_GRID.expanded;
	if (useProperties) {
		size = SQUARE_GRID.withProperties;
		for (const note of markdown) {
			note.showsNoteProperties = true;
			if (grid) {
				size = Math.max(size, note.cardSize?.squareSize ?? 0);
			}
		}
	} else if (markdown.length) {
		size = SQUARE_GRID.titleOnly;
	}
	if (grid) {
		const stride = size + SQUARE_GRID.gap;
		for (const [index, note] of notes.entries()) {
			note.mode = collapsed ? "compact-grid" : "grid";
			note.width = size;
			note.height = size;
			note.row = Math.floor(index / columns);
			note.x = (index % columns) * stride;
			note.y = note.row * stride;
		}
		return {
			width: Math.min(notes.length, columns) * stride - SQUARE_GRID.gap,
			height:
				Math.ceil(notes.length / columns) * stride -
				SQUARE_GRID.gap +
				NOTE_BOTTOM_PADDING,
		};
	}
	const width = useProperties ? NOTE_PROPERTIES_WIDTH : GRID.width;
	const rows = collapsed ? COMPACT : GRID;
	const gap = rows.row - rows.height;
	let row = 0;
	let offset = 0;
	for (const note of notes) {
		note.mode = collapsed ? "compact-list" : "list";
		note.width = width;
		note.row = row;
		note.y = offset;
		if (note.showsNoteProperties) {
			note.height =
				note.cardSize?.listHeight ??
				(note.hasNoteProperties ? UNMEASURED_LIST_HEIGHT : GRID.height);
		} else {
			const hasPreview =
				!collapsed &&
				imagePreviews &&
				getFileType(note.id).id === "image";
			note.height = rows.height + (hasPreview ? rows.row : 0);
		}
		row += Math.ceil(note.height / rows.row);
		offset += note.height + gap;
	}
	return {
		width,
		height: offset - gap + NOTE_BOTTOM_PADDING,
	};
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
	notePropertyExceptions: readonly string[],
	wrappedFolders: ReadonlySet<string>,
): GridLayout {
	const { notes, links, folders: folderPaths } = data;
	const compare = compareFiles(fileSortOrder);
	const useGrid = gridModeFor(grid);
	const useProperties = propertyModeFor({
		showNoteProperties,
		notePropertyExceptions,
	});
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
			hasDirectMarkdown: false,
			propertiesEnabled: useProperties(id),
			collapsed: collapsedFolders.has(id),
			folded: foldedFolders.has(id),
			headerHeight:
				FOLDER.headerHeight +
				(foldedFolders.has(id) && wrappedFolders.has(id)
					? FOLDER.titleLineHeight
					: 0),
			grid: useGrid(id),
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
			branch.folder.hasDirectMarkdown ||=
				getFileType(note.id).id === "markdown";
		}
		if (!atRoot && (!branch || branch.folder.folded)) {
			continue;
		}
		const level = branch?.folder.level ?? 0;
		(branch?.notes ?? rootNotes).push({
			...note,
			propertiesEnabled:
				branch?.folder.propertiesEnabled ?? showNoteProperties,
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
		} else {
			const content = measureNotes(
				notes,
				folder.grid,
				folder.collapsed,
				gridColumns,
				imagePreviews,
				folder.propertiesEnabled,
				compare,
			);
			// The root measurement includes 25.6 px below the last card. Folders retain 17.6 px.
			folder.height =
				FOLDER.firstCardOffset +
				(notes.length ? content.height - 8 : 0);
			// Reserve room for the header controls without duplicating an oversized card.
			let minimum = GRID.width;
			if (folder.grid) {
				const base =
					folder.collapsed && folder.hasDirectFiles
						? SQUARE_GRID.collapsed
						: SQUARE_GRID.expanded;
				minimum =
					GRID_FOLDER_MIN_COLUMNS * (base + SQUARE_GRID.gap) -
					SQUARE_GRID.gap;
			}
			folder.contentWidth = Math.max(minimum, content.width);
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
		measureFolder(branch);
	}
	const pending = [...roots];
	for (let index = 0; index < pending.length; index++) {
		const branch = pending[index]!;
		positionNotes(
			branch.notes,
			branch.folder.y + FOLDER.firstCardOffset,
			branch.folder.x + FOLDER.padding,
		);
		let childY = branch.folder.y + FOLDER.gap;
		for (const child of branch.children) {
			child.folder.y = childY;
			childY += child.folder.height + FOLDER.gap;
			pending.push(child);
		}
	}
	const { height: rootHeight, width: rootRight } = measureNotes(
		rootNotes,
		grid.enabled,
		grid.rootCollapsed,
		gridColumns,
		imagePreviews,
		showNoteProperties,
		compare,
	);
	positionNotes(rootNotes, GRID.top);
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
