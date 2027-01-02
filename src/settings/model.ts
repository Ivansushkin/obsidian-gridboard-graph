import type { ModelKey } from "../ai/manifest";
import {
	cardModes,
	type CardMode,
	searchMode,
	defaultAiSearch,
	type AiSearchPreferences,
} from "./ai-search";
import {
	isLanguagePreference,
	type LanguagePreference,
	type Translate,
} from "../i18n";
import {
	EMPTY_COLOR_OVERRIDES,
	isColorOverrides,
	normalizeColorOverrides,
	type ColorOverrides,
} from "./palette";
import {
	DEFAULT_FILE_SORT_ORDER,
	isFileSortOrder,
	type FileSortOrder,
} from "../layout/file-sort";

export type FolderDisplayMode = "full" | "compact" | "folded";

export interface GridPreferences {
	enabled: boolean;
	exceptions: readonly string[];
	rootCollapsed: boolean;
}

export const DEFAULT_GRID_PREFERENCES: GridPreferences = {
	enabled: false,
	exceptions: [],
	rootCollapsed: false,
};

export interface GraphPreferences extends AiSearchPreferences {
	aiEnabledInstallId: string | null;
	aiBgeInstallId: string | null;
	aiPropertiesModel: ModelKey;
	grid: GridPreferences;
	language: LanguagePreference;
	layoutBalance: number;
	blockSpacing: number;
	gridColumns: number;
	colorOverrides: ColorOverrides;
	fullTextSearch: boolean;
	searchExcludedFolders: string[];
	fileSortOrder: FileSortOrder;
	collapsedFolders: string[];
	foldedFolders: string[];
	imagePreviews: boolean;
	showNoteProperties: boolean;
	notePropertyExceptions: string[];
	splitOnOpen: boolean;
	dismissedReleaseNotesVersion: string | null;
}

export type LayoutPreferences = Pick<
	GraphPreferences,
	"layoutBalance" | "blockSpacing" | "gridColumns"
>;

export type LayoutOptions = Pick<
	GraphPreferences,
	"imagePreviews" | "fileSortOrder" | "showNoteProperties" | "grid"
> & {
	notePropertyExceptions: readonly string[];
	collapsedFolders: readonly string[];
	foldedFolders: readonly string[];
};

export type LayoutPreferenceInput = Omit<LayoutPreferences, "gridColumns"> &
	Partial<Pick<LayoutPreferences, "gridColumns">>;

export interface SettingsSnapshot extends GraphPreferences {
	shared: boolean;
	scopeRevision: number;
	searchRevision: number;
}

export const DEFAULT_LAYOUT_BALANCE = 0;
export const DEFAULT_BLOCK_SPACING = 112;
export const GRID_COLUMNS_MIN = 3;
export const GRID_COLUMNS_MAX = 9;
export const DEFAULT_GRID_COLUMNS = GRID_COLUMNS_MIN;
export const BLOCK_SPACING_MIN = 0;
export const BLOCK_SPACING_MAX = 500;
export const BLOCK_SPACING_STEP = 4;
export const DEFAULT_FULL_TEXT_SEARCH = true;
export const DEFAULT_IMAGE_PREVIEWS = true;
export const DEFAULT_SHOW_NOTE_PROPERTIES = true;
export const DEFAULT_SPLIT_ON_OPEN = true;
export const LAYOUT_BALANCE_MIN = -100;
export const LAYOUT_BALANCE_MAX = 100;

function isFolderPath(value: unknown): value is string {
	return (
		typeof value === "string" &&
		value.length > 0 &&
		!value.startsWith("/") &&
		!value.endsWith("/") &&
		!value.includes("//")
	);
}

/** Retain valid exclusions in older profiles even if their order was not canonical. */
export function normalizeFolderPaths(paths: readonly string[]): string[] {
	return [...new Set(paths)].sort();
}

function isFolderPathSet(value: unknown): value is string[] {
	if (!Array.isArray(value)) {
		return false;
	}
	let previous = "";
	for (const path of value) {
		if (!isFolderPath(path) || path <= previous) {
			return false;
		}
		previous = path;
	}
	return true;
}

function isGridPreferences(value: unknown): value is GridPreferences {
	if (!value || typeof value !== "object") {
		return false;
	}
	const grid = value as Partial<GridPreferences>;
	return (
		typeof grid.enabled === "boolean" &&
		typeof grid.rootCollapsed === "boolean" &&
		isFolderPathSet(grid.exceptions)
	);
}

/** Compare the selected grid mode and density across snapshots. */
export function sameGridPreferences(
	a: GridPreferences,
	b: GridPreferences,
): boolean {
	return (
		a === b ||
		(a.enabled === b.enabled &&
			a.rootCollapsed === b.rootCollapsed &&
			sameFolderPaths(a.exceptions, b.exceptions))
	);
}

