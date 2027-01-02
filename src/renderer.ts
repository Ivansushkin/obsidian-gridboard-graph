import {
	defaultAiSearch,
	type AiSearchPreferences,
	type ChangeAiSearch,
} from "./settings/ai-search";
import type { SearchSource, SearchMatch } from "./search/types";
import { normalizeGraphData, type GraphData } from "./layout";
import type { GraphEntityTarget, GraphPathChange } from "./layout/model";
import type { FileSortOrder } from "./layout/file-sort";
import type { Translate } from "./i18n";
import {
	EMPTY_COLOR_OVERRIDES,
	type ColorOverrides,
	type PaletteSlot,
	type PaletteTheme,
} from "./settings/palette";
import {
	DEFAULT_LAYOUT_BALANCE,
	DEFAULT_BLOCK_SPACING,
	DEFAULT_GRID_COLUMNS,
	isGridColumns,
	isLayoutBalance,
	isBlockSpacing,
	updateFolderDisplay,
	updateGridMode,
	updatePropertyMode,
	propertyModeFor,
	isGridEnabled,
	type FolderDisplayMode,
	type LayoutOptions,
	type PropertyOptions,
	type LayoutPreferences,
	type LayoutPreferenceInput,
} from "./settings/model";
import type { LayoutSliderKey } from "./settings/layout-sliders";
import type { AiActions } from "./ai/manager";
import { GraphControls } from "./rendering/controls";
import { GraphDom } from "./rendering/dom";
import { GraphFileDrop, type FileDropActions } from "./rendering/file-drop";
import { GraphSearch, type SearchOpenContext } from "./rendering/graph-search";
import type { NotePropertySummary } from "./note-properties";
import {
	GraphScene,
	type GraphContextMenuAction,
	type LayoutAnchorTarget,
} from "./rendering/svg-scene";
import { LayoutSession, samePreferences } from "./rendering/layout-session";
import { GraphViewport } from "./rendering/viewport";
import { matchGraphShortcut } from "./rendering/shortcuts";
import type { LocalizedReleaseNotes } from "./rendering/release-notes";

export type { SearchOpenContext };

interface GraphActions extends FileDropActions {
	changeAiSearch?: ChangeAiSearch;
	open: (
		id: string,
		newLeaf: boolean,
		match?: SearchMatch,
		search?: SearchOpenContext,
	) => void;
	hover?: (id: string, event: MouseEvent, target: SVGElement) => void;
	contextMenu?: GraphContextMenuAction;
	isContextMenuOpen?: () => boolean;
	dismissContextMenu?: () => void;
	imageResource?: (path: string) => string | undefined;
	previewLayoutPreferences?: (
		value: LayoutPreferences,
		key: LayoutSliderKey,
	) => void;
	commitLayoutPreferences?: (
		value: LayoutPreferences,
		key: LayoutSliderKey,
	) => Promise<void>;
	cancelLayoutPreview?: () => void;
	setPaletteColor?: (
		theme: PaletteTheme,
		slot: PaletteSlot,
		value: string,
	) => Promise<void> | void;
	resetPalette?: (theme: PaletteTheme) => Promise<void> | void;
	searchSource?: SearchSource;
	ai?: AiActions;
	subscribeTransfers?: (
		listener: (importing: boolean, moving: boolean) => void,
	) => () => void;
	setFileSortOrder?: (value: FileSortOrder) => Promise<void> | void;
	setShowNoteProperties?: (
		value: boolean,
		path?: string,
	) => Promise<void> | void;
	setImagePreviews?: (value: boolean) => Promise<void> | void;
	setSplitOnOpen?: (value: boolean) => Promise<void> | void;
	setFoldersDisplay?: (
		paths: readonly string[],
		mode: FolderDisplayMode,
		updateRoot?: boolean,
	) => Promise<void> | void;
	setGridMode?: (enabled: boolean, path?: string) => Promise<void> | void;
	refreshSettings?: () => Promise<void> | void;
	dismissReleaseNotes?: () => Promise<void> | void;
}

function validPreferences(value: LayoutPreferences): boolean {
	return (
		isLayoutBalance(value.layoutBalance) &&
		isBlockSpacing(value.blockSpacing) &&
		isGridColumns(value.gridColumns)
	);
}

