import {
	PluginSettingTab,
	type Plugin,
	type SettingDefinitionRender,
	type SettingDefinitionItem,
	type Setting,
} from "obsidian";
import type { ModelKey } from "../ai/manifest";
import { searchMode, type ChangeAiSearch } from "../settings/ai-search";
import {
	bindCardMode,
	bindAiMode,
	setAiHint,
	cardSelection,
} from "../rendering/ai-settings";
import { FILE_TYPES } from "../file-types";
import {
	isLanguagePreference,
	LANGUAGE_NAMES,
	type Translate,
	type Messages,
} from "../i18n";
import {
	layoutSliders,
	type LayoutSliderKey,
} from "../settings/layout-sliders";
import type { SettingsController } from "../settings/controller";
import type { PaletteSlot } from "../settings/palette";
import { PaletteControls } from "../rendering/palette-controls";
import {
	GRAPH_SHORTCUT_REFERENCE,
	renderShortcutKeys,
} from "../rendering/shortcuts";

let nextToggleDescriptionId = 0;

/** Present committed graph preferences through Obsidian's public settings controls. */
export class GridBoardSettingsTab extends PluginSettingTab {
	private refreshOnOpen = true;
	private renderedScope?: number;
	private aiWrites = 0;
	private readonly aiControls = new Set<() => void>();
	syncAi() {
		for (const refresh of this.aiControls) {
			refresh();
		}
	}

	private renderRevision = 0;
	private editingExclusions?: number;
	private palette?: PaletteControls;
	private paletteHeading?: Setting;
	private readonly controls = new Set<() => void>();
	constructor(
		plugin: Plugin,
		private readonly state: SettingsController,
		private readonly t: Translate,
		private readonly rebuildSearch: () => void,
		private readonly aiEnabled: (key?: ModelKey) => boolean,
	) {
		super(plugin.app, plugin);
	}

	hide(): void {
		this.state.cancelLayoutPreview(this);
		this.refreshOnOpen = true;
		this.editingExclusions = undefined;
		this.renderRevision++;
		this.controls.clear();
		this.aiControls.clear();
		this.disposePalette();
		super.hide();
	}

	/** Keep active drafts and native slider capture across external updates. */
	update(): void {
		const scope = this.state.settingsScopeRevision;
		if (scope !== this.renderedScope) {
			// Scope-bound handlers (including exclusions) must follow the new snapshot.
			this.renderedScope = scope;
		} else if (
			this.aiWrites > 0 ||
			this.state.hasLayoutPreview ||
			this.editingExclusions === this.state.settingsScopeRevision
		) {
			this.syncPalette();
			for (const control of this.controls) {
				control();
			}
			return;
		}
		this.editingExclusions = undefined;
		this.renderRevision++;
		this.controls.clear();
		this.disposePalette();
		this.aiControls.clear();
		super.update();
	}

	disposePalette(): void {
		this.palette?.dispose();
		this.palette = undefined;
		this.paletteHeading = undefined;
	}

