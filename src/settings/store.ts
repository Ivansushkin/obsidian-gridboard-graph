import { alternateModel, installFields, type ModelKey } from "../ai/manifest";
import { DatabaseConnection } from "../database";
import {
	normalizePreferences,
	sameFolderPaths,
	updateCollapsedFolders,
	updateFolderDisplay,
	updateGridMode,
	updatePropertyMode,
	validatePreferencesPatch,
	type GraphPreferences,
	type FolderDisplayMode,
	type SettingsSnapshot,
} from "./model";
import {
	isHexColor,
	isPaletteSlot,
	isPaletteTheme,
	type ColorOverrides,
	type PaletteSlot,
	type PaletteTheme,
} from "./palette";

const DATABASE = "gridboard";
const SETTINGS = "settings";
const PREFERENCES = "preferences";
const CHANNEL = "gridboard:settings";
const CHANGE_MESSAGE = "settings-changed";

export interface InstallationChange {
	key: ModelKey;
	id: string | null;
	expected: string | null;
	alternate: string | null;
	verifyAlternate: (id: string) => Promise<boolean>;
}

function readRevision(value: unknown): number {
	return typeof value === "number" &&
		Number.isSafeInteger(value) &&
		value >= 0
		? value
		: 0;
}

function advanceRevision(current: number, changed: boolean): number {
	const next = changed ? current + 1 : current;
	if (!Number.isSafeInteger(next)) {
		throw new Error("Settings revision is exhausted");
	}
	return next;
}

/** Older snapshots included this field even when the optional model was disabled. */
function hasRetiredModel(value: unknown) {
	return (
		!!value &&
		typeof value === "object" &&
		Object.hasOwn(value, "aiGemmaInstallId")
	);
}

/** The cache generation belongs to the stored scope and is never user-editable. */
function storedPreferences(value: unknown) {
	const previous = value as {
		searchRevision?: unknown;
		aiPropertiesModel?: unknown;
	} | null;
	const preferences = normalizePreferences(value);
	if (
		!preferences.aiEnabledInstallId &&
		preferences.aiBgeInstallId &&
		previous?.aiPropertiesModel === "gemma"
	) {
		preferences.aiPropertiesModel = "bge";
	}
	return {
		...preferences,
		searchRevision: readRevision(previous?.searchRevision),
	};
}

/** A disabled and re-enabled index must stay obsolete even if clearing it failed. */
function mergePreferences(
	current: ReturnType<typeof storedPreferences>,
	update: Partial<GraphPreferences>,
) {
	const next = { ...current, ...update };
	next.searchRevision = advanceRevision(
		current.searchRevision,
		next.fullTextSearch !== current.fullTextSearch ||
			!sameFolderPaths(
				next.searchExcludedFolders,
				current.searchExcludedFolders,
			),
	);
	return next;
}

/** Persist all preferences in one atomic profile-wide or vault-specific scope. */
export class SettingsStore {
	private readonly channel = new BroadcastChannel(CHANNEL);
	private readonly transactions = new Set<IDBTransaction>();
	private readonly database = new DatabaseConnection(DATABASE, (db) => {
		db.createObjectStore(SETTINGS);
	});
	private disposed = false;

	constructor(
		private readonly vaultPath: string,
		onChange: () => void,
	) {
		this.channel.onmessage = (event: MessageEvent<unknown>) => {
			if (!this.disposed && event.data === CHANGE_MESSAGE) {
				onChange();
			}
		};
	}

	/** Seed a vault's local preferences once, inside the same transaction as the scope read. */
	read(): Promise<SettingsSnapshot> {
		return this.transact();
	}

	/** Commit a field update only if the caller still observes the active scope. */
	async write(
		patch: Partial<GraphPreferences>,
		expectedScopeRevision: number,
	): Promise<SettingsSnapshot> {
		const changes = validatePreferencesPatch(patch);
		return this.transact(expectedScopeRevision, () => changes);
	}

	/** Verify blobs outside IndexedDB. A competing write invalidates only the
	 * alternate's check, never the action's original installation or scope. */
	async setAiEnabledInstallId(
		{ key, id, expected, alternate, verifyAlternate }: InstallationChange,
		scope: number,
	) {
		const field = installFields[key];
		const other = alternateModel[key];
		const otherField = installFields[other];
		validatePreferencesPatch({ [field]: id });
		const changed = new Error("Alternate installation changed");
		for (;;) {
			let available = false;
			if (alternate !== null) {
				try {
					available = await verifyAlternate(alternate);
				} catch (error) {
					if (error instanceof Error && error.name === "AbortError") {
						throw error;
					}
					// An unreadable alternate cannot take over or block this installation.
				}
			}
			try {
				return await this.transact(scope, (current) => {
					if (current[field] !== expected) {
						throw new Error("Installation changed");
					}
					if (current[otherField] !== alternate) {
						alternate = current[otherField];
						throw changed;
					}
					const update: Partial<GraphPreferences> = { [field]: id };
					if (id && !available) {
						update.aiPropertiesModel = key;
					} else if (!id && available) {
						update.aiPropertiesModel = other;
					}
					return update;
				});
			} catch (error) {
				if (error !== changed) {
					throw error;
				}
			}
		}
	}

