import { defaultAiSearch, type AiSearchPreferences } from "./ai-search";
import { installFields, type ModelKey } from "../ai/manifest";
import type { LanguagePreference, Translate } from "../i18n";
import type { InstallationChange, SettingsStore } from "./store";
import {
	EMPTY_COLOR_OVERRIDES,
	type PaletteSlot,
	type PaletteTheme,
} from "./palette";
import {
	DEFAULT_FILE_SORT_ORDER,
	type FileSortOrder,
} from "../layout/file-sort";
import {
	BLOCK_SPACING_MAX,
	BLOCK_SPACING_MIN,
	BLOCK_SPACING_STEP,
	DEFAULT_FULL_TEXT_SEARCH,
	DEFAULT_LAYOUT_BALANCE,
	DEFAULT_BLOCK_SPACING,
	DEFAULT_GRID_COLUMNS,
	isGridColumns,
	isBlockSpacing,
	DEFAULT_IMAGE_PREVIEWS,
	DEFAULT_GRID_PREFERENCES,
	sameGridPreferences,
	DEFAULT_SHOW_NOTE_PROPERTIES,
	DEFAULT_SPLIT_ON_OPEN,
	isLayoutBalance,
	normalizeFolderPaths,
	sameFolderPaths,
	type SettingsSnapshot,
	type GraphPreferences,
	type LayoutPreferences,
	type LayoutPreferenceInput,
	type FolderDisplayMode,
} from "./model";

interface SettingsHost {
	openStore(onChange: () => void): SettingsStore;
	update(): void;
	localize(): void;
	configureSearch?(snapshot: SettingsSnapshot): void;
	notice(...args: Parameters<Translate>): void;
}

/** Coordinate committed preferences, window-local edits and profile storage notifications. */
export class SettingsController {
	language: LanguagePreference = "system";
	layoutBalance = DEFAULT_LAYOUT_BALANCE;
	blockSpacing = DEFAULT_BLOCK_SPACING;
	gridColumns = DEFAULT_GRID_COLUMNS;
	colorOverrides = EMPTY_COLOR_OVERRIDES;
	aiEnabledInstallId: string | null = null;
	aiBgeInstallId: string | null = null;
	aiPropertiesModel: ModelKey = "blink";
	aiSearch: AiSearchPreferences = defaultAiSearch;
	async setAiSearchPreferences(
		patch: Partial<AiSearchPreferences>,
		scope: number,
	) {
		if (this.scopeRevision === scope) {
			const changes = Object.fromEntries(
				Object.entries(patch).filter(([key]) =>
					Object.hasOwn(defaultAiSearch, key),
				),
			);
			await this.persist(
				(store, revision) => store.write(changes, revision),
				"ai",
			);
		}
	}
	fullTextSearch = DEFAULT_FULL_TEXT_SEARCH;
	private searchRevision = 0;
	searchExcludedFolders: string[] = [];
	fileSortOrder = DEFAULT_FILE_SORT_ORDER;
	collapsedFolders: string[] = [];
	foldedFolders: string[] = [];
	grid = DEFAULT_GRID_PREFERENCES;
	imagePreviews = DEFAULT_IMAGE_PREVIEWS;
	showNoteProperties = DEFAULT_SHOW_NOTE_PROPERTIES;
	notePropertyExceptions: readonly string[] = [];
	splitOnOpen = DEFAULT_SPLIT_ON_OPEN;
	dismissedReleaseNotesVersion?: string | null;
	shared = true;
	private scopeRevision = 0;
	settingsReady = false;
	settingsBusy = false;
	private writing?: Promise<void>;
	private settingsStore?: SettingsStore;
	private readRevision = 0;
	private disposed = false;
	private draft?: {
		value: LayoutPreferences;
		owner: object;
		document?: Document;
		edit: number;
		phase: "preview" | "commit";
	};
	private nextEdit = 0;

	constructor(private readonly host: SettingsHost) {}

	dispose(): void {
		this.disposed = true;
		this.draft = undefined;
		this.readRevision++;
		this.settingsStore?.dispose();
	}

	get settingsScopeRevision(): number {
		return this.scopeRevision;
	}

	get hasLayoutPreview(): boolean {
		return this.draft !== undefined;
	}

	private get committedLayout(): LayoutPreferences {
		return {
			layoutBalance: this.layoutBalance,
			blockSpacing: this.blockSpacing,
			gridColumns: this.gridColumns,
		};
	}

	layoutPreferencesFor(document?: Document): LayoutPreferences {
		return this.draft && this.draft.document === document
			? this.draft.value
			: this.committedLayout;
	}