/** Resolve a folder override against the shared default mode. */
export function isGridEnabled(grid: GridPreferences, path: string): boolean {
	return grid.enabled !== grid.exceptions.includes(path);
}

/** Set one folder's mode, or set the default and reset folder overrides. */
export function updateGridMode(
	grid: GridPreferences,
	enabled: boolean,
	path?: string,
): GridPreferences {
	return path === undefined
		? { ...grid, enabled, exceptions: [] }
		: {
				...grid,
				exceptions: updateCollapsedFolders(
					grid.exceptions,
					[path],
					enabled !== grid.enabled,
				),
			};
}

export type PropertyOptions = Pick<
	LayoutOptions,
	"showNoteProperties" | "notePropertyExceptions"
>;

/** Resolve only the immediate folder, keeping root notes on the global default. */
export function propertyModeFor({
	showNoteProperties,
	notePropertyExceptions,
}: PropertyOptions): (path: string) => boolean {
	const exceptions = new Set(notePropertyExceptions);
	return (path) => showNoteProperties !== exceptions.has(path);
}

/** Global changes clear all overrides. Local changes merge with the current snapshot. */
export function updatePropertyMode(
	current: PropertyOptions,
	enabled: boolean,
	path?: string,
) {
	return path === undefined
		? { showNoteProperties: enabled, notePropertyExceptions: [] }
		: {
				notePropertyExceptions: updateCollapsedFolders(
					current.notePropertyExceptions,
					[path],
					enabled !== current.showNoteProperties,
				),
			};
}

/** Compare canonical path selections across settings and worker snapshots. */
export function sameFolderPaths(
	a: readonly string[],
	b: readonly string[],
): boolean {
	return (
		a === b ||
		(a.length === b.length && a.every((path, i) => path === b[i]))
	);
}

/** Apply a folder action to the current selection, preserving every unrelated path. */
export function updateCollapsedFolders(
	current: readonly string[],
	paths: readonly string[],
	collapsed: boolean,
): string[] {
	const selected = new Set(current);
	for (const path of paths) {
		if (!isFolderPath(path)) {
			throw new Error("Invalid folder path");
		}
		if (collapsed) {
			selected.add(path);
		} else {
			selected.delete(path);
		}
	}
	return [...selected].sort();
}

/** Update only the targeted paths, retaining card density while a folder is hidden. */
export function updateFolderDisplay(
	current: Pick<LayoutOptions, "collapsedFolders" | "foldedFolders" | "grid">,
	paths: readonly string[],
	mode: FolderDisplayMode,
	updateRoot = false,
) {
	if (mode !== "full" && mode !== "compact" && mode !== "folded") {
		throw new Error("Invalid folder display mode");
	}
	const folded = mode === "folded";
	const compact = mode === "compact";
	return {
		foldedFolders: updateCollapsedFolders(
			current.foldedFolders,
			paths,
			folded,
		),
		collapsedFolders: folded
			? [...current.collapsedFolders]
			: updateCollapsedFolders(current.collapsedFolders, paths, compact),
		grid:
			updateRoot && !folded
				? { ...current.grid, rootCollapsed: compact }
				: current.grid,
	};
}

/** Accept whole-number positions within the symmetric balance slider. */
export function isLayoutBalance(value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= LAYOUT_BALANCE_MIN &&
		value <= LAYOUT_BALANCE_MAX
	);
}

/** Accept spacing positions supported by both graph and Obsidian sliders. */
export function isGridColumns(value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= GRID_COLUMNS_MIN &&
		value <= GRID_COLUMNS_MAX
	);
}

export function isBlockSpacing(value: unknown): value is number {
	return (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= BLOCK_SPACING_MIN &&
		value <= BLOCK_SPACING_MAX &&
		value % BLOCK_SPACING_STEP === 0
	);
}

const installation = {
	defaultValue: null,
	isValid: (value: unknown): value is string | null =>
		value === null ||
		(typeof value === "string" && value.length > 0 && value.length <= 64),
};
const assignment = {
	defaultValue: "blink" as const,
	isValid: (value: unknown): value is ModelKey =>
		value === "blink" || value === "bge",
};