	/** Do not bind a feature to an installation disabled by another window. */
	async assignAiModel(
		field: "aiPropertiesModel",
		key: ModelKey,
		id: string,
		scope: number,
	) {
		if (field !== "aiPropertiesModel") {
			throw new Error("Only properties have a model assignment");
		}
		validatePreferencesPatch({ aiPropertiesModel: key });
		return this.transact(scope, (current) => {
			if (!id || current[installFields[key]] !== id) {
				throw new Error("Installation changed");
			}
			return { [field]: key };
		});
	}

	/** Merge one color into the active scope's selected theme inside the write transaction. */
	async setPaletteColor(
		theme: PaletteTheme,
		slot: PaletteSlot,
		color: string,
		expectedScopeRevision: number,
	): Promise<SettingsSnapshot> {
		if (!isPaletteSlot(slot) || !isHexColor(color)) {
			throw new Error("Invalid palette slot or color");
		}
		return this.updatePalette(theme, expectedScopeRevision, (palette) => ({
			...palette,
			[slot]: color,
		}));
	}

	async resetPalette(
		theme: PaletteTheme,
		expectedScopeRevision: number,
	): Promise<SettingsSnapshot> {
		return this.updatePalette(theme, expectedScopeRevision, () => ({}));
	}

	private async updatePalette(
		theme: PaletteTheme,
		expectedScopeRevision: number,
		update: (
			current: ColorOverrides[PaletteTheme],
		) => ColorOverrides[PaletteTheme],
	): Promise<SettingsSnapshot> {
		if (!isPaletteTheme(theme)) {
			throw new Error("Invalid palette theme");
		}
		return this.transact(expectedScopeRevision, (current) => ({
			colorOverrides: {
				...current.colorOverrides,
				[theme]: update(current.colorOverrides[theme]),
			},
		}));
	}

	/** Merge a single or bulk action with the path set read inside the write transaction. */
	async setFoldersCollapsed(
		paths: readonly string[],
		collapsed: boolean,
		expectedScopeRevision: number,
		rootCollapsed?: boolean,
	): Promise<SettingsSnapshot> {
		return this.transact(expectedScopeRevision, (current) => ({
			...(rootCollapsed === undefined
				? {}
				: { grid: { ...current.grid, rootCollapsed } }),
			collapsedFolders: updateCollapsedFolders(
				current.collapsedFolders,
				paths,
				collapsed,
			),
		}));
	}

	/** Apply a display mode to the current scope in one transaction. */
	async setFoldersDisplay(
		paths: readonly string[],
		mode: FolderDisplayMode,
		expectedScopeRevision: number,
		updateRoot = false,
	): Promise<SettingsSnapshot> {
		return this.transact(expectedScopeRevision, (current) =>
			updateFolderDisplay(current, paths, mode, updateRoot),
		);
	}

	async setShowNoteProperties(
		enabled: boolean,
		path: string | undefined,
		expectedScopeRevision: number,
	): Promise<SettingsSnapshot> {
		return this.transact(expectedScopeRevision, (current) =>
			updatePropertyMode(current, enabled, path),
		);
	}

	/** Merge a folder grid override with the committed settings in the active scope. */
	async setGridMode(
		enabled: boolean,
		path: string | undefined,
		expectedScopeRevision: number,
	): Promise<SettingsSnapshot> {
		return this.transact(expectedScopeRevision, (current) => ({
			grid: updateGridMode(current.grid, enabled, path),
		}));
	}

	/** Promote this vault's current values when sharing; retain every local snapshot. */
	async setShared(
		shared: boolean,
		expectedScopeRevision: number,
	): Promise<SettingsSnapshot> {
		if (typeof shared !== "boolean") {
			throw new Error("Invalid settings scope");
		}
		return this.transact(expectedScopeRevision, undefined, shared);
	}

	/** Rewrite the stored snapshot when fields are missing, invalid or outside the schema. */
	private hasCurrentPreferences(
		value: unknown,
		normalized: GraphPreferences,
	): boolean {
		if (!value || typeof value !== "object") {
			return false;
		}
		const fields = value as Record<string, unknown>;
		const entries = Object.entries(normalized);
		return (
			Object.keys(fields).length === entries.length &&
			entries.every(([key, field]) => fields[key] === field)
		);
	}

