import { fold, inflectionKey } from "../search/engine-query";
import { similarity } from "./encoder";
import type { propertyDocument } from "./property-language";
import { purposeOf } from "./property-purpose";

type Document = ReturnType<typeof propertyDocument>;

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

/** Record document frequency, not raw term counts. A bounded map prevents
 * unusual words in very large vaults from dominating memory. */
export class TopicFrequency {
	private documents = new Set<string>();
	private counts = new Map<string, number>();
	add(doc: Document) {
		const id = bodyId(doc);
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
	support: number;
	short: boolean;
	named?: number;
}

export function isName(item: Known | undefined) {
	return !!item?.named && item.named >= 2 && item.named * 2 >= item.count;
}

interface Example {
	path: string;
	vector: Float32Array;
	labels: Known[];
}

/** Multi-table sign index for a bounded shortlist. Small sets are scored exactly.
 * A sign collision nominates an example, but only cosine similarity casts a vote. */
class Buckets<T> {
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
			if (bucket.length <= 128) {
				bucket.push(item);
				this.groups.set(band, bucket);
			}
		}
	}
	find(vector: Float32Array) {
		const selected = new Set<T>();
		for (const band of this.bands(vector)) {
			const bucket = this.groups.get(band);
			if (bucket && bucket.length <= 128) {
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

	add(doc: Document, vector: Float32Array, labels: Known[]) {
		if (!labels.length || !doc.sections) {
			return;
		}
		const id = bodyId(doc);
		if (this.byBody.has(id)) {
			return;
		}
		const example = { path: doc.path, vector, labels };
		this.byBody.set(id, example);
		this.index.add(example, vector);
		// Learn names from capitalization inside a title or sentence, where
		// the initial capital is not just a consequence of punctuation.
		const names = new Set<string>();
		const collect = (text: string) => {
			for (const match of text.matchAll(
				/(?:(?<=[\p{L}\p{N}]\s)|[«„“"])(\p{Lu}[\p{L}\p{M}\p{N}]+)/gu,
			)) {
				names.add(fold(match[1]!));
			}
		};
		collect(doc.label);
		for (const field of doc.fields) {
			collect(field.original);
		}
		for (const item of labels) {
			if (names.has(fold(item.title))) {
				item.named = (item.named ?? 0) + 1;
			}
			item.sum ??= new Float32Array(vector.length);
			for (let i = 0; i < vector.length; i++) {
				item.sum[i] = item.sum[i]! + vector[i]!;
			}
			item.count++;
			item.support += 1 / labels.length;
		}
	}

	indexLabel(item: Known, large: boolean) {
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
			if (bucket.length <= 64) {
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
		doc: Document,
		roots: Iterable<string>,
	) {
		const same = this.byBody.get(bodyId(doc));
		const pool =
			this.byBody.size <= 128
				? this.byBody.values()
				: this.index.find(vector);
		const nearest = [];
		for (const example of pool) {
			if (example === same || example.path === doc.path) {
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
			for (const item of example.labels) {
				votes.set(
					item,
					(votes.get(item) ?? 0) + weight / example.labels.length,
				);
			}
		}
		const shortlist = this.labels.find(vector);
		if (known.size > 256) {
			for (const word of roots) {
				const matches = this.byWord.get(word);
				if (matches && matches.length <= 64) {
					for (const item of matches) {
						shortlist.add(item);
					}
				}
			}
			for (const item of votes.keys()) {
				shortlist.add(item);
			}
		}
		const comparable = this.purposes.size > 1;
		const support = (item: Known) => {
			if (!item.sum || same?.labels.includes(item)) {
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
			items: known.size > 256 ? shortlist : known.values(),
			support,
			comparable,
		};
	}
}
