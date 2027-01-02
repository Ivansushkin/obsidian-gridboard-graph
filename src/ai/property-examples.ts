import { fold, inflectionKey } from "../search/engine-query";
import { similarity } from "./encoder";
import { tagProse, type propertyDocument } from "./property-language";
import { purposeOf } from "./property-purpose";

type Document = ReturnType<typeof propertyDocument>;

export const MAX_EXACT_EXAMPLES = 128;
export const MAX_EXACT_LABELS = 256;
// Store one item beyond each lookup limit to flag an overfull list.
const MAX_BUCKET_ITEMS = 128;
const MAX_TYPES_PER_WORD = 64;

/** Match copies even after renaming. Store only a compact identifier for cleaned prose. */
export function bodyId(doc: Document) {
	let a = 2166136261;
	let length = 0;
	for (const field of doc.fields) {
		if (field.kind === "text") {
			const text = fold(field.text) + " ";
			length += text.length;
			for (let i = 0; i < text.length; i++) {
				a = Math.imul(a ^ text.charCodeAt(i), 16777619);
			}
		}
	}
	return length + "-" + a;
}

/** Count matching multi-line headers and footers in distinct bodies. Keep
 * bounded fingerprints only. A single shared sentence is never a template. */
export class TemplateBlocks {
	private counts = new Map<string, number>();
	private seen = new Set<string>();
	private *edges(doc: Document) {
		for (const tail of [false, true]) {
			let hash = 2166136261;
			for (let i = 0; i < Math.min(doc.fields.length, 8); i++) {
				const field = doc.fields[tail ? doc.fields.length - 1 - i : i]!;
				const line = fold(tagProse(field.original));
				if (line.length < 12) {
					break;
				}
				for (let j = 0; j < line.length; j++) {
					hash = Math.imul(hash ^ line.charCodeAt(j), 16777619);
				}
				hash = Math.imul(hash ^ 10, 16777619);
				if (i) {
					yield {
						tail,
						size: i + 1,
						key: (tail ? "-" : "+") + i + ":" + hash,
					};
				}
			}
		}
	}
	observe(doc: Document, id: string) {
		if (!doc.sections || doc.fields.length < 2) {
			return [];
		}
		const unique = !this.seen.has(id);
		this.seen.add(id);
		const keys: string[] = [];
		for (const { key } of this.edges(doc)) {
			const n = this.counts.get(key);
			if (n !== undefined || this.counts.size < 100_000) {
				if (unique) {
					this.counts.set(key, (n ?? 0) + 1);
				}
				keys.push(key);
			}
		}
		return keys;
	}
	common(key: string) {
		return (this.counts.get(key) ?? 0) >= 3;
	}
	clean(doc: Document): Document {
		if (!this.counts.size || doc.fields.length < 2) {
			return doc;
		}
		let start = 0,
			end = doc.fields.length;
		for (const { key, tail, size } of this.edges(doc)) {
			if (this.common(key)) {
				if (tail) {
					end = doc.fields.length - size;
				} else {
					start = size;
				}
			}
		}
		if (!start && end === doc.fields.length) {
			return doc;
		}
		const fields = doc.fields.slice(start, end);
		const sections = new Set(
			fields.filter((f) => f.kind === "text").map((f) => f.section),
		).size;
		return { ...doc, fields, sections };
	}
}

/** Record document frequency, not raw term counts. A bounded map prevents
 * unusual words in very large vaults from dominating memory. */
export class TopicFrequency {
	private documents = new Set<string>();
	private counts = new Map<string, number>();
	add(doc: Document, id: string) {
		if (!doc.sections || this.documents.has(id)) {
			return;
		}
		this.documents.add(id);
		const seen = new Set<string>();
		for (const field of doc.fields) {
			for (const word of fold(field.text).split(" ")) {
				if (word.length >= 3 && word.length <= 48) {
					seen.add(inflectionKey(word));
				}
			}
		}
		for (const stem of seen) {
			const count = this.counts.get(stem);
			if (count !== undefined || this.counts.size < 100_000) {
				this.counts.set(stem, (count ?? 0) + 1);
			}
		}
	}
	/** Discount ubiquitous template terms. Subtract the current document. */
	penalty(stems: string[]) {
		if (this.documents.size < 10) {
			return 0;
		}
		let count = this.documents.size;
		for (const stem of stems) {
			count = Math.min(count, this.counts.get(stem) ?? 0);
		}
		return (
			0.16 * Math.max(0, (count - 1) / (this.documents.size - 1) - 0.25)
		);
	}
}

export interface Known {
	value: string;
	title: string;
	label?: Float32Array;
	sum?: Float32Array;
	count: number;
}

interface Example {
	path: string;
	vector: Float32Array;
	type: Known;
}

/** Multi-table sign index for a bounded shortlist. Small sets are scored exactly.
 * A sign collision nominates an example, but only cosine similarity casts a vote. */
