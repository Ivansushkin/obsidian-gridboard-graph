import { createAiSettings } from "./ai-settings";
import type { ChangeAiSearch } from "../settings/ai-search";
import { FILE_TYPES } from "../file-types";
import type { Messages, Translate } from "../i18n";
import type { FileSortOrder } from "../layout/file-sort";
import type { FolderDisplayMode, LayoutPreferences } from "../settings/model";
import type { SearchHit, SearchMatch, SearchResults } from "../search/types";
import { SearchDropdown, type SearchActions } from "./search-results";
import {
	layoutSliders,
	type LayoutSliderKey,
} from "../settings/layout-sliders";
import type { AiActions } from "../ai/manager";
import { GraphDom } from "./dom";
import { FileSortMenu } from "./file-sort-menu";
import { FolderDisplayControls } from "./folder-display";
import { PaletteControls } from "./palette-controls";
import { GraphPanels } from "./panels";
import { graphShortcut, type GraphShortcut } from "./shortcuts";
import type { SelectionFitTarget } from "./svg-scene";
import type { PaletteSlot, PaletteTheme } from "../settings/palette";

interface ControlActions extends SearchActions {
	changeAiSearch?: ChangeAiSearch;
	ai?: AiActions;
	imagePreviews: (enabled: boolean) => void;
	showNoteProperties: (enabled: boolean) => void;
	splitOnOpen?: (enabled: boolean) => void;
	dismissReleaseNotes?: () => Promise<void> | void;
	fileSortOrder(value: FileSortOrder): void;
	setPaletteColor(
		theme: PaletteTheme,
		slot: PaletteSlot,
		value: string,
	): void;
	resetPalette(theme: PaletteTheme): void;
	folders(mode: FolderDisplayMode): void;
	grid(enabled: boolean): void;
	panel(expanded: boolean): void;
	input(key: LayoutSliderKey, value: number): void;
	change(key: LayoutSliderKey, value: number): void;
	zoom(factor: number): void;
	fit(): void;
	fitPins(): void;
	clearPins(): void;
}

export interface GraphDisplayStatus {
	mode?: FolderDisplayMode;
	hasFolders: boolean;
	hasFiles: boolean;
}

/** Render the toolbar, panel and accessible labels without replacing focused controls. */
export class GraphControls {
	readonly viewport: HTMLElement;
	readonly aiSettings?: ReturnType<typeof createAiSettings>;
	readonly overlay: HTMLElement;
	readonly searchPanel: HTMLElement;
	readonly zoomLabel: HTMLElement;
	readonly palette: PaletteControls;
	private readonly layoutStatus: HTMLElement;
	readonly searchDropdown: SearchDropdown;
	private readonly empty: HTMLElement;
	private readonly labels: (() => void)[] = [];
	private readonly searchInput: HTMLInputElement;
	private readonly sliders = new Map<
		LayoutSliderKey,
		{ input: HTMLInputElement; output: HTMLOutputElement }
	>();
	readonly panels: GraphPanels;
	private readonly imagePreviewsToggle: HTMLButtonElement;
	private readonly notePropertiesToggle: HTMLButtonElement;
	private readonly splitOnOpenToggle?: HTMLButtonElement;
	private readonly fileSortMenu: FileSortMenu;
	private readonly displayControls: FolderDisplayControls;
	private readonly gridToggle: HTMLButtonElement;
	private readonly propertiesButton: HTMLButtonElement;
	private readonly clearPins: HTMLButtonElement;
	private readonly fit: HTMLButtonElement;
	private readonly fitPins: HTMLButtonElement;
	private fitLabel?: "fitSplitFolder" | "fitSplitFile";
	private displayStatus: GraphDisplayStatus = {
		hasFolders: false,
		hasFiles: false,
	};
	private gridIcons = false;
	private editable = true;

