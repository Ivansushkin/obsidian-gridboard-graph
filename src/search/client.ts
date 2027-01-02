import { WorkerClient } from "../worker-client";
import type {
	SearchDocument,
	SearchHit,
	SearchMatch,
	SearchRequest,
	VerifiedResult,
} from "./types";
const workerSource = "__GRIDBOARD_SEARCH_WORKER_SOURCE__";

export class SearchClient extends WorkerClient<SearchRequest> {
	constructor() {
		super(workerSource);
	}
	upsert(docs: SearchDocument[]) {
		return this.send<void>({ op: "add", docs });
	}
	remove(paths: string[]) {
		return this.send<void>({ op: "remove", paths });
	}
	load(bytes: ArrayBuffer) {
		return this.send<void>({ op: "load", bytes }, [bytes]);
	}
	save() {
		return this.send<ArrayBuffer>({ op: "save" });
	}
	search(query: string) {
		return this.send<SearchHit[]>({ op: "search", query });
	}
	numberedPaths(tokens: string[]) {
		return this.send<string[]>({ op: "numberedPaths", tokens });
	}
	verify(query: string, doc: SearchDocument) {
		return this.send<VerifiedResult | undefined>({
			op: "verify",
			query,
			doc,
		});
	}
	details(query: string, doc: SearchDocument) {
		return this.send<SearchMatch[]>({ op: "details", query, doc });
	}
}