	/** Refresh settings text and unaffected values without replacing an active slider. */
	private trackControl(
		setting: Setting,
		key: keyof Messages,
		description: keyof Messages | undefined,
		refresh: () => void,
	): void {
		const update = () => {
			setting.setName(this.t(key));
			if (description) {
				setting.setDesc(this.t(description));
			}
			refresh();
		};
		this.controls.add(update);
		update();
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		return [
			{
				type: "group",
				items: [
					{
						name: this.t("sharedSettings"),
						desc: this.t("sharedSettingsDescription"),
						render: (setting) => {
							setting.addToggle((toggle) => {
								this.trackControl(
									setting,
									"sharedSettings",
									"sharedSettingsDescription",
									() => {
										toggle
											.setValue(this.state.shared)
											.setDisabled(
												!this.state.settingsReady ||
													this.state.settingsBusy,
											);
									},
								);
								toggle.onChange((value) =>
									this.setControlValue("shared", value),
								);
							});
						},
					},
					{
						name: this.t("language"),
						desc: this.t("languageDescription"),
						render: (setting) => {
							setting.addDropdown((dropdown) => {
								dropdown.addOptions({
									system: this.t("systemLanguage"),
									...LANGUAGE_NAMES,
								});
								this.trackControl(
									setting,
									"language",
									"languageDescription",
									() => {
										dropdown
											.setValue(this.state.language)
											.setDisabled(
												!this.state.settingsReady ||
													this.state.settingsBusy,
											);
									},
								);
								dropdown.onChange((value) =>
									this.setControlValue("language", value),
								);
							});
							if (this.refreshOnOpen) {
								this.refreshOnOpen = false;
								void this.state.refreshSettings();
							}
						},
					},
				],
			},
			{
				type: "group",
				heading: this.t("settingsSearch"),
				items: [
					this.toggleSetting(
						"fullTextSearch",
						(value) => this.state.setFullTextSearch(value),
						"fullTextSearchDescription",
					),
					this.exclusionsSetting(),
					{
						name: this.t("searchRebuild"),
						desc: this.t("searchRebuildDescription"),
						render: (setting) => {
							setting.addButton((button) => {
								this.trackControl(
									setting,
									"searchRebuild",
									"searchRebuildDescription",
									() => {
										button
											.setButtonText(
												this.t("searchRebuild"),
											)
											.setDisabled(
												!this.state.fullTextSearch ||
													!this.state.settingsReady ||
													this.state.settingsBusy,
											);
									},
								);
								button.onClick(this.rebuildSearch);
							});
						},
					},
				],
			},
			{
				type: "group",
				heading: this.t("aiSettings"),
				items: this.aiRows(),
			},
			{
				type: "group",
				heading: this.t("settingsLayout"),
				items: [
					this.layoutSetting("layoutBalance"),
					this.layoutSetting("blockSpacing"),
					this.layoutSetting("gridColumns"),
				],
			},
			{
				type: "group",
				heading: this.t("settingsDisplay"),
				items: [
					this.toggleSetting(
						"imagePreviews",
						(value) => this.state.setImagePreviews(value),
						"imagePreviewsDescription",
					),
					this.toggleSetting(
						"showNoteProperties",
						(value) => this.state.setShowNoteProperties(value),
						"showNotePropertiesDescription",
					),
				],
			},
			{
				type: "group",
				heading: this.t("settingsBehavior"),
				items: [
					this.toggleSetting("splitOnOpen", (value) =>
						this.state.setSplitOnOpen(value),
					),
				],
			},
			{
				type: "group",
				heading: this.t("settingsColors"),
				items: [
					{
						name: this.t("paletteDark"),
						render: (setting) => {
							this.paletteHeading = setting;
							setting.addButton((button) => {
								this.ensurePalette().bindReset(button.buttonEl);
								this.syncPalette();
							});
						},
					},
					this.paletteSetting(
						"folder",
						"folderColor",
						"folderColorDescription",
					),
					...FILE_TYPES.map(({ id, label }) =>
						this.paletteSetting(id, label),
					),
				],
			},
			{
				type: "group",
				heading: this.t("settingsShortcuts"),
				items: GRAPH_SHORTCUT_REFERENCE.map((shortcut) => ({
					name: this.t(shortcut.label),
					render: (setting) => {
						this.trackControl(
							setting,
							shortcut.label,
							undefined,
							() => {},
						);
						setting.settingEl.classList.add("gg-shortcut-setting");
						renderShortcutKeys(setting.controlEl, shortcut);
					},
				})),
			},
		];
	}

	/** Refresh committed exclusions without replacing a draft from this scope. */
	private exclusionsSetting(): SettingDefinitionRender {
		const key = "searchExcludedFolders";
		const description = "searchExcludedFoldersDescription";
		return {
			name: this.t(key),
			desc: this.t(description),
			render: (setting) => {
				const revision = this.renderRevision;
				const scope = this.state.settingsScopeRevision;
				setting.addTextArea((input) => {
					const element = input.inputEl;
					element.rows = 4;
					this.trackControl(setting, key, description, () => {
						element.setAttribute("aria-label", this.t(key));
						if (this.editingExclusions !== scope) {
							input.setValue(
								this.state.searchExcludedFolders.join("\n"),
							);
						}
						input.setDisabled(
							!this.state.settingsReady ||
								this.state.settingsBusy,
						);
					});
					element.addEventListener("input", () => {
						if (revision === this.renderRevision) {
							this.editingExclusions = scope;
						}
					});
					element.addEventListener("blur", () => {
						if (
							revision === this.renderRevision &&
							this.editingExclusions === scope
						) {
							this.editingExclusions = undefined;
							this.update();
						}
					});
					element.addEventListener("change", () => {
						if (
							scope !== this.state.settingsScopeRevision ||
							revision !== this.renderRevision ||
							!element.isConnected
						) {
							return;
						}
						this.editingExclusions = undefined;
						const paths = input
							.getValue()
							.split(/\r?\n/)
							.map((line) =>
								line
									.trim()
									.replace(/\\/g, "/")
									.split("/")
									.filter(Boolean)
									.join("/"),
							)
							.filter(Boolean);
						void this.state.setSearchExcludedFolders(paths);
					});
				});
			},
		};
	}