	constructor(
		private readonly dom: GraphDom,
		scene: SVGSVGElement,
		markerId: string,
		private readonly actions: ControlActions,
		private readonly t: Translate,
		private readonly signal: AbortSignal,
	) {
		this.viewport = this.dom.html("div", "gg-viewport", this.dom.root);
		const controls = this.dom.html("div", "gg-controls", this.viewport);
		this.overlay = controls;
		const buttons = this.dom.html("div", "gg-view-buttons", controls);
		const quickActionsPanel = this.dom.html(
			"div",
			"gg-quick-actions-panel",
			buttons,
		);
		this.gridToggle = this.button(quickActionsPanel, "", undefined, () => {
			if (this.editable) {
				this.actions.grid(
					this.gridToggle.getAttribute("aria-pressed") !== "true",
				);
			}
		});
		this.gridToggle.classList.add("gg-grid-toggle");
		this.gridToggle.setAttribute("aria-pressed", "false");
		this.dom.addGridIcon(this.gridToggle, 18);
		this.propertiesButton = this.button(
			quickActionsPanel,
			"",
			undefined,
			() => {
				if (this.editable) {
					this.actions.showNoteProperties(
						this.propertiesButton.getAttribute("aria-pressed") !==
							"true",
					);
				}
			},
		);
		this.propertiesButton.classList.add("gg-properties-button");
		this.label(this.propertiesButton, "showNoteProperties", "aria-label");
		const fields = this.dom.strokeIcon(1.8);
		fields.append(
			this.dom.vector("path", { d: "M10 5h10 M10 12h7 M10 19h10" }),
			this.dom.vector("path", {
				class: "gg-properties-markers",
				d: "M3 3.5h3v3H3z M3 10.5h3v3H3z M3 17.5h3v3H3z",
				"stroke-width": "1.45",
			}),
		);
		this.propertiesButton.append(fields);
		this.displayControls = new FolderDisplayControls(
			this.dom,
			quickActionsPanel,
			this.t,
		);
		this.displayControls.element.addEventListener(
			"click",
			(event) => {
				const mode = this.displayControls.modeAt(event.target);
				if (mode) {
					this.actions.folders(mode);
				}
			},
			{ signal },
		);
		this.updateDisplayControls();
		this.fileSortMenu = new FileSortMenu(
			this.dom,
			quickActionsPanel,
			controls,
			markerId,
			this.t,
			(order) => this.actions.fileSortOrder(order),
			this.signal,
		);
		this.clearPins = this.shortcutButton(quickActionsPanel, "clearPins");
		this.clearPins.classList.add("gg-clear-pins");
		const clearPinsIcon = this.dom.strokeIcon(1.8);
		clearPinsIcon.append(
			this.dom.vector("path", {
				d: "M10 3h5v5l3 4v2h-3M9 8l-3 4v2h3m3 3v4M3 3l18 18",
			}),
		);
		this.clearPins.append(clearPinsIcon);
		this.searchPanel = this.dom.html("div", "gg-search-panel", buttons);
		const field = this.dom.html("div", "gg-search-field", this.searchPanel);
		this.searchInput = this.dom.html("input", "gg-search", field);
		field.setAttribute("role", "search");
		this.searchInput.type = "search";
		this.label(this.searchInput, "searchPlaceholder", "placeholder");
		this.label(this.searchInput, "searchLabel", "aria-label");
		const clear = this.button(field, "", "clearSearch", () =>
			this.searchDropdown.clear(),
		);
		clear.classList.add("gg-search-clear");
		clear.append(this.dom.closeIcon());
		this.searchDropdown = new SearchDropdown(
			this.dom,
			field,
			this.searchInput,
			markerId,
			this.actions,
			this.t,
			this.signal,
		);
		const zoom = this.dom.html("div", "gg-zoom-controls", buttons);
		this.panels = new GraphPanels(
			dom,
			this.viewport,
			buttons,
			zoom,
			this.searchPanel,
			markerId,
			t,
			signal,
			(open) => {
				if (open) {
					this.palette.refreshTheme(true);
				}
				actions.panel(open);
			},
			actions.dismissReleaseNotes,
			actions.ai,
		);
		const scale = this.dom.html("div", "gg-zoom-level", zoom);
		this.button(scale, "+", "zoomIn", () => this.actions.zoom(1.2));
		this.zoomLabel = this.dom.html("span", "gg-zoom-label", scale);
		this.button(scale, "−", "zoomOut", () => this.actions.zoom(1 / 1.2));
		this.fit = this.shortcutButton(zoom, "fit");
		this.addFitIcon(this.fit, false);
		this.fitPins = this.shortcutButton(zoom, "fitPins");
		this.fitPins.classList.add("gg-fit-pins");
		this.addFitIcon(this.fitPins, true);
		this.setPinAvailability(false);
		if (actions.changeAiSearch) {
			this.aiSettings = createAiSettings(
				this.panels.settings.body,
				t,
				actions.changeAiSearch,
			);
		}
		const layoutSettings = this.addSettingsSection("settingsLayout");
		this.addSlider(layoutSettings, "layoutBalance");
		this.addSlider(layoutSettings, "blockSpacing");
		this.addSlider(layoutSettings, "gridColumns");
		const displaySettings = this.addSettingsSection("settingsDisplay");
		this.imagePreviewsToggle = this.addSwitch(
			displaySettings,
			"imagePreviews",
			"gg-image-previews-toggle",
			actions.imagePreviews,
		);
		this.label(
			this.imagePreviewsToggle,
			"imagePreviewsDescription",
			"title",
		);
		this.notePropertiesToggle = this.addSwitch(
			displaySettings,
			"showNoteProperties",
			"gg-note-properties-toggle",
			actions.showNoteProperties,
		);
		this.label(
			this.notePropertiesToggle,
			"showNotePropertiesDescription",
			"title",
		);
		if (actions.splitOnOpen) {
			const behaviorSettings =
				this.addSettingsSection("settingsBehavior");
			this.splitOnOpenToggle = this.addSwitch(
				behaviorSettings,
				"splitOnOpen",
				"gg-split-on-open-toggle",
				actions.splitOnOpen,
			);
		}
		const palette = this.addSettingsSection("settingsColors");
		palette.classList.add("gg-file-color-settings");
		const paletteTheme = this.dom.html("p", "gg-palette-theme", palette);
		this.palette = new PaletteControls(
			this.dom.root,
			{
				setColor: (theme, slot, value) =>
					actions.setPaletteColor(theme, slot, value),
				reset: (theme) => actions.resetPalette(theme),
			},
			this.t,
			(text) => {
				paletteTheme.textContent = text;
				this.refreshDisplaySurfaces();
			},
		);
		const folderColorInput = this.addColorPicker(palette, "folderColor");
		folderColorInput.classList.add("gg-folder-color");
		this.label(folderColorInput, "folderColorDescription", "title");
		this.palette.bindColor(folderColorInput, "folder");
		for (const { id, label } of FILE_TYPES) {
			const input = this.addColorPicker(palette, label);
			input.dataset.fileColor = id;
			this.palette.bindColor(input, id);
		}
		const reset = this.dom.html("button", "gg-button", palette);
		reset.type = "button";
		this.palette.bindReset(reset);
		this.viewport.append(scene);
		this.label(scene, "canvasLabel", "aria-label");
		this.empty = this.dom.html("div", "gg-empty", this.viewport);
		this.label(this.empty, "emptyGraph");
		this.layoutStatus = this.dom.html(
			"div",
			"gg-layout-status",
			this.viewport,
		);
		this.layoutStatus.setAttribute("role", "status");
	}

