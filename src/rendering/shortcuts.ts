import { GraphDom } from "./dom";
import type { Messages } from "../i18n";

interface ShortcutBinding {
	key: string;
	code?: string;
	shift?: boolean;
}

const graphShortcuts: Record<
	"fit" | "fitPins" | "clearPins",
	{ label: keyof Messages; bindings: readonly ShortcutBinding[] }
> = {
	fit: {
		label: "fitDescription",
		bindings: [{ key: "1", code: "Digit1", shift: true }, { key: "0" }],
	},
	fitPins: {
		label: "fitPinsDescription",
		bindings: [{ key: "2", code: "Digit2", shift: true }],
	},
	clearPins: {
		label: "clearPins",
		bindings: [{ key: "Backspace", shift: true }],
	},
};

export type GraphShortcut = keyof typeof graphShortcuts;

/** Present the same physical keys in settings, tooltips, and accessibility metadata. */
export function graphShortcut(action: GraphShortcut): ShortcutReference {
	const { label, bindings } = graphShortcuts[action];
	return {
		label,
		keys: bindings.map(({ key, shift }) => (shift ? `Shift+${key}` : key)),
	};
}

/** Recognize graph-local commands before a shifted digit is interpreted as punctuation. */
export function matchGraphShortcut(
	event: KeyboardEvent,
): GraphShortcut | undefined {
	if (
		event.defaultPrevented ||
		event.isComposing ||
		event.repeat ||
		event.altKey ||
		event.ctrlKey ||
		event.metaKey
	) {
		return;
	}
	return (Object.keys(graphShortcuts) as GraphShortcut[]).find((action) =>
		graphShortcuts[action].bindings.some(
			({ key, code, shift = false }) =>
				event.shiftKey === shift &&
				(code ? event.code === code : event.key === key),
		),
	);
}

interface ShortcutReference {
	label: keyof Messages;
	keys: readonly string[];
	featured?: boolean;
}

export const GRAPH_SHORTCUT_REFERENCE: readonly ShortcutReference[] = [
	{ label: "shortcutMove", keys: ["Shift + D&D"], featured: true },
	graphShortcut("fit"),
	{ ...graphShortcut("fitPins"), label: "shortcutFitSelection" },
	graphShortcut("clearPins"),
	{
		label: "shortcutFocusSearch",
		keys: ["Cmd+F", "Ctrl+F"],
	},
	{ label: "shortcutFirstMatch", keys: ["Enter"] },
	{ label: "shortcutNavigate", keys: ["←", "↑", "↓", "→"] },
	{ label: "shortcutFirstLast", keys: ["Home", "End"] },
	{ label: "shortcutTab", keys: ["Tab", "Shift+Tab"] },
	{ label: "shortcutActivate", keys: ["Enter", "Space"] },
	{
		label: "shortcutOpenTab",
		keys: ["Cmd+Enter", "Ctrl+Enter"],
	},
	{ label: "shortcutTogglePin", keys: ["Space"] },
	{
		label: "shortcutContextMenu",
		keys: ["Shift+F10", "Menu"],
	},
	{ label: "shortcutEscape", keys: ["Esc"] },
	{ label: "shortcutEscapeSearch", keys: ["Esc"] },
	{ label: "shortcutCancelLayout", keys: ["Esc"] },
	{
		label: "shortcutPan",
		keys: ["Shift+←", "Shift+↑", "Shift+↓", "Shift+→"],
	},
	{ label: "zoomIn", keys: ["+", "="] },
	{ label: "zoomOut", keys: ["−"] },
	{ label: "shortcutSortMenu", keys: ["↑", "↓", "Home", "End"] },
];

/** Use the same keycaps in the graph and in Obsidian's plugin settings. */
export function renderShortcutKeys(
	parent: HTMLElement,
	{ keys, featured }: ShortcutReference,
): void {
	const group = GraphDom.mount(parent, "span", "gg-shortcut-keys");
	if (featured) {
		group.classList.add("gg-shortcut-featured");
	}
	for (const key of keys) {
		GraphDom.mount(group, "kbd", "gg-shortcut-key").textContent = key;
	}
}
