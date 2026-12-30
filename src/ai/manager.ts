import { AnalysisScheduler } from "./scheduler";
import { defaultModels } from "./features";
import type { GenerateProperties, PropertySession } from "./property-types";
import { generateProperties } from "./property-batch";
import type { SettingsController } from "../settings/controller";
import {
	BLINK,
	MODEL_SIZE,
	ModelFailure,
	type ModelError,
	type ModelFile,
} from "./manifest";
import { ModelStore, type Bundle } from "./store";
import { verify } from "./verify";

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
	| "ready"
	| "off"
	| "idle";
export interface AiState {
	index?: IndexStatus;
	switching?: boolean;
	phase: Phase;
	id?: string;
	received?: number;
	remote?: boolean;
	error?: ModelError;
}

export type AiActivity = "idle" | "query" | "index";
type ActivityListener = (activity: AiActivity) => void;

export interface AiActions {
	readonly models?: typeof defaultModels;
	generateProperties?: GenerateProperties;
	subscribeActivity?(listener: ActivityListener): () => void;
	preview?: boolean;
	retrySearch?(): void;
	subscribe(listener: (state: AiState) => void): () => void;
	refresh(): void | (() => void);
	install(): void;
	cancel(): void;
	setEnabled(enabled: boolean): void;
	remove(id: string): void;
}
type Settings = Pick<
	SettingsController,
	"aiEnabledInstallId" | "settingsScopeRevision" | "setAiEnabledInstallId"
>;
type Download = (
	file: ModelFile,
	signal: AbortSignal,
	onBytes: (received: number) => void,
) => Promise<ArrayBuffer>;
const LOCK = "gridboard:ai";

