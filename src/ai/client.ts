import type {
	PropertyNote,
	PropertyOptions,
	PropertySuggestion,
	TopicDraft,
} from "./property-types";
import { WorkerClient } from "../worker-client";
import type { PropertyProfile } from "./property-profiles";
import type {
	SearchDocument,
	SemanticHit,
	ExcerptSpan,
	SearchMatch,
} from "../search/types";
import { BLINK_ENCODING, type EncodingProfile } from "./manifest";
import type { AnalysisScheduler } from "./scheduler";
import type { Bundle } from "./store";
import type { SentencePack } from "./sentence-cache";

export interface VectorEntry {
	path: string;
	stamp: string;
	vector?: Float32Array;
	passages?: Int8Array;
	scales?: Float32Array;
	sentences?: SentencePack;
}

/** Blink may explicitly report no tokens. BGE always requires a usable centroid. */
export function validVector(
	entry: VectorEntry,
	{ adapter, dimensions }: Pick<EncodingProfile, "adapter" | "dimensions">,
) {
	const { vector, passages, scales } = entry;
	return (
		Object.hasOwn(entry, "vector") &&
		((adapter === "blink" && vector === undefined) ||
			(vector instanceof Float32Array &&
				vector.length === dimensions &&
				vector.every(Number.isFinite) &&
				vector.some((value) => value !== 0))) &&
		((passages === undefined && scales === undefined) ||
			(passages instanceof Int8Array &&
				scales instanceof Float32Array &&
				scales.length > 1 &&
				scales.length * dimensions === passages.length &&
				scales.every((x) => Number.isFinite(x) && x >= 0)))
	);
}
export type SemanticCommand =
	| {
			op: "propertyStart";
			options: PropertyOptions;
			profile: PropertyProfile;
	  }
	| { op: "propertyLearn"; notes: PropertyNote[] }
	| { op: "propertyPrepare" }
	| { op: "propertyRefresh"; notes: PropertyNote[] }
	| { op: "propertySuggest"; notes: PropertyNote[] }
	| { op: "topicCollect"; notes: PropertyNote[] }
	| { op: "topicDrafts" }
	| { op: "load"; bundle: Bundle; encoding: EncodingProfile; wasm?: string }
	| { op: "restore"; entries: VectorEntry[] }
	| { op: "add"; docs: { doc: SearchDocument; stamp: string }[] }
	| {
			op: "warm";
			docs: { doc: SearchDocument; stamp: string }[];
			budget: number;
	  }
	| { op: "remove"; paths: string[] }
	| { op: "search"; query: string }
	| {
			op: "searchExcerpt";
			query: string;
			doc: SearchDocument;
			anchor?: SearchMatch;
	  }
	| { op: "excerpt"; query: string; doc: SearchDocument; passage?: number };

export interface SemanticProgressEvent {
	progress: number;
	gpu: boolean;
}
export class SemanticClient extends WorkerClient<
	SemanticCommand,
	SemanticProgressEvent
> {
	onProgress?: (steps: number, gpu: boolean) => void;
	constructor(
		onFatal?: () => void,
		private readonly beginActivity?: (
			kind: "query" | "index",
		) => (() => void) | undefined,
		private readonly encoding: EncodingProfile = BLINK_ENCODING,
		private readonly scheduler?: AnalysisScheduler,
	) {
		super("__GRIDBOARD_AI_WORKER_SOURCE__", onFatal);
		this.onEvent = ({ progress, gpu }) => this.onProgress?.(progress, gpu);
	}
	private async run<T>(
		command: Exclude<SemanticCommand, { op: "restore" | "remove" }>,
	) {
		const finish =
			command.op === "search" ||
			command.op === "excerpt" ||
			command.op === "searchExcerpt"
				? this.scheduler?.foreground()
				: undefined;
		const execute = async () => {
			const end = this.beginActivity?.(
				command.op === "load" ||
					command.op === "add" ||
					command.op === "warm"
					? "index"
					: "query",
			);
			try {
				return await this.send<T>(command);
			} finally {
				end?.();
				finish?.();
			}
		};
		return !finish && this.encoding.adapter !== "blink" && this.scheduler
			? this.scheduler.modelBatch(execute)
			: execute();
	}
	load(bundle: Bundle) {
		const wasm =
			this.encoding.adapter === "bge"
				? "__GRIDBOARD_BGE_WASM__"
				: undefined;
		return this.run<void>({
			op: "load",
			bundle,
			encoding: this.encoding,
			wasm,
		});
	}
	startProperties(options: PropertyOptions, profile: PropertyProfile) {
		return this.run<void>({ op: "propertyStart", options, profile });
	}
	learn(notes: PropertyNote[]) {
		return this.run<void>({ op: "propertyLearn", notes });
	}
	prepareProperties() {
		return this.run<string[]>({ op: "propertyPrepare" });
	}
	refreshProperties(notes: PropertyNote[]) {
		return this.run<void>({ op: "propertyRefresh", notes });
	}
	suggest(notes: PropertyNote[]) {
		return this.run<PropertySuggestion[]>({ op: "propertySuggest", notes });
	}
	collectTopics(notes: PropertyNote[]) {
		return this.run<void>({ op: "topicCollect", notes });
	}
	topicDrafts() {
		return this.run<TopicDraft[]>({ op: "topicDrafts" });
	}
	restore(entries: VectorEntry[]) {
		return this.send<Pick<VectorEntry, "path" | "stamp">[]>({
			op: "restore",
			entries,
		});
	}
	add(docs: { doc: SearchDocument; stamp: string }[]) {
		return this.run<VectorEntry[]>({ op: "add", docs });
	}
	warm(docs: { doc: SearchDocument; stamp: string }[], budget: number) {
		return this.run<VectorEntry[]>({ op: "warm", docs, budget });
	}
	remove(paths: string[]) {
		return this.send<void>({ op: "remove", paths });
	}
	search(query: string) {
		return this.run<SemanticHit[]>({ op: "search", query });
	}
	searchExcerpt(query: string, doc: SearchDocument, anchor?: SearchMatch) {
		return this.run<ExcerptSpan | undefined>({
			op: "searchExcerpt",
			doc,
			query,
			anchor,
		});
	}
	excerptAnchor(query: string, doc: SearchDocument, passage?: number) {
		return this.run<SearchMatch | undefined>({
			op: "excerpt",
			query,
			doc,
			passage,
		});
	}
	async excerpt(query: string, doc: SearchDocument, passage?: number) {
		return (await this.excerptAnchor(query, doc, passage))?.text;
	}
}
