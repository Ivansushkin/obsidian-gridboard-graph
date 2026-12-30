import type {
	PropertyNote,
	PropertyOptions,
	PropertySuggestion,
} from "./property-types";
import { WorkerClient } from "../worker-client";
import type { SearchDocument, SemanticHit } from "../search/types";
import { BLINK_ENCODING, type EncodingProfile } from "./manifest";
import type { AnalysisScheduler } from "./scheduler";
import type { Bundle } from "./store";

export interface VectorEntry {
	path: string;
	stamp: string;
	vector?: Float32Array;
	passages?: Int8Array;
	scales?: Float32Array;
}
export type SemanticCommand =
	| { op: "propertyStart"; options: PropertyOptions }
	| { op: "propertyLearn"; notes: PropertyNote[] }
	| { op: "propertySuggest"; notes: PropertyNote[] }
	| { op: "load"; bundle: Bundle; encoding: EncodingProfile }
	| { op: "restore"; entries: VectorEntry[] }
	| { op: "add"; docs: { doc: SearchDocument; stamp: string }[] }
	| { op: "remove"; paths: string[] }
	| { op: "search"; query: string }
	| { op: "excerpt"; query: string; doc: SearchDocument; passage?: number };

export class SemanticClient extends WorkerClient<SemanticCommand> {
	constructor(
		onFatal?: () => void,
		private readonly beginActivity?: (
			kind: "query" | "index",
		) => (() => void) | undefined,
		private readonly encoding: EncodingProfile = BLINK_ENCODING,
		private readonly scheduler?: AnalysisScheduler,
	) {
		super("__GRIDBOARD_AI_WORKER_SOURCE__", onFatal);
	}
	private async run<T>(
		command: Exclude<SemanticCommand, { op: "restore" | "remove" }>,
	) {
		const finish =
			command.op === "search" || command.op === "excerpt"
				? this.scheduler?.foreground()
				: undefined;
		const end = this.beginActivity?.(
			command.op === "load" || command.op === "add" ? "index" : "query",
		);
		try {
			return await this.send<T>(command);
		} finally {
			end?.();
			finish?.();
		}
	}
	load(bundle: Bundle) {
		return this.run<void>({ op: "load", bundle, encoding: this.encoding });
	}
	startProperties(options: PropertyOptions) {
		return this.run<void>({ op: "propertyStart", options });
	}
	learn(notes: PropertyNote[]) {
		return this.run<void>({ op: "propertyLearn", notes });
	}
	suggest(notes: PropertyNote[]) {
		return this.run<PropertySuggestion[]>({ op: "propertySuggest", notes });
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
	excerpt(query: string, doc: SearchDocument, passage?: number) {
		return this.run<string | undefined>({
			op: "excerpt",
			query,
			doc,
			passage,
		});
	}
}
