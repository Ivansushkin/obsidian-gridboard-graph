import type { Messages, Translate } from "../i18n";
import {
	BLOCK_SPACING_MAX,
	BLOCK_SPACING_MIN,
	BLOCK_SPACING_STEP,
	LAYOUT_BALANCE_MAX,
	LAYOUT_BALANCE_MIN,
	formatLayoutBalance,
	type LayoutPreferences,
} from "./model";

export type LayoutSliderKey = keyof LayoutPreferences;

interface LayoutSlider {
	min: number;
	max: number;
	step: number;
	description: keyof Messages;
	format: (value: number, t: Translate) => string;
}

/** Describe the same two controls in the graph toolbar and the Obsidian settings tab. */
export const layoutSliders = {
	layoutBalance: {
		min: LAYOUT_BALANCE_MIN,
		max: LAYOUT_BALANCE_MAX,
		step: 1,
		description: "layoutBalanceDescription",
		format: formatLayoutBalance,
	},
	blockSpacing: {
		min: BLOCK_SPACING_MIN,
		max: BLOCK_SPACING_MAX,
		step: BLOCK_SPACING_STEP,
		description: "blockSpacingDescription",
		format: (value, t) => t("blockSpacingValue", { value }),
	},
} satisfies Record<LayoutSliderKey, LayoutSlider>;