	/** Resolve translucent theme colors over the painted backgrounds behind the graph. */
	private refreshDisplaySurfaces(): void {
		const root = this.dom.root;
		const window = root.ownerDocument.defaultView;
		const canvas = GraphDom.canvas(root);
		canvas.width = canvas.height = 1;
		const context = canvas.getContext("2d", { willReadFrequently: true });
		if (!window || !context) {
			return;
		}
		const style = window.getComputedStyle(root);
		const paint = (color: string) => {
			if (color.trim()) {
				context.fillStyle = color;
				context.fillRect(0, 0, 1, 1);
			}
		};
		const sample = () => context.getImageData(0, 0, 1, 1).data;
		const rgb = ([red, green, blue]: Uint8ClampedArray) =>
			`rgb(${red} ${green} ${blue})`;
		const setSurface = (name: string, value: string) => {
			if (root.style.getPropertyValue(name) !== value) {
				root.style.setProperty(name, value);
			}
		};
		paint(style.backgroundColor);
		const translucent = sample()[3] !== 255;
		if (translucent) {
			context.globalCompositeOperation = "destination-over";
			for (
				let parent = root.parentElement;
				parent && sample()[3] !== 255;
				parent = parent.parentElement
			) {
				paint(window.getComputedStyle(parent).backgroundColor);
			}
			paint(style.getPropertyValue("--color-base-00"));
			paint(style.getPropertyValue("--gg-fallback-bg"));
		}
		const canvasSurface = rgb(sample());
		context.globalCompositeOperation = "source-over";
		context.clearRect(0, 0, 1, 1);
		paint(style.getPropertyValue("--gg-panel"));
		const translucentPanel = sample()[3] !== 255;
		if (translucentPanel) {
			context.globalCompositeOperation = "destination-over";
			paint(canvasSurface);
		}
		const panelSurface = translucentPanel ? rgb(sample()) : "";
		setSurface("--gg-canvas-surface", translucent ? canvasSurface : "");
		setSurface("--gg-display-surface", panelSurface);
	}

