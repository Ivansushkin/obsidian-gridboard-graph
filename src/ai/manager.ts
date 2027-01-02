import type { IndexCoverage } from "../search/types";
import { AnalysisScheduler } from "./scheduler";
import {
	defaultModels,
	modelCatalog,
	modelKeys,
	resolveModel,
} from "./features";
import type { GenerateProperties, PropertySession } from "./property-types";
import { generateProperties } from "./property-batch";
import type { SettingsController } from "../settings/controller";
import { ModelInstallation, type Download } from "./installation";
import { alternateModel, type ModelKey, type ModelError } from "./manifest";

type Phase =
	| "initial"
	| "installing"
	| "verifying"
	| "saving"
	| "enabled"
	| "disabled"
	| "damaged"
	| "reading"
	| "removing";
export type IndexStatus =
	| { done: number; total: number }
	| "failed"
	| "partial"
	| "preparing"
	| "ready"
	| "off"
	| "idle";
export interface AiState {
	index?: IndexStatus;
	coverage?: IndexCoverage;
	catalog?: Readonly<Record<ModelKey, AiState>>;
	switching?: boolean;
	assigningProperties?: boolean;
	phase: Phase;
	id?: string;
	received?: number;
	remote?: boolean;
	error?: ModelError;
}

export type AiActivity = "idle" | "query" | "index" | "warm";
type ActivityListener = (activity: AiActivity) => void;

export interface AiActions {
	readonly models?: typeof defaultModels;
	readonly preferredPropertiesModel?: ModelKey;
	generateProperties?: GenerateProperties;
	subscribeActivity?(listener: ActivityListener): () => void;
	preview?: boolean;
	retrySearch?(key?: ModelKey): void;
	subscribe(listener: (state: AiState) => void): () => void;
	refresh(): void | (() => void);
	install(keys?: readonly ModelKey[]): void;
	assignModel?(feature: "properties", key: ModelKey): void;
	cancel(): void;
	setEnabled(enabled: boolean, key?: ModelKey): void;
	remove(id: string): void;
}

type Settings = Pick<
	SettingsController,
	| "aiEnabledInstallId"
	| "aiBgeInstallId"
	| "aiPropertiesModel"
	| "settingsScopeRevision"
	| "setAiEnabledInstallId"
	| "assignAiModel"
>;

/** Route each feature independently, publishing bindings and installation state together. */
export class AiManager implements AiActions {
	readonly scheduler = new AnalysisScheduler();
	readonly generateProperties: GenerateProperties = (
		options,
		signal,
		progress,
	) => {
		const { id, phase } =
			this.installations[this.models.properties.encoding.adapter].state;
		if (
			this.assignment ||
			!this.createSession ||
			!id ||
			phase !== "enabled"
		) {
			throw new Error("Properties unavailable");
		}
		return generateProperties(
			this,
			id,
			this.createSession(),
			options,
			signal,
			progress,
		);
	};
	private readonly activityListeners = new Set<ActivityListener>();
	private readonly operations = {
		index: new Map<symbol, string>(),
		warm: new Map<symbol, string>(),
		query: new Map<symbol, string>(),
	};
	private activity: AiActivity = "idle";

	subscribeActivity(listener: ActivityListener) {
		this.activityListeners.add(listener);
		listener(this.activity);
		return () => this.activityListeners.delete(listener);
	}

	/** Track overlapping worker calls locally, independently of installation and index progress. */
	beginActivity(kind: Exclude<AiActivity, "idle">, installation: string) {
		if (
			!modelKeys.some((key) => {
				const state = this.installations[key].state;
				return state.phase === "enabled" && state.id === installation;
			}) ||
			this.lifetime.signal.aborted
		) {
			return undefined;
		}
		const key = Symbol();
		const active = this.operations[kind];
		active.set(key, installation);
		this.updateActivity();
		return () => {
			if (active.delete(key)) {
				this.updateActivity();
			}
		};
	}

	private resetActivity() {
		this.operations.warm.clear();
		this.operations.index.clear();
		this.operations.query.clear();
		this.updateActivity();
	}

	private updateActivity() {
		const next = this.operations.warm.size
			? "warm"
			: this.operations.index.size
				? "index"
				: this.operations.query.size
					? "query"
					: "idle";
		if (next !== this.activity) {
			this.activity = next;
			for (const listener of this.activityListeners) {
				listener(next);
			}
		}
	}

	private readonly indexes: Record<ModelKey, IndexStatus> = {
		blink: "idle",
		bge: "idle",
	};
	private readonly coverage: Partial<Record<ModelKey, IndexCoverage>> = {};
	private readonly retries: Partial<Record<ModelKey, () => void>> = {};
	retrySearch(key: ModelKey = "blink") {
		this.retries[key]?.();
	}
	isEnabled(key?: ModelKey) {
		return key
			? this.installations[key].state.phase === "enabled"
			: this.state.phase === "enabled";
	}
	progress(
		index: IndexStatus,
		retry?: () => void,
		key: ModelKey = "blink",
		coverage?: IndexCoverage,
	) {
		if (
			this.indexes[key] === index &&
			this.retries[key] === retry &&
			this.coverage[key] === coverage
		) {
			return;
		}
		this.coverage[key] = coverage;
		this.retries[key] = retry;
		this.indexes[key] = index;
		if (this.isEnabled(key)) {
			this.publish();
		}
	}