	/** Cancel pending operations and release both cross-window and database resources. */
	dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		this.channel.close();
		for (const transaction of this.transactions) {
			try {
				transaction.abort();
			} catch {
				// Final events can still be queued after a transaction has finished.
			}
		}
		this.transactions.clear();
		this.database.dispose();
	}

	/** Read scope, validate its revision and update preferences in a single transaction. */
	private async transact(
		expectedRevision?: number,
		update?: (current: GraphPreferences) => Partial<GraphPreferences>,
		shared?: boolean,
	): Promise<SettingsSnapshot> {
		const saving = update !== undefined || shared !== undefined;
		if (
			saving &&
			(typeof expectedRevision !== "number" ||
				!Number.isSafeInteger(expectedRevision) ||
				expectedRevision < 0)
		) {
			throw new Error("Invalid settings scope revision");
		}
		const db = await this.database.open();
		if (this.disposed) {
			throw new Error("Graph settings store is closed");
		}
		const transaction = db.transaction(SETTINGS, "readwrite");
		this.transactions.add(transaction);
		let retireModel = false;
		const result = await new Promise<SettingsSnapshot>(
			(resolve, reject) => {
				let snapshot: SettingsSnapshot;
				let failure: Error | undefined;
				transaction.oncomplete = () => {
					this.transactions.delete(transaction);
					if (this.disposed) {
						reject(new Error("Graph settings store is closed"));
						return;
					}
					resolve(snapshot);
				};
				transaction.onabort = () => {
					this.transactions.delete(transaction);
					reject(
						failure ??
							transaction.error ??
							new Error("Graph settings transaction was aborted"),
					);
				};
				const settings = transaction.objectStore(SETTINGS);
				const vaultKey = ["vault", this.vaultPath];
				const scopeRequest = settings.get("scope");
				const localRequest = settings.get(vaultKey);
				const commonRequest = settings.get(PREFERENCES);
				const fail = (error: unknown) => {
					failure =
						error instanceof Error
							? error
							: new Error("Graph settings operation failed");
					try {
						transaction.abort();
					} catch {
						// An operation can abort the transaction before throwing its own error.
					}
				};
				commonRequest.onsuccess = () => {
					try {
						const commonValue: unknown = commonRequest.result;
						const scope = scopeRequest.result as
							| { shared?: unknown; revision?: unknown }
							| undefined;
						const activeShared = scope?.shared !== false;
						const revision = readRevision(scope?.revision);
						if (
							expectedRevision !== undefined &&
							expectedRevision !== revision
						) {
							throw new Error(
								"Settings scope changed; reread settings before saving",
							);
						}
						const common = storedPreferences(commonValue);
						const localValue: unknown = localRequest.result;
						const retireLocal = hasRetiredModel(localValue);
						const retireShared = hasRetiredModel(commonValue);
						retireModel = retireLocal || retireShared;
						const local =
							localValue && typeof localValue === "object"
								? storedPreferences(localValue)
								: common;
						const useLocal = shared === false || !activeShared;
						const current = useLocal ? local : common;
						const preferences = update
							? mergePreferences(current, update(current))
							: current;
						const nextShared = shared ?? activeShared;
						const nextRevision = advanceRevision(
							revision,
							nextShared !== activeShared,
						);
						const savingLocal = saving && !nextShared;
						if (
							savingLocal ||
							retireLocal ||
							(useLocal &&
								!this.hasCurrentPreferences(localValue, local))
						) {
							settings.put(
								savingLocal ? preferences : local,
								vaultKey,
							);
						}
						const savingShared = saving && nextShared;
						if (
							savingShared ||
							retireShared ||
							!this.hasCurrentPreferences(commonValue, common)
						) {
							settings.put(
								savingShared ? preferences : common,
								PREFERENCES,
							);
						}
						if (nextShared !== activeShared) {
							settings.put(
								{ shared: nextShared, revision: nextRevision },
								"scope",
							);
						}
						snapshot = {
							...preferences,
							shared: nextShared,
							scopeRevision: nextRevision,
						};
					} catch (error) {
						fail(error);
					}
				};
			},
		);
		if (retireModel) {
			// Only after commit. This database holds the retired weights and their per-vault vectors.
			// A blocked delete can finish when older windows close, without delaying settings.
			indexedDB.deleteDatabase("gridboard-ai-gemma");
		}
		if (saving && !this.disposed) {
			this.channel.postMessage(CHANGE_MESSAGE);
		}
		return result;
	}
}
