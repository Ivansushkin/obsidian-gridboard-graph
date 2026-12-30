import {
	DEFAULT_BLOCK_SPACING,
	DEFAULT_LAYOUT_BALANCE,
	DEFAULT_GRID_PREFERENCES,
	DEFAULT_GRID_COLUMNS,
	isGridColumns,
	type GridPreferences,
	isBlockSpacing,
	isLayoutBalance,
} from "./settings/model";
import {
	normalizeGraphData,
	type GraphData,
	type GridLayout,
} from "./layout/model";
import { buildLayout } from "./layout/folder-tree";
import { BlockPacking } from "./layout/packing";
import {
	DEFAULT_FILE_SORT_ORDER,
	type FileSortOrder,
} from "./layout/file-sort";

export {
	BLOCK,
	FOLDER,
	GRID,
	normalizeGraphData,
	type GraphData,
	type GraphNote,
	type GraphLink,
	type GridBlock,
	type GridFolder,
	type GridLayout,
	type GridNote,
} from "./layout/model";

/** Share packing geometry across changes to data or layout preferences. */
export class LayoutEngine {
	private readonly packing = new BlockPacking();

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
	): GridLayout {
		return this.layoutSnapshot(
			normalizeGraphData(data),
			balance,
			blockSpacing,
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

	/** Lay out a canonical graph snapshot without rebuilding sorted identities and links. */
	layoutSnapshot(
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
	): GridLayout {
		const distance = isBlockSpacing(blockSpacing)
			? blockSpacing
			: DEFAULT_BLOCK_SPACING;
		const edgePadding = (distance * 5) / 7;
		const spacing = {
			horizontalGap: distance - edgePadding,
			verticalGap: distance,
			edgePadding,
		};
		const value = isLayoutBalance(balance)
			? balance
			: DEFAULT_LAYOUT_BALANCE;
		return buildLayout(
			data,
			spacing,
			new Set(collapsedFolders),
			imagePreviews,
			fileSortOrder,
			showNoteProperties,
			(blocks) => this.packing.place(blocks, value, spacing),
			grid,
			isGridColumns(gridColumns) ? gridColumns : DEFAULT_GRID_COLUMNS,
			new Set(foldedFolders),
			notePropertyExceptions,
			new Set(wrappedFolders),
		);
	}
}

/** Calculate a standalone balanced scene; persistent views reuse a LayoutEngine. */
export function layoutGraph(
	data: GraphData,
	options: {
		layoutBalance?: number;
		blockSpacing?: number;
		collapsedFolders?: readonly string[];
		foldedFolders?: readonly string[];
		notePropertyExceptions?: readonly string[];
		wrappedFolders?: readonly string[];
		imagePreviews?: boolean;
		fileSortOrder?: FileSortOrder;
		showNoteProperties?: boolean;
		grid?: GridPreferences;
		gridColumns?: number;
	} = {},
): GridLayout {
	return new LayoutEngine().layout(
		data,
		options.layoutBalance ?? DEFAULT_LAYOUT_BALANCE,
		options.blockSpacing ?? DEFAULT_BLOCK_SPACING,
		options.collapsedFolders,
		options.imagePreviews,
		options.fileSortOrder,
		options.showNoteProperties,
		options.grid,
		options.gridColumns,
		options.foldedFolders,
		options.notePropertyExceptions,
		options.wrappedFolders,
	);
}
