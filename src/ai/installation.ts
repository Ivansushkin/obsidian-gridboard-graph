import type { SettingsController } from "../settings/controller";
import {
	MODEL_BUNDLES,
	installFields,
	ModelFailure,
	type ModelKey,
	type ModelError,
	type ModelFile,
} from "./manifest";
import { ModelStore, type Bundle } from "./store";
import { verify } from "./verify";
import type { AiState } from "./manager";

type Settings = Pick<
	SettingsController,
	| "aiEnabledInstallId"
	| "aiBgeInstallId"
	| "settingsScopeRevision"
	| "setAiEnabledInstallId"
>;
export type Download = (
	file: ModelFile,
	signal: AbortSignal,
	onBytes: (received: number) => void,
) => Promise<ArrayBuffer>;

/** Only the owning window can cancel an installation before saving starts. */
export function canCancelInstallation({ phase, remote }: AiState) {
	return !remote && (phase === "installing" || phase === "verifying");
}

/** One profile-wide bundle and lock. Blink keeps its original database and channel. */
export class ModelInstallation {
	private readonly store: ModelStore;
	private readonly channel: BroadcastChannel;
	private readonly lock: string;
	private get enabledId() {
		return this.settings[installFields[this.key]];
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
	private readonly lifetime = new AbortController();
	private job?: AbortController;
	state: AiState = { phase: "reading" };
	private waiting = false;
	private checked?: string;
	private damaged?: string;
	private revision = 0;
	private inspections = 0;

	constructor(
		readonly key: ModelKey,
		private readonly settings: Settings,
		private readonly download: Download,
		private readonly notify: () => void,
		private readonly alternate: () => ModelInstallation,
	) {
		this.store = new ModelStore(key);
		this.lock = key === "blink" ? "gridboard:ai" : "gridboard:ai:" + key;
		this.channel = new BroadcastChannel(this.lock);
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
				void this.sync();
			},
			{ signal: this.lifetime.signal },
		);
	}

	private publish(state: AiState, share = false) {
		this.state = state;
		this.notify();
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
				this.lock,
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
			const next = this.enabledId === id ? "enabled" : "disabled";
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
	async sync(operation?: { error?: ModelError }) {
		if (this.job || this.waiting || this.lifetime.signal.aborted) {
			return;
		}
		const revision = ++this.revision;
		// Closing the panel releases future inspections, not this pending one.
		const inspect = this.inspections > 0;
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
				inspect &&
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
				phase: this.enabledId === id ? "enabled" : "disabled",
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
				this.lock,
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

	/** A saved ID may point to a damaged or replaced bundle, even before notifications arrive. */
	async available(id: string) {
		const current = async () => {
			const meta = await this.store.readStatus();
			return meta?.id === id && meta.compatible && this.damaged !== id;
		};
		if (!(await current())) {
			return false;
		}
		if (this.checked === id) {
			return true;
		}
		try {
			await this.check(id, this.lifetime.signal);
			return await current();
		} catch (error) {
			if (!(error instanceof ModelFailure)) {
				throw error;
			}
			if (
				this.state.id === id &&
				!this.job &&
				!this.lifetime.signal.aborted
			) {
				this.publish({ id, phase: "damaged" });
			}
			return false;
		}
	}

	private async saveChoice(
		id: string | null,
		expected: string | null,
		revision: number,
	) {
		const other = this.alternate();
		if (
			!(await this.settings.setAiEnabledInstallId(
				{
					key: this.key,
					id,
					expected,
					alternate: other.enabledId,
					verifyAlternate: (candidate) => other.available(candidate),
				},
				revision,
			))
		) {
			throw new ModelFailure("aiPreference");
		}
	}

	async install() {
		const { phase, id } = this.state;
		if (phase !== "initial" && phase !== "damaged") {
			return;
		}
		const revision = this.settings.settingsScopeRevision;
		const expected = this.enabledId;
		await this.run(async (signal) => {
			const current = await this.store.readStatus();
			signal.throwIfAborted();
			if (current?.id !== id) {
				return;
			}
			const bundle: Bundle = new Map();
			let received = 0;
			for (const file of MODEL_BUNDLES[this.key].files) {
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
				if (received + file.size === MODEL_BUNDLES[this.key].size) {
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
			await this.saveChoice(installed, expected, revision);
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
		if (canCancelInstallation(this.state)) {
			this.job?.abort();
		}
	}

	setEnabled(enabled: boolean) {
		const { id } = this.state;
		if (
			!id ||
			this.state.switching ||
			this.state.phase !== (enabled ? "disabled" : "enabled")
		) {
			return;
		}
		const revision = this.settings.settingsScopeRevision;
		const expected = this.enabledId;
		void this.run(async (signal) => {
			const valid = enabled
				? await this.available(id)
				: (await this.store.readStatus())?.id === id;
			if (
				!valid ||
				signal.aborted ||
				this.settings.settingsScopeRevision !== revision
			) {
				return;
			}
			await this.saveChoice(enabled ? id : null, expected, revision);
		}, true);
	}

	remove(id: string) {
		if (this.state.id !== id || this.state.switching) {
			return;
		}
		const revision = this.settings.settingsScopeRevision;
		const expected = this.enabledId;
		void this.run(async (signal) => {
			this.publish({ phase: "removing" }, true);
			await this.store.remove(id);
			if (!this.lifetime.signal.aborted) {
				this.channel.postMessage("changed");
			}
			this.checked = this.damaged = undefined;
			if (!signal.aborted && expected === id) {
				await this.saveChoice(null, expected, revision);
			}
		});
	}

	dispose() {
		this.revision++;
		this.lifetime.abort();
		this.job?.abort();
		this.channel.close();
		this.store.dispose();
	}
}