	/** Present one coherent transition to the renderer, including its rollback baseline. */
	layoutStateFor(document: Document) {
		const committed = this.committedLayout;
		const draft =
			this.draft?.document === document ? this.draft : undefined;
		return {
			committed,
			desired: draft?.value ?? committed,
			phase: draft?.phase ?? ("idle" as const),
		};
	}

	/** Issue a fresh token for each accepted input so older controls cannot finish it. */
	previewLayoutPreferences(
		patch: Partial<LayoutPreferences>,
		owner: object,
		document?: Document,
	): number | undefined {
		if (this.disposed || !this.settingsReady || this.settingsBusy) {
			return;
		}
		const value = { ...this.layoutPreferencesFor(document), ...patch };
		if (
			!isLayoutBalance(value.layoutBalance) ||
			!isBlockSpacing(value.blockSpacing) ||
			!isGridColumns(value.gridColumns)
		) {
			return;
		}
		const edit = ++this.nextEdit;
		this.draft = { owner, document, value, edit, phase: "preview" };
		this.host.update();
		return edit;
	}

	cancelLayoutPreview(owner?: object, edit?: number): void {
		if (
			!this.draft ||
			(owner && this.draft.owner !== owner) ||
			(edit !== undefined && this.draft.edit !== edit) ||
			this.draft.phase === "commit"
		) {
			return;
		}
		this.draft = undefined;
		this.host.update();
	}

	/** Only the current input may publish a window-local draft; programmatic writes have no owner. */
	async commitLayoutPreferences(
		input: LayoutPreferenceInput,
		owner?: object,
		document?: Document,
		edit?: number,
	): Promise<void> {
		const value = {
			...input,
			gridColumns: input.gridColumns ?? this.gridColumns,
		};
		if (
			this.disposed ||
			!this.settingsReady ||
			this.settingsBusy ||
			!isLayoutBalance(value.layoutBalance) ||
			!isBlockSpacing(value.blockSpacing) ||
			!isGridColumns(value.gridColumns)
		) {
			return;
		}
		if (owner) {
			if (
				!this.draft ||
				this.draft.owner !== owner ||
				this.draft.document !== document ||
				this.draft.edit !== edit
			) {
				return;
			}
			this.draft.value = { ...value };
			this.draft.phase = "commit";
		} else {
			this.draft = undefined;
		}
		await this.saveSettings(value);
	}

	/** Reread the committed profile preference, ignoring stale or unloaded requests. */
	async refreshSettings(): Promise<void> {
		if (this.disposed || this.writing) {
			return;
		}
		const revision = ++this.readRevision;
		try {
			if (!this.settingsStore) {
				this.settingsStore = this.host.openStore(
					() => void this.refreshSettings(),
				);
			}
			const snapshot = await this.settingsStore.read();
			if (this.disposed || revision !== this.readRevision) {
				return;
			}
			this.applySettings(snapshot);
			this.settingsReady = true;
			this.host.update();
		} catch {
			if (this.disposed || revision !== this.readRevision) {
				return;
			}
			this.settingsReady = false;
			this.host.notice("settingsUnavailable");
			this.host.update();
		}
	}

	/** Save language within the currently active settings scope. */
	async setLanguage(language: LanguagePreference): Promise<void> {
		await this.saveSettings({ language });
	}

	/** Reject invalid input without replacing the last committed layout. */
	async setLayoutBalance(layoutBalance: number): Promise<void> {
		if (!isLayoutBalance(layoutBalance)) {
			if (!this.disposed) {
				this.host.notice("invalidLayoutBalance");
				this.host.update();
			}
			return;
		}
		await this.commitLayoutPreferences({
			layoutBalance,
			blockSpacing: this.blockSpacing,
		});
	}

	/** Save the outer block spacing in the active shared or local scope. */
	async setBlockSpacing(blockSpacing: number): Promise<void> {
		if (!isBlockSpacing(blockSpacing)) {
			if (!this.disposed) {
				this.host.notice("invalidBlockSpacing", {
					min: BLOCK_SPACING_MIN,
					max: BLOCK_SPACING_MAX,
					step: BLOCK_SPACING_STEP,
				});
				this.host.update();
			}
			return;
		}
		await this.commitLayoutPreferences({
			layoutBalance: this.layoutBalance,
			blockSpacing,
		});
	}

	/** Save the common column count for both square grid densities. */
	async setGridColumns(gridColumns: number): Promise<void> {
		if (!isGridColumns(gridColumns)) {
			if (!this.disposed) {
				this.host.notice("gridColumnsDescription");
				this.host.update();
			}
			return;
		}
		await this.commitLayoutPreferences({
			...this.committedLayout,
			gridColumns,
		});
	}