	/** Bind native controls to the same committed values as the board. */
	private aiRows(): SettingDefinitionRender[] {
		const t = this.t;
		const state = this.state;
		const revision = this.renderRevision;
		const locked = () =>
			!state.settingsReady || state.settingsBusy || !this.aiEnabled();
		const track = (
			setting: Setting,
			key: keyof Messages,
			description: keyof Messages | undefined,
			refresh: () => void,
		) => {
			this.aiControls.add(refresh);
			this.trackControl(setting, key, description, refresh);
		};
		const change: ChangeAiSearch = (patch, scope) => {
			if (revision !== this.renderRevision || locked()) {
				return;
			}
			this.aiWrites++;
			void state.setAiSearchPreferences(patch, scope).finally(() => {
				this.aiWrites--;
			});
		};
		return [
			{
				name: t("aiMainList"),
				render: (setting) => {
					setting.addDropdown((dropdown) => {
						const localize = bindAiMode(
							dropdown.selectEl,
							setting.settingEl,
							t,
						);
						track(setting, "aiMainList", undefined, () => {
							const blink = this.aiEnabled("blink");
							const options = state.aiSearch;
							const mode = localize(
								options,
								blink,
								this.aiEnabled("bge"),
							);
							dropdown
								.setDisabled(
									locked() ||
										(!blink &&
											options.aiCardMode === "off"),
								)
								.setValue(mode);
							setting.setDesc(
								!this.aiEnabled()
									? t("aiNeedModel")
									: !state.fullTextSearch
										? t("aiNeedText")
										: dropdown.selectEl.title,
							);
						});
						dropdown.onChange((value) => {
							const selected = searchMode(value);
							if (
								selected &&
								(this.aiEnabled("blink") ||
									(selected !== "hybrid" &&
										state.aiSearch.aiCardMode !== "off"))
							) {
								change(
									{ aiSearchMode: selected },
									state.settingsScopeRevision,
								);
							}
						});
					});
				},
			},
			{
				name: t("aiExact"),
				render: (setting) => {
					setting.addToggle((toggle) => {
						track(setting, "aiExact", "aiExactHint", () => {
							setting.settingEl.hidden =
								!this.aiEnabled("blink") ||
								state.aiSearch.aiSearchMode !== "hybrid";
							toggle
								.setValue(state.aiSearch.aiSearchPreferExact)
								.setDisabled(
									locked() || setting.settingEl.hidden,
								);
							setAiHint(
								toggle.toggleEl,
								setting.settingEl,
								t("aiExactHint"),
							);
							toggle.toggleEl.setAttribute(
								"aria-label",
								t("aiExact"),
							);
						});
						toggle.onChange((value) => {
							if (!setting.settingEl.hidden) {
								change(
									{ aiSearchPreferExact: value },
									state.settingsScopeRevision,
								);
							}
						});
					});
				},
			},
			{
				name: t("aiMeaningCards"),
				desc: t("aiCardHint"),
				render: (setting) => {
					setting.addDropdown((dropdown) => {
						const localize = bindCardMode(dropdown.selectEl, t);
						track(setting, "aiMeaningCards", "aiCardHint", () => {
							setting.settingEl.hidden = !this.aiEnabled("bge");
							dropdown
								.setValue(localize(state.aiSearch))
								.setDisabled(
									locked() || setting.settingEl.hidden,
								);
						});
						dropdown.onChange((value) => {
							const patch = cardSelection(
								state.aiSearch,
								value,
								this.aiEnabled("blink"),
							);
							if (patch && this.aiEnabled("bge")) {
								change(patch, state.settingsScopeRevision);
							}
						});
					});
				},
			},
		];
	}
	private toggleSetting(
		key:
			| "imagePreviews"
			| "showNoteProperties"
			| "splitOnOpen"
			| "fullTextSearch",
		save: (value: boolean) => Promise<void>,
		description?: keyof Messages,
	): SettingDefinitionRender {
		return {
			name: this.t(key),
			desc: description ? this.t(description) : undefined,
			render: (setting) => {
				const revision = this.renderRevision;
				setting.addToggle((toggle) => {
					this.trackControl(setting, key, description, () => {
						toggle.toggleEl.setAttribute("aria-label", this.t(key));
						toggle
							.setValue(this.state[key])
							.setDisabled(
								!this.state.settingsReady ||
									this.state.settingsBusy,
							);
					});
					if (description) {
						setting.descEl.id ||= `gg-setting-description-${nextToggleDescriptionId++}`;
						toggle.toggleEl.setAttribute(
							"aria-describedby",
							setting.descEl.id,
						);
					}
					toggle.onChange(async (value) => {
						if (
							revision === this.renderRevision &&
							value !== this.state[key]
						) {
							await save(value);
						}
					});
				});
			},
		};
	}

