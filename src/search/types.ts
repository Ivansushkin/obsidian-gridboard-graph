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
}

export interface VerifiedResult {
	hit: SearchHit;
	matches: SearchMatch[];
}

export interface SearchMatch extends SearchField {
	/** Translate Blink's built-in reason when rendering, including cached excerpts. */
	semantic?: boolean;
	/** An additional provider may supply its own localized reason without literal ranges. */
	reason?: string;
	/** Pairs of UTF-16 offsets in text, end exclusive. */
	ranges: [number, number][];
}

export interface SearchResults {
	query: string;
	hits: readonly SearchHit[];
	pending: boolean;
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
export type SearchUpdate =
	| { kind: "invalidate"; removed: ReadonlySet<string> }
	| { kind: "semantic" | "reset" };

export interface SearchSource {
	/** Recheck freshness before merging results from independent workers. */
	isCurrent?(item: SearchHit | SemanticHit): boolean;
	isNameCurrent?(item: SearchHit): boolean;
	semanticPending?(): boolean;
	semanticAvailable?(): boolean;
	semanticFailure?(): boolean;
	semanticReady?(): boolean;
	semantic?(
		query: string,
		signal: AbortSignal,
		refresh?: boolean,
	): Promise<SemanticHit[]>;
	semanticDetails?(
		query: string,
		item: SemanticHit,
		signal: AbortSignal,
	): Promise<SearchMatch | undefined>;
	readonly pending: boolean;
	readonly error: boolean;
	readonly storageError?: boolean;
	subscribe(listener: (update?: SearchUpdate) => void): () => void;
	search(query: string): Promise<SearchHit[]>;
	verify?(query: string, hit: SearchHit): Promise<VerifiedResult | undefined>;
	details(query: string, hit: SearchHit): Promise<SearchMatch[]>;
}

export type SearchRequest =
	| { op: "add"; docs: SearchDocument[] }
	| { op: "remove"; paths: string[] }
	| { op: "load"; bytes: ArrayBuffer }
	| { op: "save" }
	| { op: "search"; query: string }
	| { op: "details" | "verify"; query: string; doc: SearchDocument };

export interface SearchReply {
	id: number;
	failed?: boolean;
	result?: ArrayBuffer | SearchHit[] | SearchMatch[] | VerifiedResult;
}
