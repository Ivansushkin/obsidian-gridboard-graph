import type { ModelKey } from "../ai/manifest";

export const modes = ["hybrid", "textOnly", "semantic"] as const;
export const cardModes = ["auto", "manual", "off"] as const;
export type CardMode = (typeof cardModes)[number];
export interface AiSearchPreferences {
	aiSearchMode: (typeof modes)[number];
	aiCardMode: CardMode;
	aiSearchPreferExact: boolean;
}
export const defaultAiSearch: AiSearchPreferences = {
	aiSearchMode: "hybrid",
	aiCardMode: "auto",
	aiSearchPreferExact: true,
};

export function searchMode(value: unknown) {
	return modes.find((mode) => mode === value);
}

/** A text-only list can still have an independent quote card. */
export function usesModel(options: AiSearchPreferences, model: ModelKey) {
	return model === "blink"
		? options.aiSearchMode !== "textOnly"
		: options.aiCardMode !== "off";
}

export type ChangeAiSearch = (
	patch: Partial<AiSearchPreferences>,
	scope: number,
) => void;
