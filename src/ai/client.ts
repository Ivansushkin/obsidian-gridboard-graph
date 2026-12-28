import { WorkerClient } from "../worker-client";
import type { SearchDocument, SemanticHit } from "../search/types";
import type { Bundle } from "./store";

export interface VectorEntry {
	path: string;
	stamp: string;
	vector?: Float32Array;
}
export type SemanticCommand =
	| { op: "load"; bundle: Bundle }
	| { op: "restore"; entries: VectorEntry[] }
	| { op: "add"; docs: { doc: SearchDocument; stamp: string }[] }
	| { op: "remove"; paths: string[] }
	| { op: "search"; query: string }
	| { op: "excerpt"; query: string; doc: SearchDocument };

export class SemanticClient extends WorkerClient<SemanticCommand> {
	constructor(
		onFatal?: () => void,
		private readonly beginActivity?: (
			kind: "query" | "index",
		) => (() => void) | undefined,
	) {
		super("__GRIDBOARD_AI_WORKER_SOURCE__", onFatal);
	}
	private async run<T>(
		command: Exclude<SemanticCommand, { op: "restore" | "remove" }>,
	) {
		const end = this.beginActivity?.(
			command.op === "load" || command.op === "add" ? "index" : "query",
		);
		try {
			return await this.send<T>(command);
		} finally {
			end?.();
		}
	}
	load(bundle: Bundle) {
		return this.run<void>({ op: "load", bundle });
	}
	restore(entries: VectorEntry[]) {
		return this.send<void>({ op: "restore", entries });
	}
	add(docs: { doc: SearchDocument; stamp: string }[]) {
		return this.run<VectorEntry[]>({ op: "add", docs });
	}
	remove(paths: string[]) {
		return this.send<void>({ op: "remove", paths });
	}
	search(query: string) {
		return this.run<SemanticHit[]>({ op: "search", query });
	}
	excerpt(query: string, doc: SearchDocument) {
		return this.run<string | undefined>({ op: "excerpt", query, doc });
	}
}