const initialPreferences: LayoutPreferences = {
	layoutBalance: DEFAULT_LAYOUT_BALANCE,
	blockSpacing: DEFAULT_BLOCK_SPACING,
	gridColumns: DEFAULT_GRID_COLUMNS,
};
const emptyPropertySummaries: ReadonlyMap<string, NotePropertySummary> =
	new Map();
let nextId = 0;

/** Coordinate the shared graph UI, its current vault snapshot and the latest layout request. */
export class GraphRenderer {
	private readonly root: HTMLElement;
	private readonly abort = new AbortController();
	private readonly scene: GraphScene;
	private readonly viewport: GraphViewport;
	private readonly controls: GraphControls;
	private currentDocument?: Document;
	private documentEvents?: AbortController;
	private readonly fileDrop?: GraphFileDrop;
	private readonly layout: LayoutSession;
	private readonly search: GraphSearch;
	private disposed = false;
	private committed = initialPreferences;
	private editRevision = 0;
	private cancelledControlEdit = false;
	private editable = true;

	private colorOverrides = EMPTY_COLOR_OVERRIDES;
	private paletteScopeRevision = 0;

	constructor(
		container: HTMLElement,
		private readonly actions: GraphActions,
		t: Translate,
	) {
		this.root = GraphDom.mount(container, "section", "gg-root");
		const dom = new GraphDom(this.root);
		const markerId = `gridboard-arrow-${nextId++}`;
		this.scene = new GraphScene(
			dom,
			markerId,
			{
				...actions,
				isCurrentFile: (path) => this.layout.isCurrentFile(path),
				toggleFolderProperties: (path) => {
					void this.changeNoteProperties(
						!propertyModeFor(this.layout)(path),
						path,
					);
				},
				setGridMode: (enabled, path) => {
					void this.changeGrid(enabled, path);
				},
				setFolderDisplay: (path, mode) => {
					void this.changeFolders([path], mode, path);
				},
				selectionChanged: (hasPins, target) => {
					this.controls.setPinAvailability(hasPins, target);
					this.layout.selectionChanged(hasPins, target);
				},
				revealFocus: (target) => this.viewport.revealFocus(target),
				returnToSearch: () => this.search.returnToSearch(),
				openFocusedResult: (path, newLeaf) =>
					this.search.openFocusedResult(path, newLeaf),
				searchNavigate: (step, focused) =>
					this.search.navigate(step, focused),
			},
			this.abort.signal,
			t,
		);
		this.controls = new GraphControls(
			dom,
			this.scene.svg,
			markerId,
			{
				ai: actions.ai,
				changeAiSearch: actions.changeAiSearch,
				query: (query) => this.search.setQuery(query),
				resumeSearch: () => this.search.resumeSearch(),
				focusSearchHit: (path) => this.scene.setSearchFocus(path),
				openSearchHit: (hit, newLeaf, match) =>
					this.search.open(hit, newLeaf, match),
				imagePreviews: (enabled) => {
					void this.changeImagePreviews(enabled);
				},
				showNoteProperties: (enabled) => {
					void this.changeNoteProperties(enabled);
				},
				splitOnOpen: actions.setSplitOnOpen
					? (enabled) => {
							void this.changeSplitOnOpen(enabled);
						}
					: undefined,
				dismissReleaseNotes: actions.dismissReleaseNotes,
				fileSortOrder: (value) => {
					void this.changeFileSortOrder(value);
				},
				setPaletteColor: (theme, slot, value) => {
					void this.changePaletteColor(theme, slot, value);
				},
				resetPalette: (theme) => {
					void this.resetPalette(theme);
				},
				grid: (enabled) => {
					void this.changeGrid(enabled);
				},
				folders: (mode) => {
					const { paths, hasRootFiles } =
						this.layout.densityTargets();
					void this.changeFolders(
						paths,
						mode,
						undefined,
						hasRootFiles && mode !== "folded",
					);
				},
				panel: (expanded) => {
					if (!expanded) {
						if (actions.cancelLayoutPreview) {
							actions.cancelLayoutPreview();
						} else {
							void this.cancelLayoutPreview();
						}
					} else {
						void this.refreshSettings();
					}
				},
				input: (key, value) => this.previewControl(key, value),
				change: (key, value) => {
					void this.commitControl(key, value);
				},
				zoom: (factor) => this.viewport.zoom(factor),
				fit: () => this.layout.fit("graph"),
				fitPins: () => this.layout.fit("selection"),
				clearPins: () => this.scene.clearPins(),
			},
			t,
			this.abort.signal,
		);
		const unsubscribeTransfers = actions.subscribeTransfers?.(
			this.controls.panels.tasks.transfer,
		);
		if (unsubscribeTransfers) {
			this.abort.signal.addEventListener("abort", unsubscribeTransfers, {
				once: true,
			});
		}
		this.viewport = new GraphViewport(
			this.scene,
			this.controls,
			{
				cancelPendingCameraFit: () => {
					this.search.cancelPendingFocus();
					this.layout.cancelPendingCameraFit();
				},
			},
			this.abort.signal,
		);
		this.layout = new LayoutSession(
			initialPreferences,
			this.scene,
			this.viewport,
			this.controls,
		);
		this.search = new GraphSearch(
			this.scene,
			this.layout,
			this.viewport,
			this.controls,
			this.abort.signal,
			actions.open,
			actions.searchSource,
			actions.isContextMenuOpen,
		);
		if (actions.beginMove || actions.importFiles) {
			this.fileDrop = new GraphFileDrop(
				dom,
				this.scene,
				this.viewport,
				this.layout,
				actions,
				t,
				this.abort.signal,
			);
		}
		this.controls.viewport.addEventListener(
			"keydown",
			(event) => this.onGraphShortcut(event),
			{ capture: true, signal: this.abort.signal },
		);
		this.controls.setImagePreviews(this.layout.imagePreviews);
		this.controls.setShowNoteProperties(
			this.layout.showNoteProperties,
			this.layout.notePropertyExceptions.length > 0,
		);
		this.controls.palette.sync(
			this.colorOverrides,
			this.editable,
			this.paletteScopeRevision,
		);
		for (const type of [
			"pointerover",
			"pointermove",
			"pointerdown",
			"focusin",
			"keydown",
			"dragenter",
			"wheel",
		] as const) {
			this.root.addEventListener(type, () => this.syncDocument(), {
				capture: true,
				signal: this.abort.signal,
			});
		}
		this.syncDocument();
		this.localize();
	}

