import { FILE_TYPES } from "../file-types";
import type { Messages, Translate } from "../i18n";
import type { FileSortOrder } from "../layout/file-sort";
import {
	DEFAULT_SEARCH_SCOPE,
	type FolderDisplayMode,
	type LayoutPreferences,
	type SearchScope,
} from "../settings/model";
import {
	layoutSliders,
	type LayoutSliderKey,
} from "../settings/layout-sliders";
import { GraphDom } from "./dom";
import { FileSortMenu } from "./file-sort-menu";
import { FolderDisplayControls } from "./folder-display";
import { PaletteControls } from "./palette-controls";
import { ReleaseNotesPanel, type LocalizedReleaseNotes } from "./release-notes";
import { graphShortcut, type GraphShortcut } from "./shortcuts";
import type { PaletteSlot, PaletteTheme } from "../settings/palette";

interface ControlActions {
	query(value: string, restoreSearchCamera?: boolean): void;
	submitSearch(): boolean;
	scope(value: SearchScope): void;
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
	readonly overlay: HTMLElement;
	readonly searchPanel: HTMLElement;
	readonly zoomLabel: HTMLElement;
	readonly palette: PaletteControls;
	private readonly layoutStatus: HTMLElement;
	private readonly searchStatus: HTMLElement;
	private searchMatches?: number;
	private readonly empty: HTMLElement;
	private readonly labels: (() => void)[] = [];
	private readonly searchInput: HTMLInputElement;
	private readonly sliders = new Map<
		LayoutSliderKey,
		{ input: HTMLInputElement; output: HTMLOutputElement }
	>();
	private readonly settingsToggle: HTMLButtonElement;
	private readonly settingsPanel: HTMLElement;
	private settingsDocument?: Document;
	private readonly releaseNotes?: ReleaseNotesPanel;
	private readonly buttons: HTMLElement;
	private readonly imagePreviewsToggle: HTMLButtonElement;
	private readonly notePropertiesToggle: HTMLButtonElement;
	private readonly splitOnOpenToggle?: HTMLButtonElement;
	private readonly fileSortMenu: FileSortMenu;
	private readonly searchScopeButtons = new Map<
		SearchScope,
		HTMLButtonElement
	>();
	private readonly displayControls: FolderDisplayControls;
	private readonly gridToggle: HTMLButtonElement;
	private readonly clearPins: HTMLButtonElement;
	private readonly fit: HTMLButtonElement;
	private readonly fitPins: HTMLButtonElement;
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
		this.buttons = buttons;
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
		this.searchInput = this.dom.html(
			"input",
			"gg-search",
			this.searchPanel,
		);
		this.searchStatus = this.dom.html(
			"div",
			"gg-accessible-text",
			this.searchPanel,
		);
		this.searchStatus.setAttribute("role", "status");
		this.addSearchControls();
		this.settingsToggle = this.button(buttons, "", undefined, () => {
			this.setPanelExpanded(this.settingsPanel.hidden);
		});
		this.settingsToggle.classList.add("gg-settings-toggle");
		const icon = this.dom.strokeIcon(1.6);
		icon.append(
			this.dom.vector("path", {
				d: "M4 7h4m4 0h8M4 17h8m4 0h4M8 4v6m8 4v6",
			}),
		);
		this.settingsToggle.append(icon);
		const zoom = this.dom.html("div", "gg-zoom-controls", buttons);
		this.button(zoom, "+", "zoomIn", () => this.actions.zoom(1.2));
		this.zoomLabel = this.dom.html("span", "gg-zoom-label", zoom);
		this.button(zoom, "−", "zoomOut", () => this.actions.zoom(1 / 1.2));
		this.fit = this.shortcutButton(zoom, "fit");
		this.addFitIcon(this.fit, false);
		this.fitPins = this.shortcutButton(zoom, "fitPins");
		this.fitPins.classList.add("gg-fit-pins");
		this.addFitIcon(this.fitPins, true);
		this.setPinAvailability(false, false);
		const panels = this.dom.html("div", "gg-right-panels", buttons);
		if (actions.dismissReleaseNotes) {
			this.releaseNotes = new ReleaseNotesPanel(
				this.dom,
				panels,
				markerId,
				this.t,
				actions.dismissReleaseNotes,
				this.signal,
			);
		}
		this.settingsPanel = this.dom.html(
			"section",
			"gg-settings-panel",
			panels,
		);
		this.settingsPanel.id = `${markerId}-settings`;
		this.settingsPanel.hidden = true;
		this.settingsToggle.setAttribute(
			"aria-controls",
			this.settingsPanel.id,
		);
		this.settingsToggle.setAttribute("aria-expanded", "false");
		const heading = this.dom.html(
			"h2",
			"gg-settings-heading",
			this.settingsPanel,
		);
		heading.id = `${this.settingsPanel.id}-heading`;
		this.label(heading, "graphSettings");
		this.settingsPanel.setAttribute("aria-labelledby", heading.id);
		controls.addEventListener(
			"keydown",
			(event) => {
				if (
					event.key === "Escape" &&
					!event.repeat &&
					!event.isComposing &&
					!this.settingsPanel.hidden &&
					!this.searchPanel.contains(event.target as Node)
				) {
					event.preventDefault();
					event.stopPropagation();
					this.setPanelExpanded(false);
				}
			},
			{ signal: this.signal },
		);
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
		const colorSettings = this.dom.html(
			"details",
			"gg-settings-section gg-color-settings",
			this.settingsPanel,
		);
		const colorSummary = this.dom.html(
			"summary",
			"gg-settings-heading gg-color-settings-summary",
			colorSettings,
		);
		this.label(colorSummary, "settingsColors");
		const palette = this.dom.html(
			"div",
			"gg-file-color-settings",
			colorSettings,
		);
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