	private readonly lifetime = new AbortController();
	private readonly installations: Record<ModelKey, ModelInstallation>;
	private readonly listeners = new Set<(state: AiState) => void>();
	private state: AiState = { phase: "reading" };
	private queue?: AbortController;
	private assignment?: symbol;
	models = defaultModels;
	get preferredPropertiesModel() {
		return this.settings.aiPropertiesModel;
	}
	constructor(
		private readonly settings: Settings,
		download: Download,
		private readonly createSession?: () => PropertySession,
	) {
		const installation = (key: ModelKey) =>
			new ModelInstallation(
				key,
				settings,
				download,
				() => this.publish(),
				() => this.installations[alternateModel[key]],
			);
		this.installations = {
			blink: installation("blink"),
			bge: installation("bge"),
		};
		this.publish();
	}

	private enabled() {
		return modelKeys.filter(
			(k) => this.installations[k].state.phase === "enabled",
		);
	}

	private publish() {
		if (this.lifetime.signal.aborted) {
			return;
		}
		const enabled = this.enabled();
		const preferred = this.settings.aiPropertiesModel ?? "blink";
		const properties =
			this.installations[preferred].state.phase === "reading"
				? preferred
				: resolveModel(preferred, enabled);
		// Only properties can move between adapters. A search role never borrows the other encoder.
		this.models = {
			search: modelCatalog.blink,
			properties: modelCatalog[properties],
		};
		const describe = (key: ModelKey): AiState => {
			const item = this.installations[key].state;
			if (
				item.phase !== "enabled" ||
				item.id !== this.state.catalog?.[key].id
			) {
				this.indexes[key] = "idle";
				delete this.retries[key];
				delete this.coverage[key];
			}
			return {
				...item,
				index: item.phase === "enabled" ? this.indexes[key] : undefined,
				coverage: this.coverage[key],
			};
		};
		const catalog = { blink: describe("blink"), bge: describe("bge") };
		if (this.activity !== "idle") {
			for (const operations of Object.values(this.operations)) {
				for (const [token, id] of operations) {
					if (!enabled.some((key) => catalog[key].id === id)) {
						operations.delete(token);
					}
				}
			}
			this.updateActivity();
		}
		// The aggregate drives the toolbar only. Consumers must read each role's own catalog entry.
		const current = catalog[enabled[0] ?? "blink"];
		const state = (this.state = {
			...current,
			catalog,
			assigningProperties: !!this.assignment,
		});
		for (const listener of this.listeners) {
			if (this.state !== state) {
				return;
			}
			listener(state);
		}
	}

	subscribe(listener: (state: AiState) => void) {
		this.listeners.add(listener);
		listener(this.state);
		if (this.listeners.size === 1) {
			for (const key of modelKeys) {
				void this.installations[key].sync();
			}
		}
		return () => {
			this.listeners.delete(listener);
		};
	}
	settingsChanged() {
		for (const key of modelKeys) {
			this.installations[key].settingsChanged();
		}
		this.publish();
	}
	refresh() {
		const releases = modelKeys.map((key) =>
			this.installations[key].refresh(),
		);
		return () => {
			for (const release of releases) {
				release();
			}
		};
	}

	loadVerified(
		id: string,
		key: ModelKey = this.models.search.encoding.adapter,
	) {
		return this.installations[key].loadVerified(id);
	}

	assignModel(feature: "properties", key: ModelKey) {
		if (feature !== "properties") {
			return;
		}
		const installation = this.installations[key];
		const state = installation?.state;
		if (
			state?.phase !== "enabled" ||
			!state.id ||
			state.switching ||
			this.lifetime.signal.aborted
		) {
			return;
		}
		const id = state.id;
		const scope = this.settings.settingsScopeRevision;
		const request = (this.assignment = Symbol());
		this.publish();
		void installation
			.available(id)
			.then(async (valid) => {
				if (
					!valid ||
					request !== this.assignment ||
					this.lifetime.signal.aborted ||
					installation.state.phase !== "enabled" ||
					installation.state.id !== id ||
					installation.state.switching
				) {
					return;
				}
				await this.settings.assignAiModel(feature, key, id, scope);
			})
			.catch(() => installation.sync({ error: "aiStorage" }))
			.finally(() => {
				if (this.assignment === request) {
					this.assignment = undefined;
					this.publish();
				}
			});
	}

	install(keys: readonly ModelKey[] = ["blink"]) {
		void this.installSelected(keys);
	}

	private async installSelected(keys: readonly ModelKey[]) {
		if (this.queue || this.lifetime.signal.aborted) {
			return;
		}
		const queue = (this.queue = new AbortController());
		const scope = this.settings.settingsScopeRevision;
		try {
			for (const key of modelKeys) {
				if (
					queue.signal.aborted ||
					scope !== this.settings.settingsScopeRevision
				) {
					break;
				}
				if (keys.includes(key)) {
					await this.installations[key].install();
					if (this.installations[key].state.error) {
						break;
					}
				}
			}
		} finally {
			this.queue = undefined;
		}
	}
	cancel() {
		this.queue?.abort();
		for (const key of modelKeys) {
			this.installations[key].cancel();
		}
	}
	setEnabled(enabled: boolean, key: ModelKey = "blink") {
		this.installations[key].setEnabled(enabled);
	}
	remove(id: string) {
		for (const key of modelKeys) {
			if (this.installations[key].state.id === id) {
				this.installations[key].remove(id);
				return;
			}
		}
	}
	dispose() {
		this.lifetime.abort();
		this.cancel();
		for (const key of modelKeys) {
			this.installations[key].dispose();
		}
		this.resetActivity();
		this.activityListeners.clear();
		this.listeners.clear();
	}
}
