import { childPath, nameKey } from "./folder-operations";

type Source = FileSystemEntry | File | null;
type Problem = "transferReadError" | "transferSkipped" | "transferInvalid";

export type ImportNode = {
	name: string;
	path: string;
} & (
	| { kind: "file"; read: () => Promise<ArrayBuffer> }
	| { kind: "folder"; children: ImportNode[] }
);

/** Capture browser handles synchronously while the drop data store is readable. */
export function captureSources(transfer: DataTransfer): Source[] {
	const items = Array.from(transfer.items).filter(
		(item) => item.kind === "file",
	);
	if (!items.length) {
		return Array.from(transfer.files);
	}
	return items.map((item) => {
		try {
			return item.webkitGetAsEntry?.() ?? item.getAsFile();
		} catch {
			return null;
		}
	});
}

/** Keep earlier pages on a read failure. Only an unreadable first page omits the folder. */
async function listDirectory(
	directory: FileSystemDirectoryEntry,
	active: () => boolean,
	onError: () => void,
): Promise<FileSystemEntry[] | undefined> {
	const entries: FileSystemEntry[] = [];
	try {
		const reader = directory.createReader();
		while (active()) {
			const batch = await new Promise<FileSystemEntry[]>(
				(resolve, reject) => reader.readEntries(resolve, reject),
			);
			if (!batch.length) {
				break;
			}
			entries.push(...batch);
		}
	} catch {
		onError();
		if (!entries.length) {
			return;
		}
	}
	return entries;
}

/** Enumerate before writing, skipping entire hidden branches without opening them. */
export async function collectTree(
	sources: Source[],
	active: () => boolean,
	problem: (path: string, reason: Problem) => void,
	protectedPath: (path: string) => boolean,
	parent = "/",
): Promise<ImportNode[]> {
	const nodes: ImportNode[] = [];
	for (const source of sources) {
		if (!active()) {
			break;
		}
		const name = source?.name;
		if (!source || !name || /[\\/]/u.test(name) || name.includes("\0")) {
			problem(
				childPath(parent, "?"),
				source ? "transferInvalid" : "transferReadError",
			);
			continue;
		}
		const path = childPath(parent, name);
		if (
			protectedPath(path) ||
			name.startsWith(".") ||
			["thumbs.db", "desktop.ini"].includes(nameKey(name))
		) {
			problem(path, "transferSkipped");
			continue;
		}
		if (!("isDirectory" in source)) {
			nodes.push({
				kind: "file",
				name,
				path,
				read: () => source.arrayBuffer(),
			});
		} else if (source.isFile) {
			const entry = source as FileSystemFileEntry;
			nodes.push({
				kind: "file",
				name,
				path,
				read: async () => {
					const file = await new Promise<File>((resolve, reject) =>
						entry.file(resolve, reject),
					);
					return file.arrayBuffer();
				},
			});
		} else if (source.isDirectory) {
			const entries = await listDirectory(
				source as FileSystemDirectoryEntry,
				active,
				() => problem(path, "transferReadError"),
			);
			if (entries) {
				const children = await collectTree(
					entries,
					active,
					problem,
					protectedPath,
					path,
				);
				nodes.push({ kind: "folder", name, path, children });
			}
		} else {
			problem(path, "transferReadError");
		}
	}
	return nodes;
}
