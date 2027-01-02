import { fold, inflectionKey } from "../search/engine-query";
import { documentVector } from "./documents";
import { similarity, type TextEncoderModel } from "./encoder";
import { bodyId, Buckets, TemplateBlocks } from "./property-examples";
import { alignedText, propertyDocument } from "./property-language";
import { validTag, type PropertyNote, type TopicDraft } from "./property-types";

const MAX_DOCUMENT_TERMS = 96;
const MAX_EXACT_DOCUMENTS = 128;
const MAX_TERM_HITS = 8;

interface Term {
	key: string;
	count: number;
	hits: Entry[];
}
interface Entry {
	path: string;
	vector: Float32Array;
	terms: Map<Term, { offset: number; name: string }>;
}
interface Group {
	items: Entry[];
	score: number;
	names: { term: Term; score: number }[];
}

/** One explicit discovery run. Compare only unlabelled bodies. Filenames,
 * suggested tags and group choices never enter the model. */
export class TopicFinder {
	private templates = new TemplateBlocks();
	private seen = new Set<string>();
	private docs: Entry[] = [];
	private terms = new Map<string, Term>();
	private groups?: Group[];
	constructor(private encoder: TextEncoderModel) {}
	observe(note: PropertyNote) {
		// Tagged notes also contribute to the vault's header and footer counts.
		const doc = propertyDocument(note);
		this.templates.observe(doc, bodyId(doc));
	}
	/** Resolve a candidate without recording its identity during asynchronous encoding. */
	candidate(note: PropertyNote) {
		if (note.tags.length) {
			return;
		}
		const raw = propertyDocument(note);
		const original = bodyId(raw);
		if (this.seen.has(original)) {
			return;
		}
		const doc = this.templates.clean(raw);
		const id = doc === raw ? original : bodyId(doc);
		if (!doc.sections || this.seen.has(id)) {
			return;
		}
		const body = doc.fields.map((f) => f.text).join("\n");
		const vector =
			body.length <= (this.encoder.maxPassageChars ?? 512)
				? this.encoder.encode(body, "document")
				: documentVector(this.encoder, { ...doc, label: "" });
		return { original, id, doc, vector };
	}
	add(note: PropertyNote) {
		const input = this.candidate(note);
		if (!input) {
			return;
		}
		const { original, id, doc, vector } = input;
		this.seen.add(original);
		this.seen.add(id);
		if (!vector) {
			return;
		}
		const entry: Entry = { path: doc.path, vector, terms: new Map() };
		this.groups = undefined;
		this.docs.push(entry);
		// Cap the per-document vocabulary and the inverted lists separately.
		for (const f of doc.fields) {
			if (f.offset === undefined) {
				continue;
			}
			let previous:
				| { text: string; stem: string; index: number; end: number }
				| undefined;
			const line = alignedText(f.original);
			for (const m of line.matchAll(/[\p{L}\p{M}]+/gu)) {
				const text = m[0].normalize("NFC");
				const stem = inflectionKey(fold(text));
				if (stem.length < 3 || stem.length > 48) {
					previous = undefined;
					continue;
				}
				if (
					previous &&
					/^\s+$/u.test(f.original.slice(previous.end, m.index))
				) {
					this.record(
						entry,
						previous.stem + " " + stem,
						previous.text + "-" + text,
						f.offset + previous.index,
					);
				}
				if (entry.terms.size < MAX_DOCUMENT_TERMS && text.length >= 4) {
					this.record(entry, stem, text, f.offset + m.index);
				}
				previous = {
					text,
					stem,
					index: m.index,
					end: m.index + m[0].length,
				};
				if (entry.terms.size >= MAX_DOCUMENT_TERMS) {
					return;
				}
			}
		}
	}
	private record(doc: Entry, key: string, name: string, offset: number) {
		let term = this.terms.get(key);
		if (!term) {
			if (this.terms.size >= 250_000 || !validTag(name)) {
				return;
			}
			term = { key, count: 0, hits: [] };
			this.terms.set(key, term);
		}
		if (!doc.terms.has(term)) {
			doc.terms.set(term, { offset, name });
			term.count++;
			if (term.count <= MAX_TERM_HITS) {
				term.hits.push(doc);
			}
		}
	}
	/** Rank coherent neighbourhoods and repeated phrases together. Keep only
	 * names witnessed in at least two members and suppress overlapping cards. */
	private selectGroups() {
		const size = this.docs.length;
		const buckets = new Buckets<Entry>();
		const groups: Group[] = [];
		const cost = (term: Term) => Math.log((size + 1) / term.count);
		const eligible = (t: Term) =>
			t.count >= 2 && t.count <= Math.max(4, size * 0.3);
		const compare = (a: Entry, b: Entry) => similarity(a.vector, b.vector);
		const contains = (a: Term, b: Term) =>
			(" " + a.key + " ").includes(" " + b.key + " ");
		const consider = (items: Entry[]) => {
			if (items.length < 2) {
				return;
			}
			let sum = 0;
			for (const [i, d] of items.entries()) {
				for (let j = 0; j < i; j++) {
					sum += compare(d, items[j]!);
				}
			}
			const coherence = (2 * sum) / (items.length * (items.length - 1));
			if (coherence < (this.encoder.adapter === "bge" ? 0.84 : 0.14)) {
				return;
			}
			const shared = new Map<Term, number>();
			for (const d of items) {
				for (const t of d.terms.keys()) {
					if (eligible(t)) {
						shared.set(t, (shared.get(t) ?? 0) + 1);
					}
				}
			}
			const scores = [...shared]
				.filter(([, n]) => n >= 2)
				.map(([term, n]) => ({
					term,
					score:
						cost(term) *
						(n / items.length) *
						Math.sqrt(n / term.count) *
						(term.key.includes(" ") ? 1.35 : 1),
				}))
				.sort((a, b) => b.score - a.score);
			const names: Group["names"] = [];
			for (const candidate of scores) {
				const { term } = candidate;
				if (
					!names.some(
						(n) => contains(n.term, term) || contains(term, n.term),
					)
				) {
					names.push(candidate);
					if (names.length === 8) {
						break;
					}
				}
			}
			if (names.length) {
				groups.push({
					items,
					names,
					score:
						(0.2 + coherence) *
						Math.sqrt(items.length) *
						names[0]!.score,
				});
			}
		};
		for (const t of this.terms.values()) {
			if (eligible(t) && t.count <= MAX_TERM_HITS) {
				consider(t.hits);
			}
		}
		const large = size > MAX_EXACT_DOCUMENTS;
		if (large) {
			for (const doc of this.docs) {
				buckets.add(doc, doc.vector);
			}
		}
		for (const doc of this.docs) {
			const pool = large ? buckets.find(doc.vector) : new Set(this.docs);
			if (large) {
				for (const term of doc.terms.keys()) {
					if (term.count <= MAX_TERM_HITS) {
						for (const hit of term.hits) {
							pool.add(hit);
						}
					}
				}
			}
			pool.delete(doc);
			const neighbors = [...pool]
				.map((d) => ({ d, score: compare(d, doc) }))
				.filter((h) => h.score >= 0.2)
				.sort((a, b) => b.score - a.score);
			const items = [doc];
			for (const { d } of neighbors.slice(0, 7)) {
				if (
					items.reduce((s, n) => s + compare(d, n), 0) >=
					0.16 * items.length
				) {
					items.push(d);
				}
			}
			consider(items);
		}
		const chosen: Group[] = [];
		for (const g of groups.sort((a, b) => b.score - a.score)) {
			if (
				chosen.some(
					(x) =>
						g.items.filter((i) => x.items.includes(i)).length >=
						0.6 * Math.min(g.items.length, x.items.length),
				)
			) {
				continue;
			}
			chosen.push(g);
			if (chosen.length === 8) {
				break;
			}
		}
		return chosen;
	}

	/** BGE can replay name scoring after fetching missing name vectors. */
	drafts(): TopicDraft[] {
		this.groups ??= this.selectGroups();
		return this.groups.map(({ items, names }) => {
			// Rerank only the finalists. Keep spelling from an actual member of this group.
			const ranked = names
				.map(({ term, score }) => {
					const name = items
						.map((d) => d.terms.get(term))
						.find(Boolean)!.name;
					const vector = this.encoder.encode(
						name.replaceAll("-", " "),
						"label",
					);
					const meaning = vector
						? items.reduce(
								(s, d) => s + similarity(d.vector, vector),
								0,
							) / items.length
						: 0;
					return {
						term,
						name,
						rank: score * (0.28 + Math.max(0, meaning)),
					};
				})
				.sort((a, b) => b.rank - a.rank)
				.slice(0, 3);
			return {
				names: ranked.map((t) => t.name),
				members: items.map((d) => ({
					path: d.path,
					offsets: ranked.map((n) => d.terms.get(n.term)?.offset),
				})),
			};
		});
	}
}