	async setPaletteColor(
		theme: PaletteTheme,
		slot: PaletteSlot,
		color: string,
	): Promise<void> {
		await this.persist((store, revision) =>
			store.setPaletteColor(theme, slot, color, revision),
		);
	}

	async resetPalette(theme: PaletteTheme): Promise<void> {
		await this.persist((store, revision) =>
			store.resetPalette(theme, revision),
		);
	}

	async setFullTextSearch(fullTextSearch: boolean): Promise<void> {
		await this.saveSettings({ fullTextSearch });
	}

	async setSearchExcludedFolders(paths: string[]): Promise<void> {
		await this.saveSettings({
			searchExcludedFolders: normalizeFolderPaths(paths),
		});
	}

	async setFileSortOrder(fileSortOrder: FileSortOrder): Promise<void> {
		await this.saveSettings({ fileSortOrder });
	}

	async setImagePreviews(imagePreviews: boolean): Promise<void> {
		await this.saveSettings({ imagePreviews });
	}

	async setShowNoteProperties(
		enabled: boolean,
		path?: string,
	): Promise<void> {
		await this.persist((store, revision) =>
			store.setShowNoteProperties(enabled, path, revision),
		);
	}

	async setSplitOnOpen(splitOnOpen: boolean): Promise<void> {
		await this.saveSettings({ splitOnOpen });
	}

	/** Record an explicit dismissal in the active settings scope. */
	async dismissReleaseNotes(version: string): Promise<void> {
		const revision = this.scopeRevision;
		while (this.writing) {
			await this.writing;
		}
		if (
			revision === this.scopeRevision &&
			this.dismissedReleaseNotesVersion !== version
		) {
			await this.persist(
				(store, scope) =>
					store.write(
						{ dismissedReleaseNotesVersion: version },
						scope,
					),
				"dismissal",
			);
		}
	}

	/** Save the explicit state of the folders targeted in the current view. */
	async setFoldersCollapsed(
		paths: readonly string[],
		collapsed: boolean,
		rootCollapsed?: boolean,
	): Promise<void> {
		await this.persist((store, revision) =>
			store.setFoldersCollapsed(
				paths,
				collapsed,
				revision,
				rootCollapsed,
			),
		);
	}

	/** Save the explicit display mode of the targeted paths. */
	async setFoldersDisplay(
		paths: readonly string[],
		mode: FolderDisplayMode,
		updateRoot = false,
	): Promise<void> {
		await this.persist((store, revision) =>
			store.setFoldersDisplay(paths, mode, revision, updateRoot),
		);
	}

	async setGridMode(enabled: boolean, path?: string): Promise<void> {
		await this.persist((store, revision) =>
			store.setGridMode(enabled, path, revision),
		);
	}

	/** Change the profile-wide scope, promoting this vault's values when sharing. */
	async setShared(shared: boolean): Promise<void> {
		this.cancelLayoutPreview();
		await this.persist((store, revision) =>
			store.setShared(shared, revision),
		);
	}

	/** Never apply a late download to a newly selected settings scope. */
	async setAiEnabledInstallId(
		change: InstallationChange,
		revision: number,
	): Promise<boolean> {
		if (this.scopeRevision !== revision) {
			return false;
		}
		const saved = await this.persist(
			(store, scope) => store.setAiEnabledInstallId(change, scope),
			"ai",
		);
		return (
			saved &&
			!this.disposed &&
			this.scopeRevision === revision &&
			this[installFields[change.key]] === change.id
		);
	}
	async assignAiModel(
		feature: "properties",
		key: ModelKey,
		id: string,
		revision: number,
	) {
		const field = "aiPropertiesModel";
		if (feature !== "properties" || this.scopeRevision !== revision) {
			return false;
		}
		const saved = await this.persist(
			(store, scope) => store.assignAiModel(field, key, id, scope),
			"ai",
		);
		return (
			saved &&
			!this.disposed &&
			this.scopeRevision === revision &&
			this[installFields[key]] === id &&
			this[field] === key
		);
	}
	private saveSettings(patch: Partial<GraphPreferences>) {
		return this.persist(
			(store, revision) => store.write(patch, revision),
			"layoutBalance" in patch ||
				"blockSpacing" in patch ||
				"gridColumns" in patch
				? "layout"
				: "fullTextSearch" in patch || "searchExcludedFolders" in patch
					? "search"
					: "settings",
		);
	}

