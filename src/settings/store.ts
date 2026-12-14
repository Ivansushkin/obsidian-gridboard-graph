import {
	normalizePreferences,
	updateCollapsedFolders,
	updateFolderDisplay,
	updateGridMode,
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

/** Persist all preferences in one atomic profile-wide or vault-specific scope. */
export class SettingsStore {
	private readonly channel = new BroadcastChannel(CHANNEL);
	private readonly transactions = new Set<IDBTransaction>();
	private database?: Promise<IDBDatabase>;
	private connection?: IDBDatabase;
	private cancelOpening?: () => void;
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
		validatePreferencesPatch(patch);
		return this.transact(expectedScopeRevision, () => patch);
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

	/** Persist defaults for missing or invalid fields in the same settings transaction. */
	private hasCurrentPreferences(
		value: unknown,
		normalized: GraphPreferences,
	): boolean {
		if (!value || typeof value !== "object") {
			return false;
		}
		const fields = value as Record<string, unknown>;
		return Object.entries(normalized).every(
			([key, field]) => fields[key] === field,
		);
	}

	/** Cancel pending operations and release both cross-window and database resources. */
	dispose(): void {
		if (this.disposed) {
			return;
		}
		this.disposed = true;
		this.channel.close();
		this.cancelOpening?.();
		this.cancelOpening = undefined;
		for (const transaction of this.transactions) {
			try {
				transaction.abort();
			} catch {
				// Final events can still be queued after a transaction has finished.
			}
		}
		this.transactions.clear();
		this.connection?.close();
		this.connection = undefined;
		this.database = undefined;
	}

	/** Retry failed opens and close connections that arrive after disposal or a blocked upgrade. */
	private open(): Promise<IDBDatabase> {
		if (this.disposed) {
			return Promise.reject(new Error("Graph settings store is closed"));
		}
		if (this.database) {
			return this.database;
		}
		const opening = new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open(DATABASE, 1);
			let cancelled = false;
			const cancel = () => {
				cancelled = true;
				reject(new Error("Graph settings store is closed"));
			};
			this.cancelOpening = cancel;
			const finish = () => {
				if (this.cancelOpening === cancel) {
					this.cancelOpening = undefined;
				}
			};
			request.onupgradeneeded = () => {
				if (cancelled || this.disposed) {
					request.transaction?.abort();
					return;
				}
				request.result.createObjectStore(SETTINGS);
			};
			request.onsuccess = () => {
				finish();
				const db = request.result;
				if (cancelled || this.disposed) {
					db.close();
					reject(new Error("Graph settings store is closed"));
					return;
				}
				this.connection = db;
				db.onversionchange = () => {
					db.close();
					if (this.connection === db) {
						this.connection = undefined;
						this.database = undefined;
					}
				};
				resolve(db);
			};
			request.onerror = () => {
				finish();
				reject(
					request.error ?? new Error("Could not open graph settings"),
				);
			};
			request.onblocked = () => {
				finish();
				cancelled = true;
				reject(new Error("Graph settings upgrade is blocked"));
			};
		});
		const cached = opening.catch((error: unknown) => {
			if (this.database === cached) {
				this.database = undefined;
			}
			throw error;
		});
		this.database = cached;
		return cached;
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
		const db = await this.open();
		if (this.disposed) {
			throw new Error("Graph settings store is closed");
		}
		const transaction = db.transaction(SETTINGS, "readwrite");
		this.transactions.add(transaction);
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
						const revision =
							typeof scope?.revision === "number" &&
							Number.isSafeInteger(scope.revision) &&
							scope.revision >= 0
								? scope.revision
								: 0;
						if (
							expectedRevision !== undefined &&
							expectedRevision !== revision
						) {
							throw new Error(
								"Settings scope changed; reread settings before saving",
							);
						}
						const common = normalizePreferences(commonValue);
						const localValue: unknown = localRequest.result;
						const local =
							localValue && typeof localValue === "object"
								? normalizePreferences(localValue)
								: common;
						if (
							(!activeShared || shared === false) &&
							!this.hasCurrentPreferences(localValue, local)
						) {
							settings.put(local, vaultKey);
						}
						const current =
							shared === false || !activeShared ? local : common;
						const preferences = update
							? { ...current, ...update(current) }
							: current;
						const nextShared = shared ?? activeShared;
						const nextRevision =
							revision + (nextShared !== activeShared ? 1 : 0);
						if (!Number.isSafeInteger(nextRevision)) {
							throw new Error(
								"Settings scope revision is exhausted",
							);
						}
						const savingShared = saving && nextShared;
						if (
							!this.hasCurrentPreferences(commonValue, common) ||
							savingShared
						) {
							settings.put(
								savingShared ? preferences : common,
								PREFERENCES,
							);
						}
						if (saving && !nextShared) {
							settings.put(preferences, vaultKey);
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
		if (saving && !this.disposed) {
			this.channel.postMessage(CHANGE_MESSAGE);
		}
		return result;
	}
}
