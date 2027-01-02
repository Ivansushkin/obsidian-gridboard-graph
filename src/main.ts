import { createPropertySession } from "./obsidian/property-vault";
import { usesModel } from "./settings/ai-search";
import { modelKeys } from "./ai/features";
import { AiManager } from "./ai/manager";
import { createDownload } from "./obsidian/model-download";
import { VaultSearchSource } from "./obsidian/search-source";
import {
	requestUrl,
	FileSystemAdapter,
	Notice,
	Plugin,
	type WorkspaceLeaf,
	addIcon,
	getLanguage,
	removeIcon,
	setTooltip,
	type Command,
} from "obsidian";
import {
	getTranslator,
	resolveLanguage,
	type Language,
	type Translate,
} from "./i18n";
import { SettingsController } from "./settings/controller";
import { SettingsStore } from "./settings/store";
import { GridBoardSettingsTab } from "./obsidian/settings-tab";
import { GridBoardView, VIEW_TYPE } from "./obsidian/graph-view";
import { GRIDBOARD_ICON_ID, GRIDBOARD_ICON_SVG } from "./obsidian/icon";
import { VaultGraphSource } from "./obsidian/vault-graph-source";
import { FileTransfer } from "./obsidian/file-transfer";
import releaseNotes from "./release-notes.json";

export default class GridBoardPlugin extends Plugin {
	private language?: Language;
	private translate = getTranslator("system", getLanguage());
	private readonly t: Translate = (key, params) =>
		this.translate(key, params);
	private ribbon?: HTMLElement;
	private command?: Command;
	private settingsTab?: GridBoardSettingsTab;
	private readonly searchSource = new VaultSearchSource(
		this.app,
		(clearing) => {
			new Notice(
				this.t(clearing ? "searchClearError" : "searchStorageError"),
			);
		},
	);
	private readonly graphSource = new VaultGraphSource(this.app);
	readonly settings = new SettingsController({
		openStore: (onChange) => {
			const adapter = this.app.vault.adapter;
			if (!(adapter instanceof FileSystemAdapter)) {
				throw new Error("A filesystem vault is required for settings");
			}
			return new SettingsStore(adapter.getBasePath(), onChange);
		},
		configureSearch: ({
			fullTextSearch,
			searchExcludedFolders,
			scopeRevision,
			searchRevision,
		}) =>
			this.searchSource.configure(
				fullTextSearch,
				searchExcludedFolders,
				scopeRevision,
				searchRevision,
			),
		update: () => this.updateSettings(),
		localize: () => this.localize(),
		notice: (message, params) => {
			new Notice(this.t(message, params));
		},
	});

	private ai?: AiManager;
	private getAi() {
		if (!this.ai) {
			this.ai = new AiManager(
				this.settings,
				createDownload(requestUrl),
				() => createPropertySession(this.app),
			);
			this.searchSource.bindAi(this.ai);
			let active = "";
			const installing = new Set<string>();
			this.register(
				this.ai.subscribe(({ catalog }) => {
					for (const key of modelKeys) {
						const item = catalog?.[key];
						if (!item) {
							continue;
						}
						if (
							!item.remote &&
							["installing", "verifying", "saving"].includes(
								item.phase,
							)
						) {
							installing.add(key);
						} else if (
							installing.delete(key) &&
							item.error &&
							!item.remote &&
							!this.app.workspace.getActiveViewOfType(
								GridBoardView,
							)
						) {
							new Notice(
								(key === "blink" ? "Blink" : "BGE") +
									" · " +
									this.t(item.error),
							);
						}
					}
					const next = [
						catalog?.blink.phase,
						catalog?.bge.phase,
					].join("/");
					if (next !== active) {
						active = next;
						this.settingsTab?.syncAi();
					}
				}),
			);
			this.configureRoles();
		}
		return this.ai;
	}

	async onload(): Promise<void> {
		const transfers = new FileTransfer(this.app, this.t);
		this.register(() => {
			transfers.dispose();
			this.ai?.dispose();
			this.settingsTab?.disposePalette();
			this.settings.dispose();
			this.searchSource.dispose();
			this.graphSource.dispose();
		});
		addIcon(GRIDBOARD_ICON_ID, GRIDBOARD_ICON_SVG);
		this.register(() => removeIcon(GRIDBOARD_ICON_ID));
		const notes =
			this.manifest.version === releaseNotes.version
				? releaseNotes
				: undefined;
		this.registerView(
			VIEW_TYPE,
			(leaf) =>
				new GridBoardView(
					leaf,
					this.t,
					this.settings,
					this.graphSource,
					this.manifest.name,
					notes,
					transfers,
					this.searchSource,
					this.getAi(),
				),
		);
		this.registerHoverLinkSource(VIEW_TYPE, {
			display: this.manifest.name,
			defaultMod: true,
		});
		this.ribbon = this.addRibbonIcon(
			GRIDBOARD_ICON_ID,
			`${this.manifest.name}: ${this.t("openGraph")}`,
			() => void this.openGraph(),
		);
		this.command = this.addCommand({
			id: "open-grid-graph",
			name: this.t("openGraph"),
			callback: () => void this.openGraph(),
		});
		this.settingsTab = new GridBoardSettingsTab(
			this,
			this.settings,
			this.t,
			() => this.searchSource.rebuild(),
			(key) => this.getAi().isEnabled(key),
		);
		this.addSettingTab(this.settingsTab);
		this.registerEvent(
			this.app.workspace.on("css-change", () => {
				// Popout windows receive the CSS changes from Obsidian's observers.
				queueMicrotask(() => {
					this.forEachGraph((view) => view.refreshPalette());
					this.settingsTab?.refreshPalette();
				});
			}),
		);
		await this.settings.refreshSettings();
	}

	private forEachGraph(update: (view: GridBoardView) => void): void {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
			if (leaf.view instanceof GridBoardView) {
				update(leaf.view);
			}
		}
	}

	private configureRoles() {
		const options = this.settings.aiSearch;
		this.searchSource.enableSemantic(
			usesModel(options, "blink"),
			usesModel(options, "bge"),
		);
	}

	private updateSettings(): void {
		this.ai?.settingsChanged();
		this.configureRoles();
		const { showNoteProperties, notePropertyExceptions } = this.settings;
		this.graphSource.setNotePropertiesEnabled(
			showNoteProperties,
			notePropertyExceptions,
		);
		this.forEachGraph((view) => view.updateSettings());
		this.settingsTab?.update();
	}

	private localize(): void {
		const system = getLanguage();
		const language = resolveLanguage(this.settings.language, system);
		if (this.language === language) {
			return;
		}
		this.language = language;
		this.translate = getTranslator(language, system);
		const openLabel = `${this.manifest.name}: ${this.t("openGraph")}`;
		if (this.command) {
			this.command.name = openLabel;
		}
		if (this.ribbon) {
			setTooltip(this.ribbon, openLabel, {
				placement: "right",
			});
			this.ribbon.setAttribute("aria-label", openLabel);
		}
		this.forEachGraph((view) => view.localize());
	}

	private async openGraph(): Promise<void> {
		const workspace = this.app.workspace;
		let leaf: WorkspaceLeaf | undefined =
			workspace.getLeavesOfType(VIEW_TYPE)[0];
		if (!leaf) {
			leaf = workspace.getLeaf("tab");
			await leaf.setViewState({ type: VIEW_TYPE, active: true });
		}
		await workspace.revealLeaf(leaf);
	}
}
