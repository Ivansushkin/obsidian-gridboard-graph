import type { VectorEntry } from "./client";
import {
	modelDatabase,
	MODEL_STORE,
	META,
	clearVectors,
	PREFIX,
} from "./store";
import { BLINK } from "./manifest";

/** Vector keys share the installation transaction so removal also covers unopened vaults. */
export class SemanticCache {
	private readonly database = modelDatabase();
	constructor(private readonly root: string) {}
	private async transact<T>(
		body: (store: IDBObjectStore, done: (result: T) => void) => void,
	) {
		const db = await this.database.open();
		return new Promise<T>((resolve, reject) => {
			const tx = db.transaction(MODEL_STORE, "readwrite");
			let result: T;
			tx.oncomplete = () => resolve(result);
			tx.onabort = () => reject(new Error("Vector cache unavailable"));
			body(tx.objectStore(MODEL_STORE), (value) => {
				result = value;
			});
		});
	}
	clear() {
		return this.transact<void>((store) => clearVectors(store, this.root));
	}
	invalidate(paths: string[]) {
		return this.transact<void>((store) => {
			for (const path of paths) {
				store.delete([PREFIX, this.root, path]);
			}
		});
	}
	/** Only the last session to claim a vault may publish vectors for it. */
	open(id: string, policy: string, owner: string) {
		const key = [PREFIX, this.root];
		// Bump the encoder version whenever tokenization or passage extraction changes.
		const version = JSON.stringify([id, BLINK.revision, 1, policy]);
		return this.transact<VectorEntry[]>((store, done) => {
			const meta = store.get(META);
			meta.onsuccess = () => {
				if ((meta.result as { id: string } | undefined)?.id !== id) {
					done([]);
					return;
				}
				const request = store.get(key);
				request.onsuccess = () => {
					if (
						(request.result as { version: string } | undefined)
							?.version !== version
					) {
						clearVectors(store, this.root);
						done([]);
					} else {
						const entries = store.getAll(
							IDBKeyRange.bound(key, [...key, []], true),
						);
						entries.onsuccess = () =>
							done(entries.result as VectorEntry[]);
					}
					store.put({ version, owner }, key);
				};
			};
		});
	}
	save(owner: string, entries: VectorEntry[]) {
		const key = [PREFIX, this.root];
		return this.transact<void>((store) => {
			const header = store.get(key);
			header.onsuccess = () => {
				if (
					(header.result as { owner: string } | undefined)?.owner ===
					owner
				) {
					for (const entry of entries) {
						store.put(entry, [...key, entry.path]);
					}
				}
			};
		});
	}
	dispose() {
		this.database.dispose();
	}
}