	setSearchResults(results: SearchResults): void {
		this.searchDropdown.update(results);
	}

	/** Return to the exact result when the graph cannot display its target. */
	restoreSearchSelection(hit: SearchHit, match?: SearchMatch): void {
		if (this.focusSearch()) {
			this.searchDropdown.restoreSelection(hit, match);
		}
		this.layoutStatus.textContent =
			hit.kind === "folder" ? this.t("searchFolderUnavailable") : "";
	}

	/** Reveal search on short viewports before giving its field keyboard focus. */
	focusSearch(): boolean {
		const document = this.searchInput.ownerDocument;
		if (
			document.defaultView?.getComputedStyle(this.searchInput)
				.visibility === "hidden"
		) {
			this.panels.dismissForFocus();
		}
		this.searchInput.focus({ preventScroll: true });
		this.searchDropdown.show();
		return document.activeElement === this.searchInput;
	}

	/** Attach a labeled native color input to the panel lifecycle. */
	private addColorPicker(
		parent: HTMLElement,
		label: keyof Messages,
	): HTMLInputElement {
		const row = this.dom.html("label", "gg-color-control", parent);
		this.label(this.dom.html("span", "", row), label);
		const input = this.dom.html("input", "gg-color-picker", row);
		input.type = "color";
		this.label(input, label, "aria-label");
		return input;
	}

	/** Keep each group independently collapsible across panel toggles. */
	private addSettingsSection(
		key:
			| "settingsLayout"
			| "settingsDisplay"
			| "settingsBehavior"
			| "settingsColors",
	): HTMLElement {
		const section = this.dom.html(
			"details",
			"gg-settings-section",
			this.panels.settings.body,
		);
		const heading = this.dom.html(
			"summary",
			"gg-settings-heading",
			section,
		);
		this.label(heading, key);
		return this.dom.html("div", "gg-settings-fields", section);
	}

	/** Keep a switch focusable while saving and flip only its confirmed value. */
	private addSwitch(
		parent: HTMLElement,
		key: "imagePreviews" | "showNoteProperties" | "splitOnOpen",
		className: string,
		change: (enabled: boolean) => void,
	): HTMLButtonElement {
		const button = this.button(parent, "", undefined, () => {
			if (this.editable) {
				change(button.getAttribute("aria-checked") !== "true");
			}
		});
		button.classList.add("gg-settings-switch", className);
		button.setAttribute("role", "switch");
		button.setAttribute("aria-checked", "false");
		this.label(button, key);
		this.label(button, key, "aria-label");
		return button;
	}

