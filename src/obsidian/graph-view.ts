import {
	ItemView,
	Menu,
	Notice,
	Scope,
	TFile,
	parseLinktext,
	type TAbstractFile,
	type WorkspaceLeaf,
} from "obsidian";
import { GraphRenderer } from "../renderer";
import type { Translate } from "../i18n";
import type { GraphMenuAnchor } from "../rendering/svg-scene";
import type { SettingsController } from "../settings/controller";
import type { LayoutSliderKey } from "../settings/layout-sliders";
import { GRIDBOARD_ICON_ID } from "./icon";
import type { VaultGraphSource } from "./vault-graph-source";

export const VIEW_TYPE = "gridboard";

/** Connect the graph renderer to vault data and Obsidian interactions. */
export class GridBoardView extends ItemView {
	private graph: GraphRenderer | undefined;
	private contextMenu?: Menu;
	private unsubscribe?: () => void;
	private readonly sliderEdits = new Map<
		LayoutSliderKey,
		number | undefined
	>();

	constructor(
		leaf: WorkspaceLeaf,
		private readonly t: Translate,
		private readonly settings: SettingsController,
		private readonly source: VaultGraphSource,
		private readonly displayName: string,
	) {
		super(leaf);
		this.scope = new Scope(this.app.scope);
		this.scope.register(["Mod"], "f", () =>
			this.graph?.focusSearch() ? false : undefined,
		);
	}

	/** Refresh only labels, keeping this view's graph and focus intact. */
	localize(): void {
		this.graph?.localize();
	}

	/** Apply window-local drafts without publishing them to the profile store. */
	updateSettings(): void {
		this.graph?.setColorOverrides(
			this.settings.colorOverrides,
			this.settings.settingsScopeRevision,
		);
		this.graph?.setSearchScope(this.settings.searchScope);
		this.graph?.setSettingsState(
			this.settings.settingsReady,
			this.settings.settingsBusy,
		);
		const document = this.contentEl.ownerDocument;
		const state = this.settings.layoutStateFor(document);
		void this.graph?.applyLayoutState(
			state.committed,
			state.desired,
			state.phase,
			{
				collapsedFolders: this.settings.collapsedFolders,
				imagePreviews: this.settings.imagePreviews,
				fileSortOrder: this.settings.fileSortOrder,
			},
		);
	}

	refreshPalette(): void {
		this.graph?.refreshPalette();
	}

	getViewType(): string {
		return VIEW_TYPE;
	}

	getDisplayText(): string {
		return this.displayName;
	}

	getIcon(): string {
		return GRIDBOARD_ICON_ID;
	}

	onOpen(): Promise<void> {
		this.contentEl.classList.add("gg-view");
		this.graph = new GraphRenderer(
			this.contentEl,
			{
				previewLayoutPreferences: (value, key) => {
					const edit = this.settings.previewLayoutPreferences(
						value,
						this,
						this.contentEl.ownerDocument,
					);
					this.sliderEdits.set(key, edit);
				},
				commitLayoutPreferences: (value, key) => {
					const edit = this.sliderEdits.get(key);
					this.sliderEdits.delete(key);
					return this.settings.commitLayoutPreferences(
						value,
						this,
						this.contentEl.ownerDocument,
						edit,
					);
				},
				cancelLayoutPreview: () =>
					this.settings.cancelLayoutPreview(this),
				setPaletteColor: (theme, slot, value) =>
					this.settings.setPaletteColor(theme, slot, value),
				resetPalette: (theme) => this.settings.resetPalette(theme),
				setSearchScope: (value) => this.settings.setSearchScope(value),
				setFileSortOrder: (value) =>
					this.settings.setFileSortOrder(value),
				setImagePreviews: (value) =>
					this.settings.setImagePreviews(value),
				setFoldersCollapsed: (paths, collapsed) =>
					this.settings.setFoldersCollapsed(paths, collapsed),
				refreshSettings: () => this.settings.refreshSettings(),
				imageResource: (path) => this.source.getImageResource(path),
				open: (path, newLeaf) => {
					void this.app.workspace.openLinkText(path, "", newLeaf);
				},
				contextMenu: (kind, path, anchor) => {
					const { vault } = this.app;
					const target =
						kind === "file"
							? vault.getFileByPath(path)
							: vault.getFolderByPath(path);
					this.showContextMenu(target, anchor);
				},
				hover: (path, event, targetEl) => {
					this.app.workspace.trigger("hover-link", {
						event,
						source: VIEW_TYPE,
						hoverParent: this,
						targetEl,
						linktext: path,
						sourcePath: "",
					});
				},
			},
			this.t,
		);
		this.updateSettings();
		this.unsubscribe = this.source.subscribe(
			(data) => {
				void this.graph?.setSnapshot(data);
			},
			(path) => this.graph?.refreshImagePreview(path),
		);
		return Promise.resolve();
	}

	/** Populate Obsidian's link or file menu and delegate confirmed deletion to FileManager. */
	private showContextMenu(
		target: TAbstractFile | null,
		{ x, y, keyboard }: GraphMenuAnchor,
	): void {
		this.contextMenu?.hide();
		if (!target?.parent) {
			return;
		}
		const { fileManager, metadataCache, vault, workspace } = this.app;
		const { path } = target;
		// The desktop system popup cannot be dismissed through Menu.hide().
		const menu = new Menu().setUseNativeMenu(false);
		const link = parseLinktext(path);
		const usesLinkMenu =
			target instanceof TFile &&
			!link.subpath &&
			metadataCache.getFirstLinkpathDest(link.path, "") === target &&
			workspace.handleLinkContextMenu(menu, path, "", this.leaf);
		if (!usesLinkMenu) {
			workspace.trigger(
				"file-menu",
				menu,
				target,
				"gridboard-context-menu",
				this.leaf,
			);
		}
		menu.addItem((item) => {
			item.setTitle(this.t("deleteGraphItem"))
				.setSection("danger")
				.setIcon("lucide-trash-2")
				.setWarning(true)
				.onClick(async () => {
					if (vault.getAbstractFileByPath(path) !== target) {
						return;
					}
					try {
						await fileManager.promptForDeletion(target);
					} catch {
						new Notice(this.t("graphItemDeletionFailed"));
					}
				});
		});
		this.contextMenu = menu;
		const document = keyboard?.document ?? this.contentEl.ownerDocument;
		const keyboardMenu = keyboard ? new AbortController() : undefined;
		let returnFocus = false;
		if (keyboardMenu) {
			document.defaultView?.addEventListener(
				"keydown",
				(event) => {
					if (
						event.key === "Escape" &&
						!event.isComposing &&
						!event.repeat
					) {
						event.preventDefault();
						event.stopPropagation();
						returnFocus = true;
						menu.hide();
					}
				},
				{ capture: true, signal: keyboardMenu.signal },
			);
		}
		menu.onHide(() => {
			keyboardMenu?.abort();
			if (this.contextMenu === menu) {
				this.contextMenu = undefined;
				if (returnFocus) {
					keyboard?.restore();
				}
			}
		});
		menu.showAtPosition({ x, y }, document);
	}

	onResize(): void {
		this.graph?.resize();
	}

	onClose(): Promise<void> {
		this.contextMenu?.hide();
		this.contextMenu = undefined;
		this.unsubscribe?.();
		this.unsubscribe = undefined;
		this.sliderEdits.clear();
		this.graph?.dispose();
		this.graph = undefined;
		this.contentEl.classList.remove("gg-view");
		return Promise.resolve();
	}
}
