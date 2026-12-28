import type { Messages } from "./i18n";

interface FileTypeDefinition {
	readonly id: string;
	readonly label: keyof Messages;
	readonly extensions: readonly string[];
	readonly iconPaths: readonly string[];
}

const DOCUMENT = "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z";
const DOCUMENT_FOLD = "M14 2v6h6";

const OTHER_FILE_TYPE = {
	id: "other",
	label: "fileTypeOther",
	extensions: [],
	iconPaths: [DOCUMENT, DOCUMENT_FOLD, "M8 13h8M8 17h5"],
} as const satisfies FileTypeDefinition;

export const FILE_TYPES = [
	{
		id: "markdown",
		label: "fileTypeMarkdown",
		extensions: ["md"],
		iconPaths: [DOCUMENT, DOCUMENT_FOLD, "M8 17v-6l4 4 4-4v6"],
	},
	{
		id: "json",
		label: "fileTypeJson",
		extensions: ["json"],
		iconPaths: [
			"M9 3H7a2 2 0 0 0-2 2v4a3 3 0 0 1-3 3 3 3 0 0 1 3 3v4a2 2 0 0 0 2 2h2",
			"M15 3h2a2 2 0 0 1 2 2v4a3 3 0 0 0 3 3 3 3 0 0 0-3 3v4a2 2 0 0 1-2 2h-2",
		],
	},
	{
		id: "image",
		label: "fileTypeImage",
		extensions: [
			"jpg",
			"jpeg",
			"png",
			"gif",
			"webp",
			"svg",
			"bmp",
			"avif",
			"apng",
			"ico",
			"tif",
			"tiff",
			"heic",
			"heif",
		],
		iconPaths: [
			"M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z",
			"m3 17 5-5 4 4 4-6 5 7M9 7a1 1 0 1 0-2 0 1 1 0 0 0 2 0",
		],
	},
	{
		id: "pdf",
		label: "fileTypePdf",
		extensions: ["pdf"],
		iconPaths: [
			DOCUMENT,
			DOCUMENT_FOLD,
			"M7 18v-6h1a1.5 1.5 0 0 1 0 3H7m4-3v6h1a3 3 0 0 0 0-6Zm6 6v-6h2m-2 3h2",
		],
	},
	{
		id: "script",
		label: "fileTypeScript",
		extensions: [
			"sh",
			"bash",
			"zsh",
			"fish",
			"ksh",
			"js",
			"cjs",
			"mjs",
			"jsx",
			"ps1",
			"psm1",
			"bat",
			"cmd",
			"ts",
			"cts",
			"mts",
			"tsx",
			"py",
			"pyw",
			"rb",
			"pl",
			"pm",
			"php",
			"lua",
		],
		iconPaths: [
			"M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z",
			"m7 8 4 4-4 4m6 0h4",
		],
	},
	OTHER_FILE_TYPE,
] as const satisfies readonly FileTypeDefinition[];

type FileType = (typeof FILE_TYPES)[number];
export type FileTypeId = FileType["id"];
const typesByExtension = new Map<string, FileType>(
	FILE_TYPES.flatMap((type) =>
		type.extensions.map((extension) => [extension, type] as const),
	),
);

/** Return the final lowercase extension, or an empty string for extensionless files. */
export function getFileExtension(path: string): string {
	const filename = path.slice(path.lastIndexOf("/") + 1);
	const separator = filename.lastIndexOf(".");
	return separator > 0 ? filename.slice(separator + 1).toLowerCase() : "";
}

/** Resolve the card type using the final filename extension. */
export function getFileType(path: string): FileType {
	return typesByExtension.get(getFileExtension(path)) ?? OTHER_FILE_TYPE;
}

/** Only Markdown filenames lose their extension. Keep explicit labels and folder names intact. */
export function displayTitle({
	label,
	path,
	kind,
}: {
	label?: string;
	path: string;
	kind: "file" | "folder";
}): string {
	if (label !== undefined) {
		return label;
	}
	const file = path.slice(path.lastIndexOf("/") + 1);
	return kind === "file" ? file.replace(/\.md$/i, "") : file;
}
