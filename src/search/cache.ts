import { DatabaseConnection } from "../database";

/** Compress serialized MiniSearch data without retaining another copy in the UI thread. */
export function compressIndex(json: string): Promise<ArrayBuffer> {
	return new Response(
		new Blob([json]).stream().pipeThrough(new CompressionStream("gzip")),
	).arrayBuffer();
}

/** Invalid gzip data rejects and lets the caller rebuild from the vault. */
export function decompressIndex(bytes: ArrayBuffer): Promise<string> {
	return new Response(
		new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")),
	).text();
}

const STATE = "state";
const CHANGES = "changes";
const VECTOR_EPOCH = "vectorEpoch";

interface Checkpoint {
	index: ArrayBuffer;
	stamps: Map<string, string>;
}

/** One vault owns the compressed snapshot and its path-only invalidation journal. */
export class SearchCache {
	private readonly database: DatabaseConnection;

	constructor(vaultPath: string) {
		this.database = new DatabaseConnection(
			`gridboard-search:${vaultPath}`,
			(db) => {
				db.createObjectStore(STATE);
				db.createObjectStore(CHANGES);
			},
		);
	}

	/** Resolve only once both stores have committed, including journal truncation. */
	private async transact<T>(
		mode: IDBTransactionMode,
		begin: (state: IDBObjectStore, changes: IDBObjectStore) => () => T,
	): Promise<T> {
		const db = await this.database.open();
		return new Promise<T>((resolve, reject) => {
			const tx = db.transaction([STATE, CHANGES], mode);
			tx.onabort = () =>
				reject(new Error("Search storage transaction aborted"));
			try {
				const read = begin(
					tx.objectStore(STATE),
					tx.objectStore(CHANGES),
				);
				tx.oncomplete = () => resolve(read());
			} catch (error) {
				tx.abort();
				reject(
					error instanceof Error
						? error
						: new Error("Search storage unavailable"),
				);
			}
		});
	}

	/** Changing exclusions or the index format removes all previously saved terms. */
	configure(policy: string, reset: boolean): Promise<string> {
		return this.transact("readwrite", (state, changes) => {
			const previous = state.get("policy");
			let epoch: unknown;
			previous.onsuccess = () => {
				if (reset || previous.result !== policy) {
					state.clear();
					changes.clear();
					state.put(policy, "policy");
					// Persist the rebuild boundary even if the separate vector database cannot be cleared.
					epoch = crypto.randomUUID();
					state.put(epoch, VECTOR_EPOCH);
				} else {
					const saved = state.get(VECTOR_EPOCH);
					saved.onsuccess = () => {
						epoch = saved.result;
					};
				}
			};
			return () => {
				// Existing installations used the unmodified policy before their first reset.
				return typeof epoch === "string"
					? JSON.stringify([policy, epoch])
					: policy;
			};
		});
	}

	load(
		policy: string,
	): Promise<(Checkpoint & { dirty: string[] }) | undefined> {
		return this.transact("readonly", (state, changes) => {
			const current = state.get("policy");
			const snapshot = state.get("checkpoint");
			const paths = changes.getAllKeys();
			return () => {
				const data = snapshot.result as Checkpoint | undefined;
				if (
					current.result !== policy ||
					!(data?.index instanceof ArrayBuffer) ||
					!(data.stamps instanceof Map) ||
					!paths.result.every(
						(key): key is string => typeof key === "string",
					)
				) {
					return undefined;
				}
				return {
					index: data.index,
					stamps: data.stamps,
					dirty: paths.result,
				};
			};
		});
	}

	/** Guard late worker saves with the active policy in the same transaction. */
	private write(
		policy: string,
		update: (state: IDBObjectStore, changes: IDBObjectStore) => void,
	): Promise<void> {
		return this.transact("readwrite", (state, changes) => {
			const current = state.get("policy");
			current.onsuccess = () => {
				if (current.result === policy) {
					update(state, changes);
				}
			};
			return () => undefined;
		});
	}

	expireVectors(policy: string): Promise<void> {
		return this.write(policy, (state) =>
			state.put(crypto.randomUUID(), VECTOR_EPOCH),
		);
	}

	mark(policy: string, paths: readonly string[]): Promise<void> {
		return this.write(policy, (_state, changes) => {
			for (const path of paths) {
				changes.put(true, path);
			}
		});
	}

	save(policy: string, snapshot: Checkpoint): Promise<void> {
		return this.write(policy, (state, changes) => {
			state.put(snapshot, "checkpoint");
			changes.clear();
		});
	}

	dispose(): void {
		this.database.dispose();
	}
}