	/** Build the search field and its persistent category controls. */
	private addSearchControls(): void {
		this.searchPanel.setAttribute("role", "search");
		const search = this.searchInput;
		search.type = "search";
		this.label(search, "searchPlaceholder", "placeholder");
		this.label(search, "searchLabel", "aria-label");
		search.addEventListener(
			"input",
			(event) => {
				if (!("isComposing" in event && event.isComposing === true)) {
					this.actions.query(search.value.trim().toLocaleLowerCase());
				}
			},
			{ signal: this.signal },
		);
		search.addEventListener(
			"compositionend",
			() => this.actions.query(search.value.trim().toLocaleLowerCase()),
			{ signal: this.signal },
		);
		search.addEventListener(
			"keydown",
			(event) => {
				if (event.isComposing) {
					return;
				}
				if (event.key === "Escape" && search.value !== "") {
					if (!event.repeat) {
						search.value = "";
						this.actions.query("", true);
					}
				} else if (
					event.key !== "Enter" ||
					event.repeat ||
					!this.actions.submitSearch()
				) {
					return;
				}
				event.preventDefault();
				event.stopPropagation();
			},
			{ signal: this.signal },
		);
		const filters = this.dom.html(
			"div",
			"gg-search-filters",
			this.searchPanel,
		);
		filters.setAttribute("role", "group");
		this.label(filters, "searchFilters", "aria-label");
		const scopes: [SearchScope, keyof Messages][] = [
			["all", "searchAll"],
			["notes", "searchNotes"],
			["folders", "searchFolders"],
			["files", "searchFiles"],
		];
		for (const [scope, label] of scopes) {
			const button = this.button(filters, "", label, () => {
				this.actions.scope(scope);
			});
			this.label(button, label);
			button.dataset.searchScope = scope;
			button.setAttribute(
				"aria-pressed",
				String(scope === DEFAULT_SEARCH_SCOPE),
			);
			button.setAttribute("aria-disabled", "false");
			this.searchScopeButtons.set(scope, button);
		}
	}

	/** Reveal search on short viewports before giving its field keyboard focus. */
	focusSearch(): boolean {
		const document = this.searchInput.ownerDocument;
		if (
			!this.settingsPanel.hidden &&
			document.defaultView?.getComputedStyle(this.searchInput)
				.visibility === "hidden"
		) {
			this.setPanelExpanded(false);
		}
		this.searchInput.focus({ preventScroll: true });
		return document.activeElement === this.searchInput;
	}

