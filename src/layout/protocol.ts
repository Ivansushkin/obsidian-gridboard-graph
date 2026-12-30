import type { GridPreferences } from "../settings/model";
import type { GraphData, GridLayout } from "./model";
import type { FileSortOrder } from "./file-sort";

/** The first calculation for a revision supplies its complete canonical snapshot. */
export interface LayoutWorkerRequest {
	id: number;
	revision: number;
	balance: number;
	blockSpacing: number;
	gridColumns: number;
	collapsedFolders: readonly string[];
	foldedFolders: readonly string[];
	grid: GridPreferences;
	imagePreviews: boolean;
	fileSortOrder: FileSortOrder;
	showNoteProperties: boolean;
	notePropertyExceptions: readonly string[];
	wrappedFolders: readonly string[];
	data?: GraphData;
}

export type LayoutWorkerResponse =
	{ id: number; layout: GridLayout } | { id: number; error: true };
