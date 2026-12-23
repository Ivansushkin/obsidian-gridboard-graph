import {
	ItemView,
	Menu,
	Notice,
	Scope,
	TFile,
	TFolder,
	getLanguage,
	parseLinktext,
	type TAbstractFile,
	type ViewStateResult,
	type WorkspaceLeaf,
	type WorkspaceParent,
} from "obsidian";
import { GraphRenderer } from "../renderer";
import { getFileType } from "../file-types";
import { resolveLanguage, type Translate } from "../i18n";
import type { GraphEntityTarget } from "../layout/model";
import {
	localizeReleaseNotes,
	type ReleaseNotes,
} from "../rendering/release-notes";
import type { GraphMenuAnchor } from "../rendering/svg-scene";
import type { SettingsController } from "../settings/controller";
import type { LayoutSliderKey } from "../settings/layout-sliders";
import { GRIDBOARD_ICON_ID } from "./icon";
import { FolderMenu } from "./folder-menu";
import type { FileTransfer } from "./file-transfer";
import type { VaultGraphSource } from "./vault-graph-source";

export const VIEW_TYPE = "gridboard";

interface LayoutNode {
	type?: unknown;
	id?: unknown;
	children?: unknown;
}

interface SplitGroupState {
	splitGroupId: string;
	splitOwnerId: string;
}

/** Read tab groups from the structural nodes of Obsidian's saved layout. */
function* tabGroups(
	items: readonly unknown[],
): Generator<{ id: string; children: readonly unknown[] }> {
	for (const item of items) {
		const node = item as LayoutNode | undefined;
		if (!Array.isArray(node?.children)) {
			continue;
		}
		const { type, id, children } = node;
		if (type === "tabs" && typeof id === "string") {
			yield { id, children };
		} else {
			yield* tabGroups(children);
		}
	}
}

