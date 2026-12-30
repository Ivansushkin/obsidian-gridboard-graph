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
	literalTokens,
	quality,
	tokenize,
	type SearchTerm,
} from "./engine-query";

type Indexed = { path: string } & Partial<Record<SearchFieldKind, string>>;

// Numbered series (task-123, report42) can fan out into thousands of
// postings for one prefix. Keep one shared prefix and address each ID separately.
const series = /^[\p{L}\p{M}_-]+(?=\d)/u;
function lookupKey(token: string) {
	return series.test(token) ? "=" + token : token;
}

const options: Options<Indexed> = {
	idField: "path",
	fields: Object.keys(fieldWeight).filter(
		(field) => field !== "name" && field !== "path",
	),
	// Upsert has already folded and tokenized each individual source field.
	tokenize: (text) => text.split(" "),
	processTerm(term) {
		const prefix = series.exec(term)?.[0];
		if (prefix) {
			return ["=" + term, prefix + "="];
		}
		const stem = inflectionKey(term);
		return stem !== term ? [term, "~" + stem] : term;
	},
	searchOptions: {
		boost: fieldWeight,
		processTerm: (term) => term,
		tokenize: (term) => [term],
	},
};

interface IndexedTarget extends SearchTarget {
	order: string;
}

interface Snapshot {
	targets: IndexedTarget[];
	index: AsPlainObject;
}

/**
 * Pack a stem fingerprint into two UTF-16 units. Zero separates source fields.
 * This only breaks ties between matches already found by the inverted index.
 * Never use a fingerprint to accept a candidate or verify a literal.
 */
function fingerprint(stem: string): number {
	let code = 2166136261;
	for (let i = 0; i < stem.length; i++) {
		code = Math.imul(code ^ stem.charCodeAt(i), 16777619);
	}
	return code & 0x3fffffff;
}

function packToken(token: string): string {
	const code = fingerprint(inflectionKey(token));
	return String.fromCharCode(32 + (code >>> 15), 32 + (code & 32767));
}

/** Reward nearby query pairs once, without accumulating points for repeated lines. */
function proximity(order: string, wanted: Map<number, number>): number {
	let last = -1;
	let at = 0;
	let best = 0;
	for (let i = 0; i < order.length; i += 2) {
		const head = order.charCodeAt(i);
		if (!head) {
			last = -1;
			continue;
		}
		const code = ((head - 32) << 15) | (order.charCodeAt(i + 1) - 32);
		const current = wanted.get(code);
		if (current === undefined) {
			continue;
		}
		if (last >= 0 && last !== current) {
			const distance = (i - at) / 2;
			const bonus = current === last + 1 ? 8 : 4;
			if (distance <= 6) {
				best = Math.max(best, bonus / distance);
				if (best === 8) {
					break;
				}
			}
		}
		last = current;
		at = i;
	}
	return best;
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
				? value === "~" + term.stem
					? 2
					: Number(term.swaps?.has(value.slice(1)) ?? false)
				: quality(term, value.startsWith("=") ? value.slice(1) : value);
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
	private readonly targets = new Map<string, IndexedTarget>();
	private index = new MiniSearch<Indexed>(options);

	upsert({ path, kind, label, fields }: SearchDocument): void {
		const doc: Indexed = { path };
		const positions: string[] = [];
		for (const field of fields) {
			if (field.kind === "path" || field.kind === "name") {
				continue;
			}
			const tokens = tokenize(field.text);
			if (!tokens.length) {
				continue;
			}
			if (tokens.length > 1) {
				positions.push(tokens.map(packToken).join(""));
			}
			for (const symbol of field.text.matchAll(/[a-z](?:\+\+|#)/gi)) {
				tokens.push("!" + symbol[0].toLowerCase());
			}
			const text = tokens.join(" ");
			doc[field.kind] = doc[field.kind]
				? doc[field.kind] + " " + text
				: text;
		}
		if (this.index.has(path)) {
			this.index.replace(doc);
		} else {
			this.index.add(doc);
		}
		this.targets.set(path, {
			kind,
			path,
			label,
			order: positions.join("\0\0"),
		});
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
		const wanted = new Map<number, number>();
		if (terms.length > 1 && !terms.some((t) => t.literal)) {
			for (const [i, term] of terms.entries()) {
				wanted.set(fingerprint(term.stem), i);
			}
		}
		return rankTargets(
			terms,
			this.targets.values(),
			content,
			wanted.size > 1
				? (path) => proximity(this.targets.get(path)!.order, wanted)
				: undefined,
		);
	}

	/** Literal terms are verified by the caller against fresh source snippets. */
	private *lookups(term: SearchTerm): Generator<SearchResult[]> {
		if (term.literal) {
			const tokens = literalTokens(term.text).map(lookupKey);
			if (tokens.length) {
				yield this.index.search(term.text, {
					tokenize: () => tokens,
					combineWith: "AND",
					prefix: !term.quoted,
				});
			}
			return;
		}
		yield this.index.search(lookupKey(term.text), {
			prefix: true,
			fuzzy: term.fuzzy ? 1 : false,
		});
		for (const swapped of term.swaps ?? []) {
			yield this.index.search(swapped);
			yield this.index.search("~" + swapped);
		}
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
			if (
				!engine.index.has(target.path) ||
				typeof target.order !== "string" ||
				target.order.length % 2
			) {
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