	/** Clear an overlay that covers the keyboard target without taking its focus. */
	dismissSettingsForGraphFocus(): void {
		this.setPanelExpanded(false, false);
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

	/** Mount a named section for controls that are available without expansion. */
	private addSettingsSection(
		key: "settingsLayout" | "settingsDisplay" | "settingsBehavior",
	): HTMLElement {
		const section = this.dom.html(
			"section",
			"gg-settings-section",
			this.settingsPanel,
		);
		const heading = this.dom.html("h3", "gg-settings-heading", section);
		heading.id = `${this.settingsPanel.id}-${key}`;
		this.label(heading, key);
		section.setAttribute("aria-labelledby", heading.id);
		return section;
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
	/** Keep outside clicks bound to the document that owns the graph pane. */
	syncSettingsDismissal(): void {
		const document = this.settingsPanel.ownerDocument;
		if (document === this.settingsDocument) {
			return;
		}
		this.settingsDocument?.removeEventListener(
			"click",
			this.dismissOutsideSettings,
			true,
		);
		this.settingsDocument = document;
		document.addEventListener("click", this.dismissOutsideSettings, {
			capture: true,
			signal: this.signal,
		});
	}

	private readonly dismissOutsideSettings = (event: MouseEvent): void => {
		if (
			this.settingsPanel.hidden ||
			event.currentTarget !== this.settingsPanel.ownerDocument
		) {
			return;
		}
		const path = event.composedPath();
		if (
			!path.includes(this.settingsPanel) &&
			!path.includes(this.settingsToggle)
		) {
			this.setPanelExpanded(false, false);
		}
	};

	/** Toggle only the overlay, preserving the graph scene and every control's value. */
	private setPanelExpanded(expanded: boolean, focusToggle = true): void {
		this.settingsPanel.hidden = !expanded;
		this.buttons.classList.toggle("is-settings-open", expanded);
		this.settingsToggle.setAttribute("aria-expanded", String(expanded));
		this.labelPanelToggle();
		if (expanded) {
			this.syncSettingsDismissal();
			this.settingsPanel.scrollTop = 0;
			this.palette.refreshTheme(true);
			const firstControl = this.settingsPanel.querySelector<HTMLElement>(
				':is(input, button):enabled:not([aria-disabled="true"]), summary',
			);
			(firstControl ?? this.settingsToggle).focus({
				preventScroll: firstControl?.tagName !== "SUMMARY",
			});
		} else if (focusToggle) {
			this.settingsToggle.focus({ preventScroll: true });
		}
		this.actions.panel(expanded);
	}

	private labelPanelToggle(): void {
		const label = this.t(
			this.settingsPanel.hidden
				? "openGraphSettings"
				: "closeGraphSettings",
		);
		this.settingsToggle.title = label;
		this.settingsToggle.setAttribute("aria-label", label);
	}

	localize(): void {
		this.labelPanelToggle();
		this.labelGridToggle();
		this.releaseNotes?.localize();
		this.displayControls.localize();
		this.fileSortMenu.localize();
		this.palette.localize();
		this.setSearchMatches(this.searchMatches);
		for (const update of this.labels) {
			update();
		}
	}

	setReleaseNotes(
		notes: LocalizedReleaseNotes | undefined,
		canDismiss: boolean,
	): void {
		this.releaseNotes?.update(notes, canDismiss, this.settingsToggle);
	}

	/** Keep the live region mounted and announce only a changed status. */
	setSearchMatches(matches: number | undefined): void {
		this.searchMatches = matches;
		let label = "";
		if (matches === 0) {
			label = this.t("searchNoMatches");
		} else if (matches !== undefined) {
			label = this.t("searchMatchCount", { count: matches });
		}
		if (this.searchStatus.textContent !== label) {
			this.searchStatus.textContent = label;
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
		const { label, keys } = graphShortcut(action);
		const button = this.button(parent, "", undefined, () =>
			this.runShortcut(action),
		);
		this.label(button, label, "aria-label");
		button.setAttribute("aria-keyshortcuts", keys.join(" "));
		this.labels.push(() => {
			button.title = `${this.t(label)} (${keys.join(" / ")})`;
		});
		return button;
	}

	/** Keep clearing available for hidden pins and move focus before hiding Fit. */
	setPinAvailability(hasPins: boolean, hasVisiblePins: boolean): void {
		const clearDisabled = String(!hasPins);
		if (this.clearPins.getAttribute("aria-disabled") !== clearDisabled) {
			this.clearPins.setAttribute("aria-disabled", clearDisabled);
		}
		if (
			!hasVisiblePins &&
			this.fitPins.ownerDocument.activeElement === this.fitPins
		) {
			this.fit.focus();
		}
		if (this.fitPins.hidden === hasVisiblePins) {
			this.fitPins.hidden = !hasVisiblePins;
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

	setScope(scope: SearchScope): void {
		for (const [value, button] of this.searchScopeButtons) {
			button.setAttribute("aria-pressed", String(value === scope));
		}
	}

	setImagePreviews(enabled: boolean): void {
		this.imagePreviewsToggle.setAttribute("aria-checked", String(enabled));
	}

	setShowNoteProperties(enabled: boolean): void {
		this.notePropertiesToggle.setAttribute("aria-checked", String(enabled));
	}

	setSplitOnOpen(enabled: boolean): void {
		this.splitOnOpenToggle?.setAttribute("aria-checked", String(enabled));
	}

	setFileSortOrder(order: FileSortOrder): void {
		this.fileSortMenu.select(order);
	}

	setEditable(editable: boolean): void {
		this.editable = editable;
		this.gridToggle.setAttribute("aria-disabled", String(!editable));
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
		for (const button of this.searchScopeButtons.values()) {
			button.setAttribute("aria-disabled", String(!editable));
		}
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
