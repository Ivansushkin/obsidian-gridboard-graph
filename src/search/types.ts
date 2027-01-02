import type { ModelKey } from "../ai/manifest";
export interface SearchTarget {
	kind: "file" | "folder";
	path: string;
	label?: string;
}

export type SearchFieldKind =
	| "name"
	| "path"
	| "heading"
	| "text"
	| "property"
	| "alias"
	| "tag"
	| "link"
	| "canvas";

export interface SearchField {
	kind: SearchFieldKind;
	text: string;
	label?: string;
	/** Original YAML key, including for fields ranked as tags or aliases. */
	propertyKey?: string;
	/** Individual YAML tags or aliases. The displayed text may contain commas. */
	values?: readonly string[];
	/** Stable Canvas address, kept out of the searchable text. */
	canvas?: { kind: "text" | "group" | "edge"; id: string };
	/** UTF-16 offset of text in the source file, if known. */
	offset?: number;
}

export interface SearchDocument extends SearchTarget {
	fields: SearchField[];
}

export interface SearchHit extends SearchTarget {
	score: number;
	partial: boolean;
	/** Indexed tokens need a literal check against the original document. */
	needsVerification?: boolean;
	/** A complete explicit tag or a unique navigational alias in this text index. */
	exactField?: "tag" | "alias";
}

export interface VerifiedResult {
	hit: SearchHit;
	matches: SearchMatch[];
}

/** Absolute UTF-16 offsets; focus skips an optional preceding sentence. */
export interface ExcerptSpan {
	from: number;
	focus: number;
	to: number;
}
export interface SearchMatch extends SearchField {
	focusOffset?: number;
	/** The source continues mid-sentence. Keep the display ellipsis out of text and ranges. */
	truncated?: boolean;
	/** Translate Blink's built-in reason when rendering, including cached excerpts. */
	semantic?: boolean;
	/** An additional provider may supply its own localized reason without literal ranges. */
	reason?: string;
	/** Pairs of UTF-16 offsets in text, end exclusive. */
	ranges: [number, number][];
}

/** Match ranges are relative to the excerpt, explicit focus is absolute. */
export function matchFocus(match: SearchMatch, offset: number) {
	return match.focusOffset ?? offset + (match.ranges[0]?.[0] ?? 0);
}

export interface SemanticProgress {
	done: number;
	total: number;
}

export interface IndexCoverage extends SemanticProgress {
	missing: number;
}

export interface SearchResults {
	issue?: { model: ModelKey; coverage?: IndexCoverage };
	detailError?: boolean;
	refreshing?: boolean;
	/** Recheck the text revision and any contributing model before using an excerpt. */
	current?(hit: SearchHit): boolean;
	query: string;
	hits: readonly SearchHit[];
	pending: boolean;
	semanticProgress?: "waiting" | SemanticProgress;
	retry?(): void;
	error?: boolean;
	storageError?: boolean;
	details(hit: SearchHit): Promise<SearchMatch[]>;
	/** End the open list's shared text reads across provisional and final results. */
	clearDetails?(): void;
}

/** Enforce the same subtree boundary in the index and the immediate path search. */
export function isSearchExcluded(
	path: string,
	excluded: readonly string[],
): boolean {
	return excluded.some(
		(folder) => path === folder || path.startsWith(folder + "/"),
	);
}

export interface SemanticHit {
	passage?: number;
	path: string;
	stamp: string;
	similarity: number;
}
export type ModelState = "off" | "preparing" | "ready" | "partial" | "failed";
export type SearchUpdate =
	| {
			kind: "invalidate";
			removed: ReadonlySet<string>;
			affected?: ReadonlySet<string>;
	  }
	| {
			kind:
				| "semantic"
				| "storage"
				| "reset"
				| "deep"
				| "deepReady"
				| "deepIncomplete"
				| "deepProgress";
	  };

export type ReadStatus = (path: string, failed: boolean) => void;
export interface SearchSource {
	/** Status belongs to the current text version and installation, independently of excerpt errors. */
	modelState?(key: ModelKey): ModelState;
	modelCoverage?(key: ModelKey): IndexCoverage | undefined;
	retryModel?(key: ModelKey): void;
	deepProgress?(): number | undefined;
	/** Share preparation across boards even while their search fields are empty. */
	attachBoard?(signal: AbortSignal): void;
	/** One hit per file, highest similarity first. Text candidates only prioritize indexing. */
	deep?(
		query: string,
		signal: AbortSignal,
		candidates: readonly SearchHit[],
	): Promise<SemanticHit[]>;
	deepDetails?(
		query: string,
		hit: SearchHit,
		item: SemanticHit,
		hasTextHit: boolean,
		signal: AbortSignal,
		status?: ReadStatus,
	): Promise<SearchMatch[] | undefined>;
	/** Recheck freshness before merging results from independent workers. */
	isCurrent?(item: SearchHit | SemanticHit): boolean;
	isNameCurrent?(item: SearchHit): boolean;
	semanticProgress?(): SemanticProgress | undefined;
	semantic?(query: string, signal: AbortSignal): Promise<SemanticHit[]>;
	hybridDetails?(
		query: string,
		hit: SearchHit,
		item: SemanticHit | undefined,
		hasTextHit: boolean,
		signal: AbortSignal,
		status?: ReadStatus,
	): Promise<SearchMatch[] | undefined>;
	semanticDetails?(
		query: string,
		item: SemanticHit,
		signal: AbortSignal,
		status?: ReadStatus,
	): Promise<SearchMatch | undefined>;
	readonly pending: boolean;
	readonly error: boolean;
	readonly storageError?: boolean;
	subscribe(listener: (update?: SearchUpdate) => void): () => void;
	search(query: string): Promise<SearchHit[]>;
	numberedPaths?(tokens: string[], signal: AbortSignal): Promise<string[]>;
	verify?(
		query: string,
		hit: SearchHit,
		status?: ReadStatus,
	): Promise<VerifiedResult | undefined>;
	details(
		query: string,
		hit: SearchHit,
		status?: ReadStatus,
	): Promise<SearchMatch[]>;
}

export type SearchRequest =
	| { op: "add"; docs: SearchDocument[] }
	| { op: "remove"; paths: string[] }
	| { op: "load"; bytes: ArrayBuffer }
	| { op: "save" }
	| { op: "search"; query: string }
	| { op: "numberedPaths"; tokens: string[] }
	| { op: "details" | "verify"; query: string; doc: SearchDocument };

export interface SearchReply {
	id: number;
	failed?: boolean;
	result?:
		ArrayBuffer | string[] | SearchHit[] | SearchMatch[] | VerifiedResult;
}
