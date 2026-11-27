import { comparePaths, type GraphNote } from "./model";

export const FILE_SORT_ORDERS = [
	"name-asc",
	"name-desc",
	"modified-desc",
	"modified-asc",
	"created-desc",
	"created-asc",
] as const;

export type FileSortOrder = (typeof FILE_SORT_ORDERS)[number];
export const DEFAULT_FILE_SORT_ORDER: FileSortOrder = "name-asc";

export function isFileSortOrder(value: unknown): value is FileSortOrder {
	return FILE_SORT_ORDERS.some((order) => order === value);
}

const names = new Intl.Collator(undefined, {
	usage: "sort",
	sensitivity: "base",
	numeric: true,
});

function basename(note: GraphNote): string {
	if (note.basename !== undefined) {
		return note.basename;
	}
	const filename = note.id.slice(note.id.lastIndexOf("/") + 1);
	const dot = filename.lastIndexOf(".");
	return dot > 0 ? filename.slice(0, dot) : filename;
}

/** Build the file explorer comparison, with source order for equal keys. */
export function compareFiles(
	order: FileSortOrder,
): (a: GraphNote, b: GraphNote) => number {
	const direction = order.endsWith("-desc") ? -1 : 1;
	const date = order.startsWith("modified")
		? "mtime"
		: order.startsWith("created")
			? "ctime"
			: undefined;
	return (a, b) => {
		let difference: number;
		if (date) {
			const missing = direction * Infinity;
			difference =
				direction * ((a[date] ?? missing) - (b[date] ?? missing));
		} else {
			difference = direction * names.compare(basename(a), basename(b));
		}
		return (
			difference ||
			(a.siblingIndex ?? Infinity) - (b.siblingIndex ?? Infinity) ||
			comparePaths(a.id, b.id)
		);
	};
}
