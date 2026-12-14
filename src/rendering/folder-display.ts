import type { Messages, Translate } from "../i18n";
import type { FolderDisplayMode } from "../settings/model";
import type { GraphDom } from "./dom";

const modes = ["full", "compact", "folded"] as const;
const labels = {
	full: ["displayFull", "displayFullAll"],
	compact: ["displayCompact", "displayCompactAll"],
	folded: ["displayHide", "displayHideAll"],
} as const satisfies Record<FolderDisplayMode, readonly (keyof Messages)[]>;

/** Reuse the same three native controls in the toolbar and each folder header. */
export class FolderDisplayControls {
	readonly element: HTMLDivElement;
	readonly buttons: readonly HTMLButtonElement[];

	constructor(
		dom: GraphDom,
		parent: HTMLElement,
		private readonly t: Translate,
		private readonly folderPath?: string,
	) {
		const global = folderPath === undefined;
		this.element = dom.html(
			"div",
			global ? "gg-density-panel" : "gg-folder-display",
			parent,
		);
		this.element.setAttribute("role", "group");
		this.buttons = modes.map((mode) => {
			const button = dom.html(
				"button",
				global
					? "gg-button gg-density-toggle gg-display-option"
					: "gg-folder-toggle gg-display-option",
				this.element,
			);
			button.type = "button";
			button.dataset.displayMode = mode;
			if (!global) {
				button.tabIndex = -1;
			}
			dom.addDensityIcon(button, mode, global ? 18 : 16);
			return button;
		});
		this.localize();
	}

	localize(): void {
		const global = this.folderPath === undefined;
		this.element.setAttribute(
			"aria-label",
			this.t(global ? "displayGraph" : "displayFolder"),
		);
		for (const [index, button] of this.buttons.entries()) {
			const label = this.t(labels[modes[index]!][global ? 1 : 0]);
			button.title = label;
			button.setAttribute(
				"aria-label",
				global ? label : `${label} — ${this.folderPath}`,
			);
		}
	}

	button(mode: FolderDisplayMode): HTMLButtonElement {
		return this.buttons[modes.indexOf(mode)]!;
	}

	/** Resolve only enabled options in this group, including clicks on their glyphs. */
	modeAt(target: EventTarget | null): FolderDisplayMode | undefined {
		const button = (target as Element | null)?.closest<HTMLButtonElement>(
			"button[data-display-mode]",
		);
		if (!button || button.getAttribute("aria-disabled") === "true") {
			return;
		}
		return modes[this.buttons.indexOf(button)];
	}

	sync(
		mode: FolderDisplayMode | undefined,
		grid: boolean,
		canChangeDensity: boolean,
		canHide: boolean,
	): void {
		const layout = grid ? "grid" : "list";
		if (this.element.dataset.displayLayout !== layout) {
			this.element.dataset.displayLayout = layout;
		}
		for (const [index, button] of this.buttons.entries()) {
			const option = modes[index];
			const disabled = option === "folded" ? !canHide : !canChangeDensity;
			this.setFlag(button, "aria-pressed", option === mode);
			this.setFlag(button, "aria-disabled", disabled);
		}
	}

	private setFlag(
		button: HTMLButtonElement,
		name: string,
		value: boolean,
	): void {
		const flag = String(value);
		if (button.getAttribute(name) !== flag) {
			button.setAttribute(name, flag);
		}
	}
}