/** Own one installation per profile, independently of board and panel lifetimes. */
export class AiManager implements AiActions {
	readonly scheduler = new AnalysisScheduler();
	readonly generateProperties: GenerateProperties = (
		options,
		signal,
		progress,
	) => {
		const { id, phase } = this.state;
		if (!this.createSession || !id || phase !== "enabled") {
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
		index: new Set<symbol>(),
		query: new Set<symbol>(),
	};
	private activity: AiActivity = "idle";

	subscribeActivity(listener: ActivityListener) {
		this.activityListeners.add(listener);
		listener(this.activity);
		return () => this.activityListeners.delete(listener);
	}

	/** Track overlapping worker calls locally, independently of installation and index progress. */
	beginActivity(kind: "index" | "query", installation: string) {
		if (
			!this.isEnabled() ||
			this.state.id !== installation ||
			this.lifetime.signal.aborted
		) {
			return undefined;
		}
		const key = Symbol();
		const active = this.operations[kind];
		active.add(key);
		this.updateActivity();
		return () => {
			if (active.delete(key)) {
				this.updateActivity();
			}
		};
	}

	private resetActivity() {
		this.operations.index.clear();
		this.operations.query.clear();
		this.updateActivity();
	}

	private updateActivity() {
		const next = this.operations.index.size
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

	private readonly store = new ModelStore();
	private index: IndexStatus = "idle";
	private retry?: () => void;
	retrySearch() {
		this.retry?.();
	}
	isEnabled() {
		return this.state.phase === "enabled";
	}
	progress(index: IndexStatus, retry?: () => void) {
		this.retry = retry;
		this.index = index;
		if (this.state.phase === "enabled") {
			this.publish(this.state);
		}
	}
	async loadVerified(id: string) {
		try {
			const bundle = await this.store.loadVerified(
				id,
				this.lifetime.signal,
			);
			if (this.state.id !== id || this.state.phase !== "enabled") {
				throw new Error("Installation changed");
			}
			this.checked = id;
			return bundle;
		} catch (error) {
			if (
				error instanceof ModelFailure &&
				this.state.id === id &&
				!this.lifetime.signal.aborted
			) {
				this.damaged = id;
				this.publish({ id, phase: "damaged" });
			}
			throw error;
		}
	}
	private readonly channel = new BroadcastChannel(LOCK);
	private readonly listeners = new Set<(state: AiState) => void>();
	private readonly lifetime = new AbortController();
	private job?: AbortController;
	private state: AiState = { phase: "reading" };
	private waiting = false;
	private checked?: string;
	private damaged?: string;
	private revision = 0;
	private inspections = 0;

	constructor(
		private readonly settings: Settings,
		private readonly download: Download,
		private readonly createSession?: () => PropertySession,
		readonly models = defaultModels,
	) {
		this.channel.onmessage = ({
			data,
		}: MessageEvent<AiState | "changed">) => {
			if (this.job || this.lifetime.signal.aborted) {
				return;
			}
			if (data === "changed") {
				void this.sync();
				return;
			}
			if (
				data?.phase === "installing" ||
				data?.phase === "saving" ||
				data?.phase === "verifying" ||
				data?.phase === "removing"
			) {
				this.observe(data);
			}
		};
		window.addEventListener(
			"focus",
			() => {
				if (this.listeners.size) {
					void this.sync();
				}
			},
			{ signal: this.lifetime.signal },
		);
	}

	subscribe(listener: (state: AiState) => void) {
		this.listeners.add(listener);
		listener(this.state);
		if (this.listeners.size === 1) {
			void this.sync();
		}
		return () => {
			this.listeners.delete(listener);
		};
	}

	private publish(state: AiState, share = false) {
		if (
			this.activity !== "idle" &&
			(state.phase !== "enabled" ||
				state.id !== this.state.id ||
				this.index === "failed")
		) {
			this.resetActivity();
		}
		if (state.phase === "enabled") {
			state = { ...state, index: this.index };
		}
		this.state = state;
		for (const listener of this.listeners) {
			if (this.state !== state) {
				return;
			}
			listener(state);
		}
		if (share && !this.lifetime.signal.aborted) {
			this.channel.postMessage(state);
		}
	}

	/** Waiting for the owner's lock also recovers when its window crashes without broadcasting. */
	private observe(state: AiState) {
		this.publish({ ...state, remote: true });
		if (this.waiting) {
			return;
		}
		this.waiting = true;
		this.revision++;
		void navigator.locks
			.request(
				LOCK,
				{ mode: "shared", signal: this.lifetime.signal },
				() => {},
			)
			.catch(() => {})
			.finally(() => {
				this.waiting = false;
				if (!this.lifetime.signal.aborted) {
					void this.sync();
				}
			});
	}

	settingsChanged() {
		if (this.job) {
			return;
		}
		const { id, phase } = this.state;
		if (id && (phase === "enabled" || phase === "disabled")) {
			const next =
				this.settings.aiEnabledInstallId === id
					? "enabled"
					: "disabled";
			if (next !== phase) {
				this.publish({ id, phase: next });
			}
		}
	}

	refresh() {
		this.inspections++;
		void this.sync();
		return () => {
			this.inspections--;
		};
	}

	/** Only panel inspection or an eligible search needs verified blobs. */
	private async sync(operation?: { error?: ModelError }) {
		if (this.job || this.waiting || this.lifetime.signal.aborted) {
			return;
		}
		const revision = ++this.revision;
		try {
			const meta = await this.store.readStatus();
			if (this.revision !== revision) {
				return;
			}
			const error = operation
				? operation.error
				: meta?.id === this.state.id
					? this.state.error
					: undefined;
			if (!meta) {
				this.publish({ phase: "initial", error });
				return;
			}
			const { id, compatible } = meta;
			if (
				this.inspections > 0 &&
				compatible &&
				id !== this.checked &&
				id !== this.damaged
			) {
				if (this.state.id !== id) {
					this.publish({ phase: "reading" });
				}
				try {
					await this.store.loadVerified(id, this.lifetime.signal);
					if (this.revision !== revision) {
						return;
					}
					this.checked = id;
				} catch (e) {
					if (this.revision !== revision) {
						return;
					}
					if (!(e instanceof ModelFailure)) {
						throw e;
					}
					this.damaged = id;
				}
			}
			if (!compatible || id === this.damaged) {
				this.publish({ phase: "damaged", id, error });
				return;
			}
			this.publish({
				phase:
					this.settings.aiEnabledInstallId === id
						? "enabled"
						: "disabled",
				id,
				error,
			});
		} catch {
			if (this.revision === revision) {
				this.publish({ phase: "initial", error: "aiStorage" });
			}
		}
	}

	private async run(
		action: (signal: AbortSignal) => Promise<void>,
		switching = false,
	) {
		if (this.job || this.waiting || this.lifetime.signal.aborted) {
			return;
		}
		const job = (this.job = new AbortController());
		this.revision++;
		let error: ModelError | undefined;
		try {
			// A choice belongs to this scope. Another window's choice cannot satisfy it.
			if (switching) {
				this.publish({ ...this.state, switching, error: undefined });
			}
			await navigator.locks.request(
				LOCK,
				switching ? { signal: job.signal } : { ifAvailable: true },
				async (lock) => {
					if (job.signal.aborted) {
						return;
					}
					if (!lock) {
						this.observe({ phase: "reading" });
						return;
					}
					await action(job.signal);
				},
			);
		} catch (e) {
			if (!job.signal.aborted) {
				error =
					e instanceof ModelFailure
						? e.key
						: e instanceof DOMException &&
							  e.name === "QuotaExceededError"
							? "aiQuota"
							: "aiStorage";
			}
		} finally {
			this.job = undefined;
			await this.sync({ error });
		}
	}

	private async saveChoice(id: string | null, revision: number) {
		if (!(await this.settings.setAiEnabledInstallId(id, revision))) {
			throw new ModelFailure("aiPreference");
		}
	}

	install() {
		const { phase, id } = this.state;
		if (phase !== "initial" && phase !== "damaged") {
			return;
		}
		const revision = this.settings.settingsScopeRevision;
		void this.run(async (signal) => {
			const current = await this.store.readStatus();
			signal.throwIfAborted();
			if (current?.id !== id) {
				return;
			}
			const bundle: Bundle = new Map();
			let received = 0;
			for (const file of BLINK.files) {
				this.publish({ phase: "installing", received }, true);
				const bytes = await this.download(file, signal, (n) => {
					if (!signal.aborted) {
						this.publish(
							{ phase: "installing", received: received + n },
							true,
						);
					}
				});
				signal.throwIfAborted();
				if (received + file.size === MODEL_SIZE) {
					this.publish({ phase: "verifying" }, true);
				}
				await verify(file, bytes);
				signal.throwIfAborted();
				bundle.set(file.name, new Blob([bytes]));
				received += file.size;
			}
			this.publish({ phase: "saving" }, true);
			const installed = await this.store.commit(bundle, id);
			if (!this.lifetime.signal.aborted) {
				this.channel.postMessage("changed");
			}
			bundle.clear();
			await this.check(installed, signal);
			await this.saveChoice(installed, revision);
		});
	}

	private async check(id: string, signal: AbortSignal) {
		try {
			await this.store.loadVerified(id, signal);
			signal.throwIfAborted();
			this.checked = id;
		} catch (error) {
			if (error instanceof ModelFailure) {
				this.damaged = id;
			}
			throw error;
		}
	}

	cancel() {
		if (
			this.state.phase === "installing" ||
			this.state.phase === "verifying"
		) {
			this.job?.abort();
		}
	}

	setEnabled(enabled: boolean) {
		const { id } = this.state;
		if (!id || this.state.switching) {
			return;
		}
		const revision = this.settings.settingsScopeRevision;
		void this.run(async (signal) => {
			const current = (installation?: string) =>
				!signal.aborted &&
				installation === id &&
				this.settings.settingsScopeRevision === revision;
			if (!current((await this.store.readStatus())?.id)) {
				return;
			}
			if (enabled && this.checked !== id) {
				await this.check(id, signal);
				if (!current((await this.store.readStatus())?.id)) {
					return;
				}
			}
			await this.saveChoice(enabled ? id : null, revision);
		}, true);
	}

	remove(id: string) {
		if (this.state.id !== id) {
			return;
		}
		void this.run(async () => {
			this.publish({ phase: "removing" }, true);
			await this.store.remove(id);
			if (!this.lifetime.signal.aborted) {
				this.channel.postMessage("changed");
			}
			this.checked = this.damaged = undefined;
		});
	}

	dispose() {
		this.revision++;
		this.lifetime.abort();
		this.resetActivity();
		this.activityListeners.clear();
		this.job?.abort();
		this.listeners.clear();
		this.channel.close();
		this.store.dispose();
	}
}