	/** Publish committed changes and reconcile external writes, including stale scope failures. */
	private async persist(
		save: (
			store: SettingsStore,
			revision: number,
		) => Promise<SettingsSnapshot>,
		kind:
			"settings" | "layout" | "dismissal" | "search" | "ai" = "settings",
	): Promise<boolean> {
		if (
			this.disposed ||
			this.settingsBusy ||
			!this.settingsReady ||
			!this.settingsStore
		) {
			return false;
		}
		// An outside click can dismiss the release and edit a setting in the same event.
		// Serialize the writes without disabling the clicked control during capture.
		const previous = this.writing;
		const revision = this.scopeRevision;
		let finish!: () => void;
		const writing = new Promise<void>((resolve) => {
			finish = resolve;
		});
		this.writing = writing;
		this.settingsBusy = kind !== "dismissal" && kind !== "ai";
		this.readRevision++;
		let saved = false;
		try {
			if (this.settingsBusy) {
				this.host.update();
			}
			if (previous) {
				await previous;
				if (this.disposed) {
					return false;
				}
			}
			const snapshot = await save(this.settingsStore, revision);
			if (this.disposed) {
				return false;
			}
			this.applySettings(snapshot, kind === "search");
			saved = true;
		} catch {
			if (!this.disposed) {
				this.host.notice("saveSettingsFailed");
			}
		} finally {
			if (kind === "layout") {
				this.draft = undefined;
			}
			if (this.writing === writing) {
				this.writing = undefined;
				this.settingsBusy = false;
			}
			finish();
			if (!this.disposed) {
				this.host.update();
			}
		}
		await this.refreshSettings();
		return saved;
	}

	private applySettings(
		snapshot: SettingsSnapshot,
		retrySearch = false,
	): void {
		const scopeChanged =
			snapshot.shared !== this.shared ||
			snapshot.scopeRevision !== this.scopeRevision;
		const layoutChanged =
			snapshot.layoutBalance !== this.layoutBalance ||
			snapshot.blockSpacing !== this.blockSpacing ||
			snapshot.gridColumns !== this.gridColumns;
		if (scopeChanged || layoutChanged) {
			this.draft = undefined;
		}
		const languageChanged = this.language !== snapshot.language;
		this.language = snapshot.language;
		this.layoutBalance = snapshot.layoutBalance;
		this.blockSpacing = snapshot.blockSpacing;
		this.gridColumns = snapshot.gridColumns;
		this.colorOverrides = snapshot.colorOverrides;
		const exclusionsChanged = !sameFolderPaths(
			this.searchExcludedFolders,
			snapshot.searchExcludedFolders,
		);
		const configureSearch =
			!this.settingsReady ||
			retrySearch ||
			scopeChanged ||
			this.searchRevision !== snapshot.searchRevision ||
			this.fullTextSearch !== snapshot.fullTextSearch ||
			exclusionsChanged;
		this.searchRevision = snapshot.searchRevision;
		const { aiSearchMode, aiCardMode, aiSearchPreferExact } = snapshot;
		this.aiSearch = { aiSearchMode, aiCardMode, aiSearchPreferExact };
		this.aiEnabledInstallId = snapshot.aiEnabledInstallId;
		this.aiBgeInstallId = snapshot.aiBgeInstallId;
		this.aiPropertiesModel = snapshot.aiPropertiesModel;
		this.fullTextSearch = snapshot.fullTextSearch;
		if (exclusionsChanged) {
			this.searchExcludedFolders = snapshot.searchExcludedFolders;
		}
		this.fileSortOrder = snapshot.fileSortOrder;
		this.imagePreviews = snapshot.imagePreviews;
		this.showNoteProperties = snapshot.showNoteProperties;
		this.notePropertyExceptions = snapshot.notePropertyExceptions;
		this.splitOnOpen = snapshot.splitOnOpen;
		this.dismissedReleaseNotesVersion =
			snapshot.dismissedReleaseNotesVersion;
		if (
			!sameFolderPaths(this.collapsedFolders, snapshot.collapsedFolders)
		) {
			this.collapsedFolders = snapshot.collapsedFolders;
		}
		if (!sameFolderPaths(this.foldedFolders, snapshot.foldedFolders)) {
			this.foldedFolders = snapshot.foldedFolders;
		}
		if (!sameGridPreferences(this.grid, snapshot.grid)) {
			this.grid = snapshot.grid;
		}
		this.shared = snapshot.shared;
		this.scopeRevision = snapshot.scopeRevision;
		if (languageChanged || this.language === "system") {
			this.host.localize();
		}
		if (configureSearch) {
			this.host.configureSearch?.(snapshot);
		}
	}
}