	/** Handle graph shortcuts without taking input from the surrounding workspace or dialogs. */
	private onGraphShortcut(event: KeyboardEvent): void {
		const action = matchGraphShortcut(event);
		const target = event.target as Element | null;
		if (
			!action ||
			!target ||
			(!this.scene.keyboard.itemAt(target) &&
				target !== this.scene.svg &&
				!(
					this.controls.overlay.contains(target) &&
					target.closest("button")
				)) ||
			this.actions.isContextMenuOpen?.() ||
			this.controls.overlay.querySelector(
				".gg-file-sort-menu:popover-open",
			) ||
			!this.controls.runShortcut(action)
		) {
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		if (action === "fit") {
			this.viewport.revealActiveFocus();
		}
	}

	private async refreshSettings(): Promise<void> {
		try {
			await this.actions.refreshSettings?.();
		} catch {
			// Storage failures are reported by the host.
		}
	}

	localize(): void {
		this.controls.localize();
		this.scene.localize();
		this.refreshCardMetrics();
		this.controls.updateSliders(this.layout.desired);
		this.layout.refreshStatus();
	}

	/** Update the release overlay without touching graph geometry or camera state. */
	setReleaseNotes(
		notes: LocalizedReleaseNotes | undefined,
		autoShow: boolean,
	): void {
		this.controls.panels.updateRelease(notes, autoShow);
	}

	/** Apply the host's committed and transient choices in one transition per view. */
	applyLayoutState(
		committedInput: LayoutPreferenceInput,
		desiredInput: LayoutPreferenceInput,
		phase: "idle" | "preview" | "commit",
		options: Partial<LayoutOptions> = {},
	): Promise<void> {
		const committed = {
			...committedInput,
			gridColumns:
				committedInput.gridColumns ?? this.committed.gridColumns,
		};
		const desired = {
			...desiredInput,
			gridColumns: desiredInput.gridColumns ?? committed.gridColumns,
		};
		if (
			this.disposed ||
			!validPreferences(committed) ||
			!validPreferences(desired)
		) {
			return Promise.resolve();
		}
		if (
			phase === "idle" &&
			this.layout.previewActive &&
			!samePreferences(desired, this.layout.desired)
		) {
			this.cancelledControlEdit = true;
			this.editRevision++;
		}
		this.committed = { ...committed };
		this.controls.setImagePreviews(
			options.imagePreviews ?? this.layout.imagePreviews,
		);
		const showNoteProperties =
			options.showNoteProperties ?? this.layout.showNoteProperties;
		this.controls.setShowNoteProperties(
			showNoteProperties,
			(
				options.notePropertyExceptions ??
				this.layout.notePropertyExceptions
			).length > 0,
		);
		this.controls.setFileSortOrder(
			options.fileSortOrder ?? this.layout.fileSortOrder,
		);
		if (phase === "preview") {
			if (this.editable) {
				this.layout.preview(desired, options);
			}
			return Promise.resolve();
		}
		return this.layout.finish(desired, false, options);
	}

	setLayoutPreferences(
		balance: number,
		spacing: number,
		gridColumns = this.committed.gridColumns,
	): Promise<void> {
		const value = {
			layoutBalance: balance,
			blockSpacing: spacing,
			gridColumns,
		};
		if (
			this.layout.previewActive &&
			samePreferences(this.committed, value) &&
			!samePreferences(this.layout.desired, value)
		) {
			return Promise.resolve();
		}
		return this.applyLayoutState(value, value, "idle");
	}

	setLayoutBalance(value: number): Promise<void> {
		return this.setLayoutPreferences(value, this.committed.blockSpacing);
	}

	setBlockSpacing(value: number): Promise<void> {
		return this.setLayoutPreferences(this.committed.layoutBalance, value);
	}

	previewLayoutPreferences(input: LayoutPreferenceInput): void {
		const value = {
			...input,
			gridColumns: input.gridColumns ?? this.committed.gridColumns,
		};
		if (!this.disposed && this.editable && validPreferences(value)) {
			this.layout.preview(value);
		}
	}

	finishLayoutPreview(input: LayoutPreferenceInput): Promise<void> {
		const value = {
			...input,
			gridColumns: input.gridColumns ?? this.committed.gridColumns,
		};
		if (this.disposed || !validPreferences(value)) {
			return Promise.resolve();
		}
		return this.layout.finish(value);
	}

	cancelLayoutPreview(): Promise<void> {
		if (!this.layout.previewActive) {
			return Promise.resolve();
		}
		return this.rollbackPreview();
	}

	private rollbackPreview(): Promise<void> {
		this.editRevision++;
		this.cancelledControlEdit = true;
		return this.layout.finish(this.committed, true);
	}

	private previewControl(key: LayoutSliderKey, value: number): void {
		const next = { ...this.layout.desired, [key]: value };
		if (!this.editable || !validPreferences(next)) {
			return;
		}
		this.editRevision++;
		this.cancelledControlEdit = false;
		if (this.actions.previewLayoutPreferences) {
			this.actions.previewLayoutPreferences(next, key);
		} else {
			this.previewLayoutPreferences(next);
		}
	}

	private async commitControl(
		key: LayoutSliderKey,
		value: number,
	): Promise<void> {
		const next = { ...this.layout.desired, [key]: value };
		if (
			!this.editable ||
			this.cancelledControlEdit ||
			!validPreferences(next)
		) {
			return;
		}
		const revision = ++this.editRevision;
		if (!this.actions.commitLayoutPreferences) {
			await this.applyLayoutState(next, next, "commit");
			return;
		}
		try {
			await this.actions.commitLayoutPreferences(next, key);
		} catch {
			if (!this.disposed && revision === this.editRevision) {
				await this.rollbackPreview();
			}
		}
	}

	/** Apply palette overrides at the root so existing cards inherit the new colors. */
	setColorOverrides(overrides: ColorOverrides, scopeRevision = 0): void {
		if (this.disposed) {
			return;
		}
		this.colorOverrides = overrides;
		this.paletteScopeRevision = scopeRevision;
		this.controls.palette.sync(overrides, this.editable, scopeRevision);
	}

	refreshPalette(): void {
		if (!this.disposed) {
			this.controls.palette.refreshTheme(true);
			this.refreshCardMetrics();
		}
	}

	private async changePaletteColor(
		theme: PaletteTheme,
		slot: PaletteSlot,
		value: string,
	): Promise<void> {
		try {
			if (this.actions.setPaletteColor) {
				await this.actions.setPaletteColor(theme, slot, value);
			} else {
				this.setColorOverrides(
					{
						...this.colorOverrides,
						[theme]: {
							...this.colorOverrides[theme],
							[slot]: value,
						},
					},
					this.paletteScopeRevision,
				);
			}
		} catch {
			// The host reports storage failures and confirms the palette on success.
		}
	}

	private async resetPalette(theme: PaletteTheme): Promise<void> {
		try {
			if (this.actions.resetPalette) {
				await this.actions.resetPalette(theme);
			} else {
				this.setColorOverrides(
					{
						...this.colorOverrides,
						[theme]: {},
					},
					this.paletteScopeRevision,
				);
			}
		} catch {
			// The host reports storage failures and confirms the palette on success.
		}
	}

	/** Let an active graph handle Escape before focus has entered its toolbar. */
	closeUnfocusedPanel(): boolean {
		return (
			!this.disposed &&
			!this.actions.isContextMenuOpen?.() &&
			!this.scene.svg.classList.contains("is-transferring") &&
			this.controls.panels.closeActive()
		);
	}

	/** Focus this view's search field when the host invokes its find shortcut. */
	focusSearch(): boolean {
		if (this.disposed) {
			return false;
		}
		this.search.resumeSearch();
		return this.controls.focusSearch();
	}

	setSearchOptions(
		enabled: boolean,
		excluded: readonly string[],
		options: AiSearchPreferences = defaultAiSearch,
		scope = 0,
	): void {
		if (!this.disposed) {
			this.search.configure(enabled, excluded, options);
			this.controls.aiSettings?.sync(options, scope, enabled);
		}
	}

	/** Use the saved order in Obsidian and keep the demo selection in memory. */
	private async changeFileSortOrder(order: FileSortOrder): Promise<void> {
		if (!this.editable || order === this.layout.fileSortOrder) {
			return;
		}
		const { setFileSortOrder } = this.actions;
		await this.changeLayout(
			{ fileSortOrder: order },
			setFileSortOrder && (() => setFileSortOrder(order)),
			(options) => options.fileSortOrder === order,
		);
	}

	/** Keep the switch on its confirmed value until the host saves the preference. */
	private async changeImagePreviews(enabled: boolean): Promise<void> {
		if (!this.editable || enabled === this.layout.imagePreviews) {
			return;
		}
		const { setImagePreviews } = this.actions;
		await this.changeLayout(
			{ imagePreviews: enabled },
			setImagePreviews && (() => setImagePreviews(enabled)),
			(options) => options.imagePreviews === enabled,
		);
	}

	/** Apply the confirmed preference in Obsidian and keep demo changes in memory. */
	private async changeNoteProperties(
		enabled: boolean,
		path?: string,
	): Promise<void> {
		if (!this.editable) {
			return;
		}
		const { setShowNoteProperties } = this.actions;
		await this.changeLayout(
			updatePropertyMode(this.layout, enabled, path),
			setShowNoteProperties &&
				(() => setShowNoteProperties(enabled, path)),
			(options) =>
				path !== undefined
					? propertyModeFor(options)(path) === enabled
					: options.showNoteProperties === enabled &&
						options.notePropertyExceptions.length === 0,
			path !== undefined
				? { kind: "folder", path, control: "properties" }
				: undefined,
		);
	}

	/** Synchronize the opening preference without updating the layout session. */
	setSplitOnOpen(enabled: boolean): void {
		if (!this.disposed) {
			this.controls.setSplitOnOpen(enabled);
		}
	}

	private async changeSplitOnOpen(enabled: boolean): Promise<void> {
		try {
			await this.actions.setSplitOnOpen?.(enabled);
		} catch {
			// The host reports storage failures and confirms the saved preference.
		}
	}

	/** Apply one folder or a bulk command through the host, or in memory in the demo. */
	private async changeFolders(
		paths: readonly string[],
		mode: FolderDisplayMode,
		anchorPath?: string,
		updateRoot = false,
	): Promise<void> {
		if (!this.editable || (!paths.length && !updateRoot)) {
			return;
		}
		if (mode === "folded") {
			this.search.closeRevealedPath(paths);
		}
		const anchorToHeading =
			mode === "folded" ||
			(anchorPath !== undefined &&
				this.layout.foldedFolders.includes(anchorPath));
		const { setFoldersDisplay } = this.actions;
		await this.changeLayout(
			updateFolderDisplay(this.layout, paths, mode, updateRoot),
			setFoldersDisplay &&
				(() => setFoldersDisplay(paths, mode, updateRoot)),
			({ collapsedFolders, foldedFolders, grid }) => {
				const folded = new Set(foldedFolders);
				if (mode === "folded") {
					return paths.every((path) => folded.has(path));
				}
				const compact = new Set(collapsedFolders);
				return (
					(!updateRoot ||
						grid.rootCollapsed === (mode === "compact")) &&
					paths.every(
						(path) =>
							!folded.has(path) &&
							compact.has(path) === (mode === "compact"),
					)
				);
			},
			anchorPath
				? {
						kind: "folder",
						path: anchorPath,
						...(anchorToHeading
							? {}
							: { control: "density", displayMode: mode }),
					}
				: undefined,
		);
	}

	/** Apply a grid preference through the host or the standalone graph. */
	private async changeGrid(enabled: boolean, path?: string): Promise<void> {
		if (!this.editable) {
			return;
		}
		const { setGridMode } = this.actions;
		await this.changeLayout(
			{ grid: updateGridMode(this.layout.grid, enabled, path) },
			setGridMode && (() => setGridMode(enabled, path)),
			({ grid }) =>
				path
					? isGridEnabled(grid, path) === enabled
					: grid.enabled === enabled && grid.exceptions.length === 0,
			path ? { kind: "folder", path, control: "grid" } : undefined,
		);
	}

	/** Preserve the initiating view's camera through the host's confirmed layout update. */
	private async changeLayout(
		options: Partial<LayoutOptions>,
		save: (() => Promise<void> | void) | undefined,
		matches: (options: LayoutOptions) => boolean,
		target: LayoutAnchorTarget | undefined = this.viewport
			.panelLayoutTarget,
	): Promise<void> {
		const displayChanged =
			options.imagePreviews !== undefined ||
			options.showNoteProperties !== undefined;
		const finish = this.layout.anchorLayout(
			target,
			matches,
			displayChanged,
		);
		try {
			await (save ? save() : this.applyStandaloneLayout(options));
			finish();
		} catch {
			finish(true);
			// The host reports storage failures and retains the confirmed preference.
		}
	}

	private applyStandaloneLayout(
		options: Partial<LayoutOptions>,
	): Promise<void> {
		return this.applyLayoutState(
			this.committed,
			this.layout.desired,
			this.layout.previewActive ? "preview" : "idle",
			options,
		);
	}

	setSettingsState(ready: boolean, busy: boolean): void {
		this.editable = ready && !busy;
		this.controls.setEditable(this.editable);
		this.controls.palette.sync(
			this.colorOverrides,
			this.editable,
			this.paletteScopeRevision,
		);
		this.scene.setFoldersEditable(this.editable);
	}

	/** Copy mutable input from preview and other standalone callers. */
	setData(
		data: GraphData,
		summaries: ReadonlyMap<
			string,
			NotePropertySummary
		> = emptyPropertySummaries,
	): Promise<void> {
		if (this.disposed) {
			return Promise.resolve();
		}
		return this.setSnapshot(normalizeGraphData(data), summaries);
	}

	/** Adopt a canonical snapshot shared by the vault source across open graph views. */
	setSnapshot(
		snapshot: GraphData,
		summaries: ReadonlyMap<
			string,
			NotePropertySummary
		> = emptyPropertySummaries,
		pathChanges: readonly GraphPathChange[] = [],
		recoveredDeadlines = false,
		properties?: PropertyOptions,
	): Promise<void> {
		if (this.disposed) {
			return Promise.resolve();
		}
		this.search.setSnapshot(snapshot, pathChanges);
		return this.layout.setSnapshot(
			snapshot,
			pathChanges,
			summaries,
			recoveredDeadlines,
			properties,
		);
	}

	/** Recalculate only when the font metrics or translated presentation may have changed. */
	private readonly refreshCardMetrics = (): void => {
		if (!this.disposed) {
			this.scene.cardMeasurer.clear();
			void this.layout.refreshCardSizes();
		}
	};

	private resetInteraction(): void {
		this.fileDrop?.finish(null);
		this.viewport.cancelPan();
		this.scene.resetPointer();
		this.search.cancelPendingFocus();
	}

	/** A detached Obsidian pane may be adopted into another document. */
	private syncDocument(): void {
		const doc = this.root.ownerDocument;
		if (this.disposed || doc === this.currentDocument) {
			return;
		}
		this.documentEvents?.abort();
		if (this.currentDocument) {
			this.resetInteraction();
			this.layout.cancelTransientReveal();
			this.actions.dismissContextMenu?.();
		}
		this.currentDocument = doc;
		this.controls.panels.syncDocument();
		const { signal } = (this.documentEvents = new AbortController());
		this.scene.bindDocument(signal);
		doc.fonts.addEventListener("loadingdone", this.refreshCardMetrics, {
			signal,
		});
		const win = doc.defaultView;
		win?.addEventListener("blur", () => this.resetInteraction(), {
			signal,
		});
		doc.addEventListener(
			"visibilitychange",
			() => {
				if (doc.hidden) {
					this.resetInteraction();
					this.layout.cancelTransientReveal();
				}
			},
			{ signal },
		);
		if (win) {
			const observer = new win.ResizeObserver(([entry]) => {
				if (signal.aborted || !entry) {
					return;
				}
				if (!entry.contentRect.width || !entry.contentRect.height) {
					this.resetInteraction();
					this.layout.cancelTransientReveal();
				}
			});
			observer.observe(this.scene.svg);
			signal.addEventListener("abort", () => observer.disconnect(), {
				once: true,
			});
		}
		this.refreshCardMetrics();
	}

	setSplitFile(path?: string): void {
		this.scene.setSplitFile(path);
	}

	refreshImagePreview(path: string): void {
		if (!this.disposed) {
			this.scene.refreshImagePreview(path);
		}
	}

	/** Capture the view's camera at the start of a creation. */
	captureCreationReveal(
		refresh?: () => void,
		origin?: GraphEntityTarget,
	): (target: GraphEntityTarget) => void {
		const reveal = this.layout.captureEntityReveal(refresh, origin);
		return (target) => reveal([target]);
	}

	/** Pan to the surviving targets after a vault edit without changing zoom. */
	capturePanReveal(refresh?: () => void, origin?: GraphEntityTarget) {
		return this.layout.captureEntityReveal(refresh, origin, "pan");
	}

	resize(): void {
		this.syncDocument();
		this.controls.palette.refreshTheme();
		this.scene.schedulePointerCheck();
		if (this.scene.needsMeasure && this.root.getClientRects().length) {
			void this.layout.refreshCardSizes();
		}
		// A pending layout owns the first fit, even across repeated resize events.
		if (this.layout.status !== "busy") {
			this.viewport.resize();
			this.viewport.revealActiveFocus();
		}
	}

	dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		this.actions.cancelLayoutPreview?.();
		this.layout.dispose();
		this.controls.palette.dispose();
		this.documentEvents?.abort();
		this.viewport.cancelPan();
		this.scene.cardMeasurer.destroy();
		this.abort.abort();
		this.root.remove();
	}
}