	private addSlider(parent: HTMLElement, key: LayoutSliderKey): void {
		const spacing = key === "blockSpacing";
		const spec = layoutSliders[key];
		const wrapper = this.dom.html(
			"label",
			spacing
				? "gg-balance-control gg-spacing-control"
				: "gg-balance-control",
			parent,
		);
		this.label(this.dom.html("span", "", wrapper), key);
		const input = this.dom.html(
			"input",
			spacing
				? "gg-block-spacing"
				: key === "gridColumns"
					? "gg-grid-columns"
					: "gg-layout-balance",
			wrapper,
		);
		input.type = "range";
		input.min = String(spec.min);
		input.max = String(spec.max);
		input.step = String(spec.step);
		this.label(input, key, "aria-label");
		this.label(input, spec.description, "title");
		const output = this.dom.html(
			"output",
			spacing ? "gg-balance-value gg-spacing-value" : "gg-balance-value",
			wrapper,
		);
		this.sliders.set(key, { input, output });
		input.addEventListener(
			"input",
			() => this.actions.input(key, input.valueAsNumber),
			{ signal: this.signal },
		);
		input.addEventListener(
			"change",
			() => this.actions.change(key, input.valueAsNumber),
			{ signal: this.signal },
		);
	}

	updateSliders(value: LayoutPreferences): void {
		for (const [key, { input, output }] of this.sliders) {
			input.value = String(value[key]);
			const label = layoutSliders[key].format(value[key], this.t);
			output.value = label;
			input.setAttribute("aria-valuetext", label);
		}
	}

	localize(): void {
		this.panels.localize();
		this.aiSettings?.refresh();
		this.labelGridToggle();
		this.labelPropertiesButton();
		this.displayControls.localize();
		this.fileSortMenu.localize();
		this.palette.localize();
		this.searchDropdown.localize();
		for (const update of this.labels) {
			update();
		}
	}

	setStatus(
		state: "busy" | "failed" | "ready",
		display: GraphDisplayStatus,
		grid: "true" | "false" | "mixed",
		gridIcons: boolean,
	): void {
		this.gridToggle.setAttribute("aria-pressed", grid);
		this.labelGridToggle();
		this.displayStatus = display;
		this.gridIcons = gridIcons;
		this.updateDisplayControls();
		this.layoutStatus.textContent =
			state === "ready"
				? ""
				: this.t(
						state === "busy" ? "layoutCalculating" : "layoutFailed",
					);
	}

	setEmpty(empty: boolean): void {
		this.empty.hidden = !empty;
	}

	/** Use the same actions and pin availability for buttons and shortcuts. */
	runShortcut(action: GraphShortcut): boolean {
		if (
			(action === "fitPins" && this.fitPins.hidden) ||
			(action === "clearPins" &&
				this.clearPins.getAttribute("aria-disabled") === "true")
		) {
			return false;
		}
		this.actions[action]();
		return true;
	}

	private shortcutButton(
		parent: HTMLElement,
		action: GraphShortcut,
	): HTMLButtonElement {
		const { keys } = graphShortcut(action);
		const button = this.button(parent, "", undefined, () =>
			this.runShortcut(action),
		);
		button.setAttribute("aria-keyshortcuts", keys.join(" "));
		this.labels.push(() => this.labelShortcut(button, action));
		return button;
	}

	private labelShortcut(
		button: HTMLButtonElement,
		action: GraphShortcut,
	): void {
		const { label, keys } = graphShortcut(action);
		const text = this.t(
			action === "fitPins" && this.fitLabel ? this.fitLabel : label,
		);
		button.setAttribute("aria-label", text);
		button.title = `${text} (${keys.join(" / ")})`;
	}

	/** Keep clearing available for hidden pins and move focus before hiding Fit. */
	setPinAvailability(hasPins: boolean, target?: SelectionFitTarget): void {
		const clearDisabled = String(!hasPins);
		if (this.clearPins.getAttribute("aria-disabled") !== clearDisabled) {
			this.clearPins.setAttribute("aria-disabled", clearDisabled);
		}
		const kind = target === "pins" ? undefined : target?.kind;
		const label =
			kind === "folder"
				? "fitSplitFolder"
				: kind === "file"
					? "fitSplitFile"
					: undefined;
		if (this.fitLabel !== label) {
			this.fitLabel = label;
			this.labelShortcut(this.fitPins, "fitPins");
		}
		if (
			!target &&
			this.fitPins.ownerDocument.activeElement === this.fitPins
		) {
			this.fit.focus();
		}
		if (this.fitPins.hidden === Boolean(target)) {
			this.fitPins.hidden = !target;
		}
	}

