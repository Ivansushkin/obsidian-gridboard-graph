import MiniSearch, {
	type AsPlainObject,
	type Options,
	type SearchResult,
} from "minisearch";
import type {
	SearchDocument,
	SearchFieldKind,
	SearchHit,
	SearchTarget,
} from "./types";
import { rankTargets } from "./engine-names";
import {
	EXACT,
	fieldWeight,
	inflectionKey,
	quality,
	tokenize,
	type SearchTerm,
} from "./engine-query";

type Indexed = { path: string } & Partial<Record<SearchFieldKind, string>>;
const options: Options<Indexed> = {
	idField: "path",
	fields: Object.keys(fieldWeight).filter(
		(field) => field !== "name" && field !== "path",
	),
	tokenize,
	processTerm(term) {
		const stem = inflectionKey(term);
		return stem !== term ? [term, "~" + stem] : term;
	},
	searchOptions: {
		boost: fieldWeight,
		processTerm: (term) => term,
		tokenize: (term) => [term],
	},
};

interface Snapshot {
	targets: SearchTarget[];
	index: AsPlainObject;
}

/** MiniSearch discards lazily. Do not retain terms from discarded files on disk. */
function compact(index: AsPlainObject): void {
	if (!index.dirtCount) {
		return;
	}
	index.index = index.index.filter(([, fields]) => {
		let present = false;
		for (const frequencies of Object.values(fields)) {
			for (const id of Object.keys(frequencies)) {
				if (Object.hasOwn(index.documentIds, id)) {
					present = true;
				} else {
					delete frequencies[id];
				}
			}
		}
		return present;
	});
	index.dirtCount = 0;
}

/** Use the same token precision in the filename scan, the index and snippets. */
function bestFieldScore(term: SearchTerm, hit: SearchResult): number {
	let best = 0;
	for (const value of hit.terms) {
		const precision = term.literal
			? EXACT
			: value.startsWith("~")
				? Number(value === "~" + term.stem) * 2
				: quality(term, value);
		if (precision) {
			for (const kind of hit.match[value] ?? []) {
				best = Math.max(
					best,
					precision * 100 + fieldWeight[kind as SearchFieldKind],
				);
			}
		}
	}
	return best;
}

/** Inverted content index with a separate direct lookup for filename substrings. */
export class SearchEngine {
	private readonly targets = new Map<string, SearchTarget>();
	private index = new MiniSearch<Indexed>(options);

	upsert({ path, kind, label, fields }: SearchDocument): void {
		const doc: Indexed = { path };
		for (const field of fields) {
			if (field.kind === "path" || field.kind === "name") {
				continue;
			}
			doc[field.kind] = doc[field.kind]
				? doc[field.kind] + "\n" + field.text
				: field.text;
		}
		if (this.index.has(path)) {
			this.index.replace(doc);
		} else {
			this.index.add(doc);
		}
		this.targets.set(path, { kind, path, label });
	}

	remove(path: string): void {
		if (this.targets.delete(path)) {
			this.index.discard(path);
		}
	}

	search(terms: readonly SearchTerm[]): SearchHit[] {
		const content = new Map<string, number[]>();
		for (const [i, term] of terms.entries()) {
			for (const hits of this.lookups(term)) {
				for (const hit of hits) {
					if (typeof hit.id !== "string") {
						continue;
					}
					const best = bestFieldScore(term, hit);
					if (!best) {
						continue;
					}
					const scores = content.get(hit.id) ?? [];
					// Limit the tie-break to keep repeated text below exact names.
					scores[i] = Math.max(
						scores[i] ?? 0,
						best + hit.score / (1 + hit.score),
					);
					content.set(hit.id, scores);
				}
			}
		}
		return rankTargets(terms, this.targets.values(), content);
	}

	/** Literal terms are verified by the caller against fresh source snippets. */
	private *lookups(term: SearchTerm): Generator<SearchResult[]> {
		if (term.literal) {
			const tokens = tokenize(term.text);
			if (tokens.length) {
				yield this.index.search(term.text, {
					tokenize: () => tokens,
					combineWith: "AND",
					prefix: !term.quoted,
				});
			}
			return;
		}
		yield this.index.search(term.text, {
			prefix: true,
			fuzzy: term.fuzzy ? 1 : false,
		});
		if (term.stem !== term.text) {
			yield this.index.search(term.stem);
		}
		yield this.index.search("~" + term.stem);
		if (term.layout) {
			yield this.index.search(term.layout, { prefix: true });
		}
	}

	serialize(): string {
		const index = this.index.toJSON();
		compact(index);
		return JSON.stringify({ targets: [...this.targets.values()], index });
	}

	static load(json: string): SearchEngine {
		const { targets, index } = JSON.parse(json) as Snapshot;
		const engine = new SearchEngine();
		engine.index = MiniSearch.loadJS(index, options);
		for (const target of targets) {
			if (!engine.index.has(target.path)) {
				throw new Error("Missing indexed target");
			}
			engine.targets.set(target.path, target);
		}
		if (engine.targets.size !== engine.index.documentCount) {
			throw new Error("Inconsistent search index");
		}
		return engine;
	}
}