	/** Share the inherited palette and stale-picker guard with the graph toolbar. */
	private ensurePalette(): PaletteControls {
		this.palette ??= new PaletteControls(
			this.containerEl,
			{
				setColor: (theme, slot, value) => {
					void this.state.setPaletteColor(theme, slot, value);
				},
				reset: (theme) => {
					void this.state.resetPalette(theme);
				},
			},
			this.t,
			(text) => {
				this.paletteHeading?.setName(text);
			},
		);
		return this.palette;
	}

	private syncPalette(): void {
		this.palette?.sync(
			this.state.colorOverrides,
			this.state.settingsReady && !this.state.settingsBusy,
			this.state.settingsScopeRevision,
		);
		this.palette?.localize();
	}

	refreshPalette(): void {
		this.palette?.refreshTheme(true);
	}

	private paletteSetting(
		slot: PaletteSlot,
		label: keyof Messages,
		description?: keyof Messages,
	): SettingDefinitionRender {
		return {
			name: this.t(label),
			desc: description ? this.t(description) : undefined,
			render: (setting) => {
				setting.addColorPicker(() => {
					const input =
						setting.controlEl.querySelector<HTMLInputElement>(
							'input[type="color"]',
						);
					if (input) {
						this.trackControl(setting, label, description, () =>
							input.setAttribute("aria-label", this.t(label)),
						);
						this.ensurePalette().bindColor(input, slot);
						this.syncPalette();
					}
				});
			},
		};
	}

	/** Render layout sliders with the same commit and availability behavior. */
	private layoutSetting(key: LayoutSliderKey): SettingDefinitionRender {
		const definition = layoutSliders[key];
		return {
			name: this.t(key),
			desc: this.t(definition.description),
			render: (setting) => {
				setting.addSlider((slider) => {
					const revision = this.renderRevision;
					let edit: number | undefined;
					const valueLabel = setting.controlEl.createEl("output", {
						cls: "gg-balance-value",
					});
					const previewValue = (value: number) => {
						valueLabel.value = definition.format(value, this.t);
						slider.sliderEl.setAttribute(
							"aria-valuetext",
							valueLabel.value,
						);
					};
					slider
						.setLimits(
							definition.min,
							definition.max,
							definition.step,
						)
						.onChange((value) => {
							if (revision !== this.renderRevision) {
								return;
							}
							previewValue(value);
							edit = this.state.previewLayoutPreferences(
								{ [key]: value },
								this,
								slider.sliderEl.ownerDocument,
							);
						});
					this.trackControl(
						setting,
						key,
						definition.description,
						() => {
							slider.sliderEl.setAttribute(
								"aria-label",
								this.t(key),
							);
							const value = this.state.layoutPreferencesFor(
								slider.sliderEl.ownerDocument,
							)[key];
							slider
								.setValue(value)
								.setDisabled(
									!this.state.settingsReady ||
										this.state.settingsBusy,
								);
							previewValue(value);
						},
					);
					slider.sliderEl.addEventListener("keydown", (event) => {
						if (event.key === "Escape" && edit !== undefined) {
							event.preventDefault();
							this.state.cancelLayoutPreview(this, edit);
							edit = undefined;
						}
					});
					slider.sliderEl.addEventListener("change", () => {
						if (
							revision !== this.renderRevision ||
							edit === undefined
						) {
							return;
						}
						void this.state.commitLayoutPreferences(
							{
								...this.state.layoutPreferencesFor(
									slider.sliderEl.ownerDocument,
								),
								[key]: slider.sliderEl.valueAsNumber,
							},
							this,
							slider.sliderEl.ownerDocument,
							edit,
						);
						edit = undefined;
					});
				});
			},
		};
	}

	getControlValue(key: string): unknown {
		switch (key) {
			case "language":
				return this.state.language;
			case "shared":
				return this.state.shared;
			case "blockSpacing":
				return this.state.blockSpacing;
			case "layoutBalance":
				return this.state.layoutBalance;
			case "gridColumns":
				return this.state.gridColumns;
			default:
				return undefined;
		}
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		if (key === "language" && isLanguagePreference(value)) {
			await this.state.setLanguage(value);
		} else if (key === "shared" && typeof value === "boolean") {
			await this.state.setShared(value);
		} else if (
			key === "layoutBalance" ||
			key === "blockSpacing" ||
			key === "gridColumns"
		) {
			const save =
				key === "blockSpacing"
					? this.state.setBlockSpacing.bind(this.state)
					: key === "gridColumns"
						? this.state.setGridColumns.bind(this.state)
						: this.state.setLayoutBalance.bind(this.state);
			await save(
				typeof value === "string" && value.trim()
					? Number(value)
					: typeof value === "number"
						? value
						: NaN,
			);
		}
	}
}