export class Buckets<T> {
	private groups = new Map<number, T[]>();
	private *bands(vector: Float32Array) {
		const bits = Math.min(vector.length, 10);
		const bands = Math.min(8, Math.floor(vector.length / bits));
		for (let band = 0; band < bands; band++) {
			let hash = band;
			for (let j = 0; j < bits; j++) {
				hash = hash * 2 + Number(vector[band * bits + j]! >= 0);
			}
			yield hash;
		}
	}
	add(item: T, vector: Float32Array) {
		for (const band of this.bands(vector)) {
			const bucket = this.groups.get(band) ?? [];
			// An uninformative band must not create an unbounded scan.
			if (bucket.length <= MAX_BUCKET_ITEMS) {
				bucket.push(item);
				this.groups.set(band, bucket);
			}
		}
	}
	find(vector: Float32Array) {
		const selected = new Set<T>();
		for (const band of this.bands(vector)) {
			const bucket = this.groups.get(band);
			if (bucket && bucket.length <= MAX_BUCKET_ITEMS) {
				for (const item of bucket) {
					selected.add(item);
				}
			}
		}
		return selected;
	}
}

/** Learn a distinct labelled document once. Never expose a note or its copies
 * as a positive neighbour during the second pass. */
export class Examples {
	private byBody = new Map<string, Example>();
	private index = new Buckets<Example>();
	private labels = new Buckets<Known>();
	private byWord = new Map<string, Known[]>();
	private purposes = new Set<string>();

	add(path: string, id: string, vector: Float32Array, type: Known) {
		if (this.byBody.has(id)) {
			return;
		}
		this.byBody.set(id, { path, vector, type });
		type.sum ??= new Float32Array(vector.length);
		for (let i = 0; i < vector.length; i++) {
			type.sum[i] = type.sum[i]! + vector[i]!;
		}
		type.count++;
	}

	finish(known: Map<string, Known>) {
		const large = known.size > MAX_EXACT_LABELS;
		for (const item of known.values()) {
			this.indexLabel(item, large);
		}
		if (
			this.byBody.size > MAX_EXACT_EXAMPLES &&
			(large || this.purposes.size > 1)
		) {
			for (const example of this.byBody.values()) {
				this.index.add(example, example.vector);
			}
		}
	}

	private indexLabel(item: Known, large: boolean) {
		if (item.sum) {
			this.purposes.add(purposeOf(item.value) ?? fold(item.value));
		}
		if (!large) {
			return;
		}
		for (const vector of [item.label, item.sum]) {
			if (vector) {
				this.labels.add(item, vector);
			}
		}
		for (const word of item.title.split(" ")) {
			const root = inflectionKey(fold(word));
			const bucket = this.byWord.get(root) ?? [];
			if (bucket.length <= MAX_TYPES_PER_WORD) {
				bucket.push(item);
				this.byWord.set(root, bucket);
			}
		}
	}

	/** Compare local vote share to global prevalence. Keep centroids separate
	 * from this correction so a ubiquitous label cannot win by frequency. */
	evidence(
		known: Map<string, Known>,
		vector: Float32Array,
		path: string,
		id: string,
		roots: () => Iterable<string>,
	) {
		const comparable = this.purposes.size > 1;
		const large = known.size > MAX_EXACT_LABELS;
		// With a large vocabulary, votes still nominate candidates even if
		// a single category cannot contribute to their scores.
		if (!large && !comparable) {
			return { items: known.values(), support: () => 0, comparable };
		}
		const same = this.byBody.get(id);
		const pool =
			this.byBody.size <= MAX_EXACT_EXAMPLES
				? this.byBody.values()
				: this.index.find(vector);
		const nearest = [];
		for (const example of pool) {
			if (example === same || example.path === path) {
				continue;
			}
			const score = similarity(vector, example.vector);
			if (score > 0.25) {
				nearest.push({ example, score });
			}
		}
		const votes = new Map<Known, number>();
		let total = 0;
		for (const { example, score } of nearest
			.sort((a, b) => b.score - a.score)
			.slice(0, 8)) {
			const weight = score * score;
			total += weight;
			votes.set(example.type, (votes.get(example.type) ?? 0) + weight);
		}
		const shortlist = large ? this.labels.find(vector) : undefined;
		if (shortlist) {
			for (const word of roots()) {
				const matches = this.byWord.get(word);
				if (matches && matches.length <= MAX_TYPES_PER_WORD) {
					for (const item of matches) {
						shortlist.add(item);
					}
				}
			}
			for (const item of votes.keys()) {
				shortlist.add(item);
			}
		}
		const support = (item: Known) => {
			if (!item.sum || same?.type === item) {
				return 0;
			}
			const centroid = similarity(vector, item.sum);
			if (!total || !comparable) {
				return centroid;
			}
			const prior = item.count / this.byBody.size;
			const local = (votes.get(item) ?? 0) / total;
			return centroid + 0.08 * (local - prior);
		};
		return {
			items: shortlist ?? known.values(),
			support,
			comparable,
		};
	}
}