	/** Use the same frame for both actions, with a centered dot for pinned items. */
	private addFitIcon(button: HTMLButtonElement, pinned: boolean): void {
		const icon = this.dom.strokeIcon(1.6);
		icon.append(
			this.dom.vector("path", {
				d: "M9 4H4v5m11-5h5v5m0 6v5h-5m-6 0H4v-5",
			}),
		);
		if (pinned) {
			icon.append(
				this.dom.vector("circle", {
					cx: "12",
					cy: "12",
					r: "4",
					fill: "var(--gg-folder-pin-color)",
					stroke: "none",
				}),
			);
		}
		button.append(icon);
	}

	setImagePreviews(enabled: boolean): void {
		this.imagePreviewsToggle.setAttribute("aria-checked", String(enabled));
	}

	setShowNoteProperties(enabled: boolean): void {
		this.notePropertiesToggle.setAttribute("aria-checked", String(enabled));
		this.propertiesButton.setAttribute("aria-pressed", String(enabled));
		this.labelPropertiesButton();
	}

	setSplitOnOpen(enabled: boolean): void {
		this.splitOnOpenToggle?.setAttribute("aria-checked", String(enabled));
	}

	setFileSortOrder(order: FileSortOrder): void {
		this.fileSortMenu.select(order);
	}

	setEditable(editable: boolean): void {
		this.editable = editable;
		this.aiSettings?.editable(editable);
		this.gridToggle.setAttribute("aria-disabled", String(!editable));
		this.propertiesButton.setAttribute("aria-disabled", String(!editable));
		this.fileSortMenu.setEditable(editable);
		this.updateDisplayControls();
		this.imagePreviewsToggle.setAttribute(
			"aria-disabled",
			String(!editable),
		);
		this.notePropertiesToggle.setAttribute(
			"aria-disabled",
			String(!editable),
		);
		this.splitOnOpenToggle?.setAttribute(
			"aria-disabled",
			String(!editable),
		);
		for (const { input } of this.sliders.values()) {
			input.disabled = !editable;
		}
	}

	private labelPropertiesButton(): void {
		this.propertiesButton.title = this.t(
			this.propertiesButton.getAttribute("aria-pressed") === "true"
				? "hideProperties"
				: "showProperties",
		);
	}

	private labelGridToggle(): void {
		const pressed = this.gridToggle.getAttribute("aria-pressed");
		this.gridToggle.title = this.t(
			pressed === "true"
				? "showAsList"
				: pressed === "mixed"
					? "showAllAsGrid"
					: "showAsGrid",
		);
		this.gridToggle.setAttribute("aria-label", this.t("squareGrid"));
	}

	private updateDisplayControls(): void {
		const { mode, hasFolders, hasFiles } = this.displayStatus;
		this.displayControls.sync(
			mode,
			this.gridIcons,
			this.editable && (hasFiles || hasFolders),
			this.editable && hasFolders,
		);
	}

	/** Retain text targets so language changes never replace focused elements. */
	private label(
		element: Element,
		key: keyof Messages,
		attribute?: string,
	): void {
		this.labels.push(() => {
			if (attribute) {
				element.setAttribute(attribute, this.t(key));
			} else {
				element.textContent = this.t(key);
			}
		});
	}
	private button(
		parent: HTMLElement,
		label: string,
		title: keyof Messages | undefined,
		click: () => void,
	): HTMLButtonElement {
		const button = this.dom.html("button", "gg-button", parent);
		button.type = "button";
		button.textContent = label;
		if (title) {
			this.label(button, title, "title");
			this.label(button, title, "aria-label");
		}
		button.addEventListener("click", click, { signal: this.signal });
		return button;
	}
}
