import type {
	SearchDocument,
	SearchHit,
	SearchMatch,
	SearchReply,
	SearchRequest,
	VerifiedResult,
} from "./types";
const workerSource = "__GRIDBOARD_SEARCH_WORKER_SOURCE__";

/** Keep an index alive across requests without sharing tab or DOM state. */
export class SearchClient {
	private readonly worker: Worker;
	private readonly url: string;
	private readonly pending = new Map<
		number,
		{
			resolve: (value: SearchReply["result"]) => void;
			reject: (reason: Error) => void;
		}
	>();
	private nextId = 0;
	private closed = false;
	constructor() {
		this.url = URL.createObjectURL(
			new Blob([workerSource], { type: "text/javascript" }),
		);
		try {
			this.worker = new Worker(this.url);
		} catch (error) {
			URL.revokeObjectURL(this.url);
			throw error;
		}
		this.worker.onmessage = ({ data }: MessageEvent<SearchReply>) => {
			const request = this.pending.get(data.id);
			if (!request) {
				return;
			}
			this.pending.delete(data.id);
			if (data.failed) {
				request.reject(new Error("Search operation failed"));
			} else {
				request.resolve(data.result);
			}
		};
		this.worker.onmessageerror = this.worker.onerror = () => this.dispose();
	}
	private request<T>(command: SearchRequest): Promise<T> {
		if (this.closed) {
			return Promise.reject(new Error("Search unavailable"));
		}
		const id = ++this.nextId;
		return new Promise<T>((resolve, reject) => {
			this.pending.set(id, {
				resolve: (result) => resolve(result as T),
				reject,
			});
			try {
				this.worker.postMessage(
					{ id, command },
					command.op === "load" ? [command.bytes] : [],
				);
			} catch (error) {
				this.pending.delete(id);
				reject(
					error instanceof Error
						? error
						: new Error("Search request failed"),
				);
			}
		});
	}
	upsert(docs: SearchDocument[]) {
		return this.request<void>({ op: "add", docs });
	}
	remove(paths: string[]) {
		return this.request<void>({ op: "remove", paths });
	}
	load(bytes: ArrayBuffer) {
		return this.request<void>({ op: "load", bytes });
	}
	save() {
		return this.request<ArrayBuffer>({ op: "save" });
	}
	search(query: string) {
		return this.request<SearchHit[]>({ op: "search", query });
	}
	verify(query: string, doc: SearchDocument) {
		return this.request<VerifiedResult | undefined>({
			op: "verify",
			query,
			doc,
		});
	}
	details(query: string, doc: SearchDocument) {
		return this.request<SearchMatch[]>({ op: "details", query, doc });
	}
	dispose() {
		if (this.closed) {
			return;
		}
		this.closed = true;
		this.worker.terminate();
		URL.revokeObjectURL(this.url);
		for (const request of this.pending.values()) {
			request.reject(new Error("Search stopped"));
		}
		this.pending.clear();
	}
}
