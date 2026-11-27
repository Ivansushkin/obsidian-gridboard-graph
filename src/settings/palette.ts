import { FILE_TYPES, type FileTypeId } from "../file-types";

export type PaletteTheme = "light" | "dark";
export type PaletteSlot = "folder" | FileTypeId;
type Palette = Readonly<Partial<Record<PaletteSlot, string>>>;
export type ColorOverrides = Readonly<Record<PaletteTheme, Palette>>;

export const PALETTE_THEMES = ["light", "dark"] as const;
export const PALETTE_SLOTS: readonly PaletteSlot[] = [
	"folder",
	...FILE_TYPES.map(({ id }) => id),
];
export const EMPTY_COLOR_OVERRIDES: ColorOverrides = Object.freeze({
	light: Object.freeze({}),
	dark: Object.freeze({}),
});

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isPaletteTheme(value: unknown): value is PaletteTheme {
	return value === "light" || value === "dark";
}

export function isPaletteSlot(value: unknown): value is PaletteSlot {
	return PALETTE_SLOTS.some((slot) => slot === value);
}

/** Accept opaque RGB colors supported by native color inputs. */
export function isHexColor(value: unknown): value is string {
	return typeof value === "string" && /^#[0-9a-f]{6}$/iu.test(value);
}

function isPalette(value: unknown): value is Palette {
	return (
		isRecord(value) &&
		Object.entries(value).every(
			([slot, color]) => isPaletteSlot(slot) && isHexColor(color),
		)
	);
}

export function isColorOverrides(value: unknown): value is ColorOverrides {
	return (
		isRecord(value) &&
		Object.keys(value).length === PALETTE_THEMES.length &&
		PALETTE_THEMES.every(
			(theme) => Object.hasOwn(value, theme) && isPalette(value[theme]),
		)
	);
}

function normalizePalette(value: unknown): Palette {
	if (!isRecord(value)) {
		return {};
	}
	return Object.fromEntries(
		Object.entries(value).filter(
			([slot, color]) => isPaletteSlot(slot) && isHexColor(color),
		),
	);
}

/** Retain valid overrides independently when part of a stored palette is invalid. */
export function normalizeColorOverrides(value: unknown): ColorOverrides {
	if (isColorOverrides(value)) {
		return value;
	}
	if (!isRecord(value)) {
		return EMPTY_COLOR_OVERRIDES;
	}
	return {
		light: normalizePalette(value.light),
		dark: normalizePalette(value.dark),
	};
}