/** Connect the graph renderer to vault data and Obsidian interactions. */
export class GridBoardView extends ItemView {
	private graph: GraphRenderer | undefined;
	private contextMenu?: { menu: Menu; finish(): void };
	private readonly folderMenu: FolderMenu;
	private unsubscribe?: () => void;
	private splitGroup?: WorkspaceParent;
	private splitGroupState?: SplitGroupState;
	private splitOpenQueue: Promise<void> = Promise.resolve();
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
		private readonly releaseNotes?: ReleaseNotes,
		private readonly transfers?: FileTransfer,
	) {
		super(leaf);
		this.folderMenu = new FolderMenu(this.app, this.t, (file) => {
			if (this.settings.splitOnOpen) {
				this.openFile(file.path, false);
				return this.splitOpenQueue;
			}
			return this.app.workspace.getLeaf(false).openFile(file);
		});
		this.scope = new Scope(this.app.scope);
		this.scope.register(["Mod"], "f", () =>
			this.graph?.focusSearch() ? false : undefined,
		);
		// An automatic release does not take focus when the graph opens from the command palette.
		this.scope.register([], "Escape", (event) => {
			if (
				event.target === this.contentEl.ownerDocument.body &&
				!event.defaultPrevented &&
				!event.repeat &&
				!event.isComposing &&
				this.graph?.closeUnfocusedPanel()
			) {
				return false;
			}
			return undefined;
		});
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
		this.graph?.setSplitOnOpen(this.settings.splitOnOpen);
		this.graph?.setSettingsState(
			this.settings.settingsReady,
			this.settings.settingsBusy,
		);
		if (this.releaseNotes) {
			this.updateReleaseNotes(this.releaseNotes);
		}
		const document = this.contentEl.ownerDocument;
		const state = this.settings.layoutStateFor(document);
		void this.graph?.applyLayoutState(
			state.committed,
			state.desired,
			state.phase,
			{
				collapsedFolders: this.settings.collapsedFolders,
				foldedFolders: this.settings.foldedFolders,
				grid: this.settings.grid,
				imagePreviews: this.settings.imagePreviews,
				showNoteProperties: this.settings.showNoteProperties,
				fileSortOrder: this.settings.fileSortOrder,
			},
		);
	}

	/** Keep the notice tied to this release and the last committed settings snapshot. */
	private updateReleaseNotes(notes: ReleaseNotes): void {
		const dismissed = this.settings.dismissedReleaseNotesVersion;
		const preference = this.settings.language;
		const locale =
			preference === "system"
				? resolveLanguage(preference, getLanguage())
				: preference;
		const content = localizeReleaseNotes(notes, locale);
		this.graph?.setReleaseNotes(
			content,
			content !== undefined &&
				dismissed !== undefined &&
				dismissed !== notes.version,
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

	/** Persist the group with this graph tab in Obsidian's workspace layout. */
	getState(): Record<string, unknown> {
		return { ...super.getState(), ...this.splitGroupState };
	}

	/** Defer resolving the saved group until the workspace has restored its tabs. */
	setState(state: unknown, result: ViewStateResult): Promise<void> {
		const { splitGroupId, splitOwnerId } = (state ?? {}) as Record<
			string,
			unknown
		>;
		this.splitGroupState =
			typeof splitGroupId === "string" &&
			splitGroupId &&
			typeof splitOwnerId === "string" &&
			splitOwnerId
				? { splitGroupId, splitOwnerId }
				: undefined;
		this.splitGroup = undefined;
		return super.setState(state, result);
	}

	onOpen(): Promise<void> {
		const { releaseNotes, transfers } = this;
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
				setShowNoteProperties: (value) =>
					this.settings.setShowNoteProperties(value),
				getNoteProperties: (path) =>
					this.source.getNoteProperties(path),
				openPropertyLink: (target, source, newLeaf) =>
					this.openFile(target, newLeaf, source),
				setImagePreviews: (value) =>
					this.settings.setImagePreviews(value),
				setSplitOnOpen: (value) => this.settings.setSplitOnOpen(value),
				setFoldersDisplay: (paths, mode, updateRoot) =>
					this.settings.setFoldersDisplay(paths, mode, updateRoot),
				setGridMode: (enabled, path) =>
					this.settings.setGridMode(enabled, path),
				refreshSettings: () => this.settings.refreshSettings(),
				dismissReleaseNotes: releaseNotes
					? () =>
							this.settings.dismissReleaseNotes(
								releaseNotes.version,
							)
					: undefined,
				imageResource: (path) => this.source.getImageResource(path),
				open: (path, newLeaf) => this.openFile(path, newLeaf),
				importFiles: transfers
					? (data, path) => {
							const reveal = this.captureDropReveal(path);
							void transfers.importFiles(data, path).then(reveal);
						}
					: undefined,
				beginMove: (selection) => {
					const move = transfers?.captureMove(
						selection,
						this.source.pendingPathChanges,
					);
					return move
						? (path) => {
								const reveal = this.captureDropReveal(
									path,
									selection.source,
								);
								void move(path).then(reveal);
							}
						: undefined;
				},
				isContextMenuOpen: () => this.contextMenu !== undefined,
				contextMenu: (target, anchor) => {
					const { vault } = this.app;
					const entry =
						target.kind === "root"
							? vault.getRoot()
							: target.kind === "file"
								? vault.getFileByPath(target.path)
								: vault.getFolderByPath(target.path);
					this.showContextMenu(entry, anchor);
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
			(data, summaries, pathChanges) => {
				void this.graph?.setSnapshot(data, summaries, pathChanges);
			},
			(path) => this.graph?.refreshImagePreview(path),
		);
		return Promise.resolve();
	}

	/** Show the receiving folder for notes. The vault root has no frame of its own. */
	private captureDropReveal(destination: string, source?: GraphEntityTarget) {
		const reveal = this.capturePanReveal(source);
		return (items: readonly GraphEntityTarget[]) => {
			const showFolder =
				destination !== "/" &&
				items.some(
					({ kind, path }) =>
						kind === "file" && getFileType(path).id === "markdown",
				);
			reveal?.(
				showFolder ? [{ kind: "folder", path: destination }] : items,
				destination,
			);
		};
	}

	/** Capture the current zoom before a transfer or deletion in this graph. */
	private capturePanReveal(source?: GraphEntityTarget) {
		return this.graph?.capturePanReveal(
			() => this.source.refreshAfterEdit(),
			source,
		);
	}

	/** Serialize split opens for full card paths and source-relative property links. */
	private openFile(path: string, newLeaf: boolean, source?: string): void {
		const { metadataCache, vault, workspace } = this.app;
		if (newLeaf || !this.settings.splitOnOpen) {
			void workspace.openLinkText(path, source ?? "", newLeaf);
			return;
		}
		const graph = this.graph;
		this.splitOpenQueue = this.splitOpenQueue
			.then(async () => {
				if (!graph || this.graph !== graph) {
					return;
				}
				if (source === undefined) {
					const file = vault.getFileByPath(path);
					if (file) {
						await this.openBeside(file);
					}
					return;
				}
				const link = parseLinktext(path);
				const file = metadataCache.getFirstLinkpathDest(
					link.path,
					source,
				);
				if (file) {
					await this.openBeside(file, link.subpath);
				} else {
					await workspace.openLinkText(path, source, false);
				}
			})
			.catch(() => {
				if (this.graph === graph) {
					new Notice(this.t("splitOpenFailed"));
				}
			});
	}

	/** Match serialized tab identities to live leaves in the graph's window. */
	private *workspaceTabs(
		groupId?: string,
	): Generator<{ id: string; groupId: string; leaf: WorkspaceLeaf }> {
		const { workspace } = this.app;
		const { main, floating } = workspace.getLayout();
		const container = this.leaf.getContainer();
		for (const { id, children } of tabGroups([main, floating])) {
			if (groupId !== undefined && id !== groupId) {
				continue;
			}
			for (const child of children) {
				const leafId = (child as LayoutNode | undefined)?.id;
				if (typeof leafId !== "string") {
					continue;
				}
				const leaf = workspace.getLeafById(leafId);
				if (leaf?.getContainer() === container) {
					yield { id: leafId, groupId: id, leaf };
				}
			}
		}
	}

	/** A duplicated graph inherits serialized state, so verify the owner before reusing it. */
	private restoreSplitGroup(): void {
		const saved = this.splitGroupState;
		if (
			!saved ||
			this.app.workspace.getLeafById(saved.splitOwnerId) !== this.leaf
		) {
			return;
		}
		for (const { leaf } of this.workspaceTabs(saved.splitGroupId)) {
			if (leaf.parent !== this.leaf.parent) {
				this.splitGroup = leaf.parent;
				return;
			}
		}
	}

	/** Save the group identity and the graph tab that created it. */
	private rememberSplitGroup(target: WorkspaceLeaf): void {
		let splitOwnerId: string | undefined;
		let splitGroupId: string | undefined;
		for (const { id, groupId, leaf } of this.workspaceTabs()) {
			if (leaf === this.leaf) {
				splitOwnerId = id;
			} else if (leaf === target) {
				splitGroupId = groupId;
			}
			if (splitGroupId && splitOwnerId) {
				this.splitGroupState = { splitGroupId, splitOwnerId };
				this.app.workspace.requestSaveLayout();
				return;
			}
		}
	}

	/** Open or reveal a resolved file and its optional fragment in the right group. */
	private async openBeside(file: TFile, subpath?: string): Promise<void> {
		const { workspace } = this.app;
		if (!this.splitGroup) {
			this.restoreSplitGroup();
		}
		const container = this.leaf.getContainer();
		const isRightGroupTab = (leaf: WorkspaceLeaf) =>
			leaf.parent === this.splitGroup &&
			leaf.parent !== this.leaf.parent &&
			leaf.getContainer() === container;
		// Linked views can retain the same file path without showing the file.
		const canReuse = (tab: WorkspaceLeaf) =>
			isRightGroupTab(tab) &&
			tab.view.navigation &&
			tab.getViewState().state?.file === file.path;
		const leaves = new Set<WorkspaceLeaf>();
		const tabs: WorkspaceLeaf[] = [];
		workspace.iterateAllLeaves((leaf) => {
			leaves.add(leaf);
			if (isRightGroupTab(leaf)) {
				tabs.push(leaf);
			}
		});
		const graph = this.graph;
		for (const tab of tabs) {
			if (tab.getViewState().state?.file !== file.path) {
				continue;
			}
			if (tab.isDeferred) {
				await tab.loadIfDeferred();
			}
			if (this.graph !== graph) {
				return;
			}
			if (!canReuse(tab)) {
				continue;
			}
			await workspace.revealLeaf(tab);
			if (this.graph !== graph) {
				return;
			}
			if (!canReuse(tab)) {
				continue;
			}
			workspace.setActiveLeaf(tab, { focus: true });
			if (subpath) {
				tab.setEphemeralState({ subpath });
			}
			return;
		}
		const anchor = tabs.find(isRightGroupTab);
		let target: WorkspaceLeaf;
		if (anchor) {
			workspace.setActiveLeaf(anchor, { focus: false });
			target = workspace.getLeaf("tab");
		} else {
			target = workspace.createLeafBySplit(this.leaf, "vertical", false);
			this.splitGroup = target.parent;
			this.splitGroupState = undefined;
		}
		try {
			if (
				!isRightGroupTab(target) ||
				target.getViewState().type !== "empty"
			) {
				throw new Error("Could not allocate a tab beside Grid Board");
			}
			await target.openFile(file, {
				active: true,
				...(subpath ? { eState: { subpath } } : {}),
			});
			if (
				!this.splitGroupState &&
				this.graph === graph &&
				isRightGroupTab(target) &&
				target.getViewState().type !== "empty"
			) {
				this.rememberSplitGroup(target);
			}
		} finally {
			if (!leaves.has(target) && target.getViewState().type === "empty") {
				target.detach();
			}
		}
	}

	/** Populate Obsidian's link or file menu and delegate confirmed deletion to FileManager. */
	private showContextMenu(
		target: TAbstractFile | null,
		{ x, y, keyboard, holdHover }: GraphMenuAnchor,
	): void {
		this.dismissContextMenu();
		if (!target) {
			return;
		}
		const { fileManager, metadataCache, vault, workspace } = this.app;
		const { path, parent } = target;
		// The desktop system popup cannot be dismissed through Menu.hide().
		const menu = new Menu().setUseNativeMenu(false);
		if (target instanceof TFolder) {
			const graph = this.graph;
			this.folderMenu.populate(menu, target, () => {
				const reveal = graph?.captureCreationReveal(
					() => this.source.refreshAfterEdit(),
					{ kind: "folder", path },
				);
				return (created) => {
					if (this.graph === graph) {
						reveal?.({
							kind:
								created instanceof TFolder ? "folder" : "file",
							path: created.path,
						});
					}
				};
			});
		} else {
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
		}
		if (parent) {
			menu.addItem((item) => {
				item.setTitle(this.t("deleteGraphItem"))
					.setSection("danger")
					.setIcon("lucide-trash-2")
					.setWarning(true)
					.onClick(async () => {
						if (vault.getAbstractFileByPath(path) !== target) {
							return;
						}
						const graph = this.graph;
						const reveal = this.capturePanReveal();
						let confirmed: boolean;
						try {
							confirmed =
								await fileManager.promptForDeletion(target);
						} catch {
							new Notice(this.t("graphItemDeletionFailed"));
							return;
						}
						if (
							confirmed &&
							this.graph === graph &&
							!vault.getAbstractFileByPath(path) &&
							(parent.isRoot()
								? vault.getRoot()
								: vault.getFolderByPath(parent.path)) === parent
						) {
							reveal?.([{ kind: "folder", path: parent.path }]);
						}
					});
			});
		}
		const document = keyboard?.document ?? this.contentEl.ownerDocument;
		const keyboardMenu = keyboard ? new AbortController() : undefined;
		const releaseHover = holdHover?.();
		let returnFocus = false;
		const context = {
			menu,
			finish: () => {
				keyboardMenu?.abort();
				if (this.contextMenu === context) {
					this.contextMenu = undefined;
					try {
						if (returnFocus) {
							keyboard?.restore();
						}
					} finally {
						releaseHover?.();
					}
				}
			},
		};
		this.contextMenu = context;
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
		menu.onHide(context.finish);
		try {
			menu.showAtPosition({ x, y }, document);
		} catch (error) {
			context.finish();
			throw error;
		}
	}

	/** Release hover immediately when replacing a dismissed menu or closing the view. */
	private dismissContextMenu(): void {
		const context = this.contextMenu;
		context?.menu.hide();
		context?.finish();
	}

	onResize(): void {
		this.graph?.resize();
	}

	onClose(): Promise<void> {
		this.dismissContextMenu();
		this.folderMenu.dispose();
		this.unsubscribe?.();
		this.unsubscribe = undefined;
		this.sliderEdits.clear();
		this.splitGroup = undefined;
		this.graph?.dispose();
		this.graph = undefined;
		this.contentEl.classList.remove("gg-view");
		return Promise.resolve();
	}
}
