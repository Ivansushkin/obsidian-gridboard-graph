import { SearchClient } from "./client";
import type { SearchDocument, SearchHit, SearchSource } from "./types";

/** Run the bundled worker against synthetic fixtures, without vault access or storage. */
export class PreviewSearchSource implements SearchSource {
	readonly pending = false;
	readonly error = false;
	private readonly documents: Map<string, SearchDocument>;
	private client?: SearchClient;
	constructor(docs: SearchDocument[]) {
		this.documents = new Map(docs.map((doc) => [doc.path, doc]));
	}
	subscribe() {
		return () => {};
	}
	async search(query: string) {
		if (!this.client) {
			this.client = new SearchClient();
			await this.client.upsert([...this.documents.values()]);
		}
		return this.client.search(query);
	}
	async numberedPaths(tokens: string[], signal: AbortSignal) {
		signal.throwIfAborted();
		if (!this.client) {
			throw new Error("Index not ready");
		}
		return this.client.numberedPaths(tokens);
	}
	async verify(query: string, hit: SearchHit) {
		const doc = this.documents.get(hit.path);
		return doc && this.client?.verify(query, doc);
	}
	async details(query: string, hit: SearchHit) {
		const doc = this.documents.get(hit.path);
		return doc && this.client ? this.client.details(query, doc) : [];
	}
	dispose() {
		this.client?.dispose();
		this.client = undefined;
	}
}