const preferenceDefinitions: {
	[Key in keyof GraphPreferences]: {
		defaultValue: GraphPreferences[Key];
		isValid: (value: unknown) => value is GraphPreferences[Key];
		normalize?: (value: unknown) => GraphPreferences[Key];
	};
} = {
	aiSearchMode: {
		defaultValue: defaultAiSearch.aiSearchMode,
		isValid: (v): v is AiSearchPreferences["aiSearchMode"] =>
			searchMode(v) !== undefined,
	},
	aiCardMode: {
		defaultValue: defaultAiSearch.aiCardMode,
		isValid: (value): value is CardMode =>
			cardModes.some((mode) => mode === value),
	},
	aiSearchPreferExact: {
		defaultValue: defaultAiSearch.aiSearchPreferExact,
		isValid: (v): v is boolean => typeof v === "boolean",
	},
	aiEnabledInstallId: installation,
	aiBgeInstallId: installation,
	aiPropertiesModel: assignment,
	language: { defaultValue: "system", isValid: isLanguagePreference },
	gridColumns: { defaultValue: DEFAULT_GRID_COLUMNS, isValid: isGridColumns },
	blockSpacing: {
		defaultValue: DEFAULT_BLOCK_SPACING,
		isValid: isBlockSpacing,
	},
	colorOverrides: {
		defaultValue: EMPTY_COLOR_OVERRIDES,
		isValid: isColorOverrides,
		normalize: normalizeColorOverrides,
	},
	fullTextSearch: {
		defaultValue: DEFAULT_FULL_TEXT_SEARCH,
		isValid: (value): value is boolean => typeof value === "boolean",
	},
	searchExcludedFolders: {
		defaultValue: [],
		isValid: isFolderPathSet,
		normalize: (value) =>
			isFolderPathSet(value)
				? value
				: Array.isArray(value)
					? normalizeFolderPaths(value.filter(isFolderPath))
					: [],
	},
	fileSortOrder: {
		defaultValue: DEFAULT_FILE_SORT_ORDER,
		isValid: isFileSortOrder,
	},
	imagePreviews: {
		defaultValue: DEFAULT_IMAGE_PREVIEWS,
		isValid: (value): value is boolean => typeof value === "boolean",
	},
	notePropertyExceptions: {
		get defaultValue() {
			return [];
		},
		isValid: isFolderPathSet,
	},
	showNoteProperties: {
		defaultValue: DEFAULT_SHOW_NOTE_PROPERTIES,
		isValid: (value): value is boolean => typeof value === "boolean",
	},
	splitOnOpen: {
		defaultValue: DEFAULT_SPLIT_ON_OPEN,
		isValid: (value): value is boolean => typeof value === "boolean",
	},
	dismissedReleaseNotesVersion: {
		defaultValue: null,
		isValid: (value): value is string | null =>
			value === null ||
			(typeof value === "string" &&
				value.length > 0 &&
				value.trim() === value),
	},
	grid: {
		defaultValue: DEFAULT_GRID_PREFERENCES,
		isValid: isGridPreferences,
	},
	collapsedFolders: {
		get defaultValue() {
			return [];
		},
		isValid: isFolderPathSet,
	},
	foldedFolders: {
		get defaultValue() {
			return [];
		},
		isValid: isFolderPathSet,
	},
	layoutBalance: {
		defaultValue: DEFAULT_LAYOUT_BALANCE,
		isValid: isLayoutBalance,
	},
};

const preferenceKeys = Object.keys(
	preferenceDefinitions,
) as (keyof GraphPreferences)[];

/** Recover independently from invalid persisted fields without discarding valid preferences. */
export function normalizePreferences(value: unknown): GraphPreferences {
	const fields =
		value && typeof value === "object"
			? (value as Partial<Record<keyof GraphPreferences, unknown>>)
			: {};
	const normalized = {} as GraphPreferences;
	preferenceKeys.forEach(<Key extends keyof GraphPreferences>(key: Key) => {
		const field = fields[key];
		const definition = preferenceDefinitions[key];
		if (definition.normalize) {
			normalized[key] = definition.normalize(field);
		} else {
			normalized[key] = definition.isValid(field)
				? field
				: definition.defaultValue;
		}
	});
	return normalized;
}

/** Keep only declared preferences and reject invalid values before opening a transaction. */
export function validatePreferencesPatch(
	patch: Partial<GraphPreferences>,
): Partial<GraphPreferences> {
	const changes: Partial<GraphPreferences> = {};
	preferenceKeys.forEach(<Key extends keyof GraphPreferences>(key: Key) => {
		if (!Object.hasOwn(patch, key)) {
			return;
		}
		const value = patch[key];
		if (!preferenceDefinitions[key].isValid(value)) {
			throw new Error(`Invalid ${key} preference`);
		}
		changes[key] = value;
	});
	return changes;
}

/** Describe the desired shape without implying a number of block columns. */
export function formatLayoutBalance(value: number, t: Translate): string {
	if (value === LAYOUT_BALANCE_MIN) {
		return t("balanceColumn");
	}
	if (value === LAYOUT_BALANCE_MAX) {
		return t("balanceRow");
	}
	if (value === 0) {
		return t("balanceSquare");
	}
	return t(value < 0 ? "balanceTaller" : "balanceWider", {
		value: Math.abs(value),
	});
}
