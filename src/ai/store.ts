import { DatabaseConnection } from "../database";
import {
	MODEL_BUNDLES,
	ModelFailure,
	type ModelKey,
	type ModelFile,
	type ModelBundle,
} from "./manifest";
import { verify } from "./verify";

export const MODEL_STORE = "model";
export const META = "metadata";
/** Keep the original Blink database intact, including its installation IDs and cached vaults. */
export function modelDatabase(key: ModelKey = "blink") {
	const name = key === "blink" ? "gridboard-ai" : "gridboard-ai-" + key;
	return new DatabaseConnection(name, (db) =>
		db.createObjectStore(MODEL_STORE),
	);
}
export const PREFIX = "vectors";
export function clearVectors(store: IDBObjectStore, root?: string) {
	const keys = root ? [PREFIX, root] : [PREFIX];
	store.delete(IDBKeyRange.bound(keys, [...keys, []]));
}
type Metadata = { id: string; revision: string; sizes: number[] };
export type Bundle = Map<ModelFile["name"], Blob>;

/** Publish only whole bundles. No transaction is held across hashing or network I/O. */
export class ModelStore {
	private readonly database: DatabaseConnection;
	private readonly model: ModelBundle;
	private writing?: IDBTransaction;

	constructor(key: ModelKey = "blink") {
		this.model = MODEL_BUNDLES[key];
		this.database = modelDatabase(key);
	}

	private async read(files: boolean) {
		const db = await this.database.open();
		const store = db.transaction(MODEL_STORE).objectStore(MODEL_STORE);
		const get = <T>(key: string) =>
			new Promise<T | undefined>((resolve, reject) => {
				const request = store.get(key);
				request.onsuccess = () =>
					resolve(request.result as T | undefined);
				request.onerror = () =>
					reject(request.error ?? new ModelFailure("aiStorage"));
			});
		const [meta, ...parts] = await Promise.all([
			get<Metadata>(META),
			...(files
				? this.model.files.map((file) => get<Blob>(file.name))
				: []),
		]);
		return { meta, parts };
	}

	async readStatus() {
		const { meta } = await this.read(false);
		if (!meta) {
			return undefined;
		}
		return {
			id: meta.id,
			compatible:
				meta.revision === this.model.revision &&
				meta.sizes?.length === this.model.files.length &&
				this.model.files.every(
					(file, i) => meta.sizes?.[i] === file.size,
				),
		};
	}

	private verifying?: { id: string; result: Promise<Bundle> };
	loadVerified(id: string, signal: AbortSignal) {
		if (this.verifying?.id === id) {
			return this.verifying.result;
		}
		const result = this.verifyBundle(id, signal).finally(() => {
			if (this.verifying?.result === result) {
				this.verifying = undefined;
			}
		});
		this.verifying = { id, result };
		return result;
	}
	private async verifyBundle(id: string, signal: AbortSignal) {
		const bundle: Bundle = new Map();
		const { meta, parts } = await this.read(true);
		if (meta?.id !== id || meta.revision !== this.model.revision) {
			throw new ModelFailure("aiInvalid");
		}
		for (const [i, file] of this.model.files.entries()) {
			signal.throwIfAborted();
			const blob = parts[i];
			if (!(blob instanceof Blob) || blob.size !== file.size) {
				throw new ModelFailure("aiInvalid");
			}
			const bytes = await blob.arrayBuffer().catch(() => {
				throw new ModelFailure("aiInvalid");
			});
			await verify(file, bytes);
			bundle.set(file.name, blob);
		}
		signal.throwIfAborted();
		return bundle;
	}

	async commit(bundle: Bundle, expectedId: string | undefined) {
		const meta: Metadata = {
			id: crypto.randomUUID(),
			revision: this.model.revision,
			sizes: this.model.files.map((file) => file.size),
		};
		await this.change(expectedId, (store) => {
			for (const file of this.model.files) {
				const blob = bundle.get(file.name);
				if (blob?.size !== file.size) {
					throw new ModelFailure("aiInvalid");
				}
				store.put(blob, file.name);
			}
			store.put(meta, META);
		});
		return meta.id;
	}

	async remove(expectedId: string) {
		await this.change(expectedId, (store) => {
			for (const file of this.model.files) {
				store.delete(file.name);
			}
			store.delete(META);
		});
	}

	private async change(
		expectedId: string | undefined,
		write: (store: IDBObjectStore) => void,
	) {
		const db = await this.database.open();
		await new Promise<void>((resolve, reject) => {
			const tx = (this.writing = db.transaction(
				MODEL_STORE,
				"readwrite",
			));
			const store = tx.objectStore(MODEL_STORE);
			let failure: unknown;
			tx.oncomplete = () => resolve();
			tx.onabort = () =>
				reject(
					failure instanceof Error
						? failure
						: (tx.error ?? new ModelFailure("aiStorage")),
				);
			const request = store.get(META);
			request.onsuccess = () => {
				try {
					if (
						(request.result as Metadata | undefined)?.id !==
						expectedId
					) {
						throw new ModelFailure("aiStorage");
					}
					clearVectors(store);
					write(store);
				} catch (error) {
					failure = error;
					tx.abort();
				}
			};
		}).finally(() => {
			this.writing = undefined;
		});
	}

	dispose() {
		try {
			this.writing?.abort();
		} catch {
			/* Already committed. */
		}
		this.database.dispose();
	}
}
