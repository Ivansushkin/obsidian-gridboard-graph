import { fold, inflectionKey } from "../search/engine-query";
import { documentVector } from "./documents";
import { normalize, similarity, type TextEncoderModel } from "./encoder";
import {
	bodyId,
	Buckets,
	MAX_EXACT_EXAMPLES,
	MAX_EXACT_LABELS,
	TemplateBlocks,
	TopicFrequency,
} from "./property-examples";
import {
	tagLine,
	tagProse,
	type Phrase,
	type propertyDocument,
} from "./property-language";
import type { CandidateEvidence } from "./property-ranking";
import type { PropertyProfile } from "./property-profiles";
import {
	tagKey,
	validTag,
	type PropertyNote,
	type PropertySource,
	type TagEvidence,
} from "./property-types";

type Document = ReturnType<typeof propertyDocument>;
type Vector = Float32Array;
interface TagMatch {
	value: string;
	score: number;
	examples: Sample[];
	evidence: TagEvidence;
}
interface Tag {
	value: string;
	roots: string[];
	label?: Vector;
	listed: boolean;
	examples: Sample[];
	sum: Vector;
	center?: Vector;
	maskCenter?: Vector;
	context: Vector;
	named: number;
	paired: boolean;
	fallback?: Sample[];
	reviewLimits?: { score: number; name: number };
}
interface Sample {
	path: string;
	vector: Vector;
	tags: Tag[];
	companions: Set<string>;
	words: Set<string>;
	names: Set<Tag>;
	masked: Map<Tag, Vector | undefined>;
}
interface Passage {
	text: string;
	words: Map<string, number>;
	vector?: Vector;
}
// Keep one overflow entry so an overfull lexical list is never used as a sample.
const MAX_STEM_HITS = 128;
const MAX_NAME_HITS = 128;
const MAX_EXACT_TAG_EXAMPLES = 128;
const FALLBACK_SIZE = 32;

const clean = (s: string) =>
	fold(s)
		.replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
		.trim();
const stems = (s: string) =>
	clean(s).split(" ").filter(Boolean).map(inflectionKey);
const usableStem = (s: string) => s.length >= 4 && s.length <= 64;
const terms = (s: string) => new Set(stems(s).filter(usableStem));
const dot = (a: Vector | undefined, b: Vector | undefined) =>
	a && b ? similarity(a, b) : 0;
function add(sum: Vector, v: Vector | undefined, sign = 1) {
	if (v) {
		for (let i = 0; i < sum.length; i++) {
			sum[i] = sum[i]! + sign * v[i]!;
		}
	}
}

function without(sum: Vector, remove: Vector | undefined) {
	const v = sum.slice();
	add(v, remove, -1);
	return normalize(v);
}
function tagScore(centroid: number, nearestScore: number, literal: number) {
	return 0.5 * centroid + 0.2 * nearestScore + 0.3 * literal;
}

function median(values: number[]) {
	values.sort((a, b) => a - b);
	const mid = Math.floor(values.length / 2);
	return values.length % 2
		? values[mid]!
		: (values[mid - 1]! + values[mid]!) / 2;
}

/** Leave each example out of its own score. Reuse the sum and compare
 * each pair once, without re-encoding text or retaining a score matrix. */
function reviewLimits(tag: Tag, profile: PropertyProfile) {
	const rule = profile.review;
	const n = tag.examples.length;
	if (
		rule.rule === "off" ||
		n < rule.minExamples ||
		n > rule.maxExamples ||
		!tag.label
	) {
		return;
	}
	if (tag.reviewLimits) {
		return tag.reviewLimits;
	}
	// Match nearest() even when every other example has negative similarity.
	const best = new Float64Array(n).fill(-Infinity);
	const scores: number[] = [];
	const names: number[] = [];
	for (const [i, example] of tag.examples.entries()) {
		for (let j = i + 1; j < n; j++) {
			const similarity = dot(example.vector, tag.examples[j]!.vector);
			best[i] = Math.max(best[i]!, similarity);
			best[j] = Math.max(best[j]!, similarity);
		}
		const name = dot(tag.label, example.vector);
		const center = without(tag.sum, example.vector);
		scores.push(tagScore(dot(example.vector, center), best[i]!, name));
		names.push(name);
	}
	const score = median(scores);
	const name = median(names) - rule.nameGap;
	tag.reviewLimits =
		rule.rule === "capped"
			? {
					score: Math.min(score, rule.maxScore),
					name: Math.min(name, rule.maxName),
				}
			: { score, name };
	return tag.reviewLimits;
}

function masked(
	encoder: TextEncoderModel,
	input: ReturnType<typeof tagInput>,
	roots: string[],
) {
	return encoder.encode(
		input.words
			.filter((_, i) => !roots.includes(input.roots[i]!))
			.join(" "),
		"document",
	);
}

function tagText(doc: Document) {
	return [doc.label, ...doc.fields.map((f) => tagProse(f.original))].join(
		"\n",
	);
}

/** Short inputs keep punctuation. Share a window centroid with type scoring
 * when present. Short BGE texts only need one for extra phrases. */
function tagInput(encoder: TextEncoderModel, doc: Document, centroid?: Vector) {
	const raw = tagText(doc);
	const words = clean(raw).split(" ").filter(Boolean);
	const roots = words.map(inflectionKey);
	const short = raw.length <= (encoder.maxPassageChars ?? 512);
	const defer = short && encoder.adapter === "bge";
	if (!centroid && !defer) {
		centroid = documentVector(encoder, doc);
	}
	return {
		raw,
		words,
		roots,
		tokens: new Set(roots),
		centroid,
		vector:
			short && (defer || centroid)
				? (encoder.encode(raw, "document") ?? centroid)
				: centroid,
	};
}

/** Count terms in cleaned prose separately from section headings. */
function tagMentions(doc: Document) {
	const counts = new Map<string, number>();
	const headings: Set<string>[] = [];
	for (const field of doc.fields) {
		if (field.kind === "heading") {
			headings.push(new Set(stems(field.text)));
			continue;
		}
		for (const word of stems(field.text)) {
			counts.set(word, (counts.get(word) ?? 0) + 1);
		}
	}
	return {
		body: (words: string[], n: number) =>
			words.every((word) => (counts.get(word) ?? 0) >= n),
		heading: (words: string[]) =>
			headings.some((heading) =>
				words.every((word) => heading.has(word)),
			),
	};
}

/** Once a topic is covered, require separate evidence for each addition. */
function additionalTopic(
	item: TagMatch,
	words: string[],
	topics: Set<string>,
	title: Set<string>,
	support: () => ReturnType<typeof tagMentions>,
) {
	for (const example of item.examples) {
		for (const topic of topics) {
			if (example.companions.has(topic)) {
				return true;
			}
		}
	}
	const { body, heading } = support();
	if (item.evidence.source === "fragment" && body(words.slice(-1), 1)) {
		return true;
	}
	const inTitle =
		item.evidence.source !== "phrase" &&
		words.every((word) => title.has(word));
	return body(words, 2) && (inTitle || heading(words));
}

function tagLabel(encoder: TextEncoderModel, id: string) {
	return encoder.encode(id.replace(/[-_/]/g, " "), "label");
}

/** Look for a constant companion among the independent examples only. */
function paired(tag: Tag, exclude?: Sample) {
	const first = tag.examples.find((x) => x !== exclude);
	if (first) {
		for (const id of first.companions) {
			if (
				id !== tagKey(tag.value) &&
				tag.examples.every(
					(sample) => sample === exclude || sample.companions.has(id),
				)
			) {
				return true;
			}
		}
	}
	return false;
}

const MAX_CONTEXT = 1024;

/** Split long unpunctuated runs on word boundaries. Consecutive runs overlap
 * through the same two-part window used for neighbouring sentences. */
function* sentencesOf(text: string, offset: number): Generator<Passage> {
	for (const match of tagLine(text).matchAll(/[^.!?。！？\n]+/gu)) {
		let positions = new Map<string, number>();
		let words: string[] = [];
		let length = 0;
		for (const m of match[0].matchAll(/[\p{L}\p{M}\p{N}]+/gu)) {
			const word = fold(m[0]);
			if (words.length && length + word.length > MAX_CONTEXT / 2) {
				yield { text: words.join(" "), words: positions };
				positions = new Map();
				words = [];
				length = 0;
			}
			words.push(word);
			length += word.length + 1;
			const w = inflectionKey(word);
			if (usableStem(w)) {
				positions.set(w, offset + match.index + m.index);
			}
		}
		if (words.length) {
			yield { text: words.join(" "), words: positions };
		}
	}
}

/** Short windows stay inside one section. Keep the offset of the latest supporting word. */
function* passages(doc: Document): Generator<Passage> {
	let previous: Passage | undefined;
	let section: Passage | undefined;
	let sentences = 0;
	function complete() {
		if (!section || sentences <= 2 || section.words.size < 4) {
			return [];
		}
		if (doc.sections === 1 && doc.label) {
			// A short, single-section note can use its title as context.
			// The title may corroborate body clues, never supply them by itself.
			section.text = clean(doc.label) + " " + section.text;
			for (const w of terms(doc.label)) {
				if (!section.words.has(w)) {
					section.words.set(w, -1);
				}
			}
		}
		return [section];
	}
	for (const f of doc.fields) {
		if (f.kind !== "text") {
			yield* complete();
			section = undefined;
			sentences = 0;
			previous = undefined;
			continue;
		}
		for (const current of sentencesOf(f.original, f.offset ?? 0)) {
			const positions = current.words;
			if (positions.size >= 3) {
				yield current;
			}
			if (
				previous &&
				positions.size &&
				previous.text.length + 1 + current.text.length <= MAX_CONTEXT
			) {
				const combined = new Map([...previous.words, ...positions]);
				if (combined.size >= 4) {
					yield {
						text: previous.text + " " + current.text,
						words: combined,
					};
				}
			}
			if (!sentences && current.text.length <= MAX_CONTEXT) {
				section = { text: current.text, words: new Map(positions) };
			} else if (section) {
				if (
					section.text.length + 1 + current.text.length >
					MAX_CONTEXT
				) {
					section = undefined;
				} else {
					section.text += " " + current.text;
					for (const [word, pos] of positions) {
						section.words.set(word, pos);
					}
				}
			}
			sentences++;
			previous = current;
		}
	}
	yield* complete();
}

function nearest(
	candidates: Iterable<Sample>,
	vector: Vector,
	exclude?: Sample,
) {
	let first: Sample | undefined, second: Sample | undefined;
	let best = -Infinity,
		next = -Infinity;
	for (const sample of candidates) {
		if (sample === exclude) {
			continue;
		}
		const score = similarity(vector, sample.vector);
		if (
			score > best ||
			(score === best && first && sample.path < first.path)
		) {
			second = first;
			next = best;
			first = sample;
			best = score;
		} else if (
			score > next ||
			(score === next && second && sample.path < second.path)
		) {
			second = sample;
			next = score;
		}
	}
	return {
		first: first ? best : 0,
		second: second ? next : 0,
		examples: [first, second].filter((x) => x !== undefined),
	};
}

function match(
	value: string,
	score: number,
	source: TagEvidence["source"],
	examples: Sample[],
	offset?: number,
): TagMatch {
	return {
		value,
		score,
		examples,
		evidence: {
			value,
			source,
			examplePaths: examples.map((example) => example.path),
			offset,
			reviewOnly: source === "phrase" || source === "list",
		},
	};
}

/** One vault run owns its vocabulary, examples and document frequencies. */
export class VaultTagRanker {
	readonly open: boolean;
	private known = new Map<string, Tag>();
	private samples = new Map<string, Sample>();
	private identities = new Map<string, string>();
	private templates = new TemplateBlocks();
	private edges = new Map<string, string[]>();
	private prepared = false;
	private cleanedIds = new Map<string, string>();
	private frequency = new TopicFrequency();
	private byStem = new Map<string, Sample[]>();
	private byName = new Map<string, Tag[]>();
	private examples = new Buckets<Sample>();
	private labels = new Buckets<Tag>();
	constructor(
		private encoder: TextEncoderModel,
		private source: PropertySource,
		private profile: PropertyProfile,
		private trace?: (e: CandidateEvidence) => void,
	) {
		this.open = source.mode === "auto" || source.mode === "more";
		if (source.mode === "only" || source.mode === "more") {
			for (const value of source.values) {
				if (validTag(value)) {
					this.include(value, true);
				}
			}
		}
	}
	private include(value: string, listed = false, planning = false) {
		const id = tagKey(value);
		let tag = this.known.get(id);
		if (!tag) {
			if (!listed && this.source.mode === "only") {
				return;
			}
			const roots = stems(value.normalize("NFC"));
			const label = tagLabel(this.encoder, id);
			if (planning) {
				return { roots, tag: undefined };
			}
			tag = {
				value,
				listed,
				paired: false,
				roots,
				label,
				examples: [],
				named: 0,
				sum: new Float32Array(this.encoder.dimensions),
				context: new Float32Array(this.encoder.dimensions),
			};
			this.known.set(id, tag);
		} else if (!planning && !tag.listed && value < tag.value) {
			tag.value = value;
		}
		return { tag, roots: tag.roots };
	}
	add(
		note: PropertyNote,
		doc: Document,
		id: string,
		planning: boolean,
		centroid?: Vector,
	) {
		this.learn(note, doc, id, planning, centroid);
		if (planning) {
			return;
		}
		const keys = this.templates.observe(doc, id);
		if (this.open) {
			this.frequency.add(doc, id);
		}
		if (this.samples.get(id)?.path === doc.path) {
			if (keys.length) {
				this.edges.set(id, keys);
			} else {
				this.edges.delete(id);
			}
		}
	}
	/** Remove affected samples before requesting them again. A failed or stale
	 * read must not leave the original vector in any tag's centroid. */
	prepare() {
		const paths: string[] = [];
		for (const [id, keys] of this.edges) {
			const sample = this.samples.get(id);
			if (sample && keys.some((k) => this.templates.common(k))) {
				this.samples.delete(id);
				paths.push(sample.path);
			}
		}
		this.edges.clear();
		this.prepared = true;
		return paths;
	}
	clean(doc: Document) {
		return this.prepared ? this.templates.clean(doc) : doc;
	}
	private learn(
		note: PropertyNote,
		doc: Document,
		id: string,
		planning: boolean,
		centroid?: Vector,
	) {
		if (!doc.sections || !note.tags.length) {
			return;
		}
		if (
			this.source.mode === "only" &&
			!note.tags.some((value) => this.known.has(tagKey(value)))
		) {
			if (!planning && !this.prepared) {
				this.identities.set(doc.path, id);
			}
			return;
		}
		const input = tagInput(this.encoder, doc, centroid);
		if (!planning && !input.vector) {
			return;
		}
		const prior = this.samples.get(id);
		const duplicate = prior && prior.path <= doc.path;
		const tags = new Set<Tag>();
		const masks = new Map<Tag, Vector | undefined>();
		const companions = new Set<string>();
		for (const value of note.tags) {
			if (!validTag(value)) {
				continue;
			}
			companions.add(tagKey(value));
			const entry = this.include(value, false, planning);
			if (!entry || duplicate) {
				continue;
			}
			const { tag, roots } = entry;
			if (tag && tags.has(tag)) {
				continue;
			}
			if (tag) {
				tags.add(tag);
			}
			if (roots.some((w) => input.tokens.has(w))) {
				const vector = masked(this.encoder, input, roots);
				if (tag) {
					masks.set(tag, vector);
				}
			}
		}
		if (planning || !input.vector) {
			return;
		}
		if (!this.prepared) {
			this.identities.set(doc.path, id);
		}
		if (!tags.size) {
			return;
		}
		const names = new Set<Tag>();
		const capitalized = new Set<string>();
		for (const text of input.raw.split("\n")) {
			for (const m of text.matchAll(
				/(?:(?<=[\p{L}\p{N}]\s)|[«„“"])(\p{Lu}[\p{L}\p{M}\p{N}]+)/gu,
			)) {
				capitalized.add(fold(m[1]!));
			}
		}
		for (const tag of tags) {
			if (capitalized.has(fold(tag.value.normalize("NFC")))) {
				names.add(tag);
			}
		}
		this.samples.set(id, {
			path: doc.path,
			vector: input.vector,
			tags: [...tags],
			// The list controls eligible values. Hidden companions still explain co-occurrence.
			companions,
			words: new Set(input.roots.filter(usableStem)),
			names,
			masked: masks,
		});
	}
	refresh(
		note: PropertyNote,
		raw: Document,
		original: string,
		planning: boolean,
	) {
		if (this.identities.get(raw.path) === original) {
			const doc = this.clean(raw);
			const cleaned = doc === raw ? original : bodyId(doc);
			if (!planning) {
				this.cleanedIds.set(original, cleaned);
			}
			this.learn(note, doc, cleaned, planning);
		}
	}
	finish() {
		const samples = [...this.samples.values()].sort((a, b) =>
			a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
		);
		const manySamples = samples.length > MAX_EXACT_EXAMPLES;
		for (const sample of samples) {
			if (manySamples) {
				this.examples.add(sample, sample.vector);
			}
			for (const w of sample.words) {
				const hits = this.byStem.get(w);
				if (!hits) {
					if (this.byStem.size < 250_000) {
						this.byStem.set(w, [sample]);
					}
				} else if (hits.length <= MAX_STEM_HITS) {
					hits.push(sample);
				}
			}
			sample.words.clear();
			for (const tag of sample.tags) {
				tag.examples.push(sample);
				add(tag.sum, sample.vector);
				add(
					tag.context,
					sample.masked.has(tag)
						? sample.masked.get(tag)
						: sample.vector,
				);
				if (sample.names.has(tag)) {
					tag.named++;
				}
			}
		}
		const manyTags = this.known.size > MAX_EXACT_LABELS;
		for (const tag of this.known.values()) {
			tag.paired = tag.examples.length >= 2 && paired(tag);
			if (tag.examples.length > MAX_EXACT_TAG_EXAMPLES) {
				// Very frequent terms can saturate every bucket. Sample across the whole sorted set.
				tag.fallback = Array.from(
					{ length: FALLBACK_SIZE },
					(_, i) =>
						tag.examples[
							Math.floor(
								(i * tag.examples.length) / FALLBACK_SIZE,
							)
						]!,
				);
			}
			tag.center = normalize(tag.sum.slice());
			tag.maskCenter = normalize(tag.context.slice());
			if (manyTags) {
				if (tag.label) {
					this.labels.add(tag, tag.label);
				}
				if (tag.examples.length) {
					this.labels.add(tag, tag.sum);
				}
				for (const w of tag.roots) {
					const tags = this.byName.get(w) ?? [];
					if (tags.length <= MAX_NAME_HITS) {
						tags.push(tag);
						this.byName.set(w, tags);
					}
				}
			}
		}
	}
	/** Rare terms nominate a tag even if it missed the vector shortlist. */
	private shortlist(tokens: Set<string>, vector: Vector) {
		const near =
			this.samples.size > MAX_EXACT_EXAMPLES
				? this.examples.find(vector)
				: undefined;
		const lexical = new Map<Tag, number>();
		const tags =
			this.known.size > MAX_EXACT_LABELS
				? this.labels.find(vector)
				: new Set(this.known.values());
		for (const word of tokens) {
			const names = this.byName.get(word);
			if (names && names.length <= MAX_NAME_HITS) {
				for (const tag of names) {
					tags.add(tag);
				}
			}
			const hits = this.byStem.get(word);
			if (hits && hits.length <= MAX_STEM_HITS) {
				const present = new Set<Tag>();
				for (const hit of hits) {
					near?.add(hit);
					for (const tag of hit.tags) {
						present.add(tag);
						tags.add(tag);
					}
				}
				for (const tag of present) {
					lexical.set(tag, (lexical.get(tag) ?? 0) + 1);
				}
			}
		}
		if (!near) {
			return { tags, lexical };
		}
		const pools = new Map<Tag, Sample[]>();
		for (const hit of near) {
			for (const tag of hit.tags) {
				tags.add(tag);
				const members = pools.get(tag);
				if (members) {
					members.push(hit);
				} else {
					pools.set(tag, [hit]);
				}
			}
		}
		return { tags, pools, lexical };
	}
	/** Require independent documents and distinctive terms, not repeated lines. */
	private fragment(
		tag: Tag,
		parts: Passage[],
		pool: Sample[],
		same: Sample | undefined,
		title: boolean,
		direct: boolean,
		count: number,
	) {
		const bias = this.profile.offset;
		const others = this.samples.size - Number(!!same) - count;
		for (const part of parts) {
			let clues = 0,
				distinctive = false;
			const sources = new Set<Sample>();
			let offset: number | undefined;
			const headingSources = new Set<Sample>();
			for (const [word, position] of part.words) {
				if (tag.roots.includes(word)) {
					continue;
				}
				const hits = this.byStem.get(word);
				if (!hits || hits.length > MAX_STEM_HITS) {
					continue;
				}
				const own = hits.filter(
					(d) => d !== same && d.tags.includes(tag),
				);
				const outside =
					hits.length -
					own.length -
					Number(!!same && hits.includes(same));
				if (!own.length || outside > Math.floor(others * 0.04)) {
					continue;
				}
				if (position < 0) {
					for (const d of own) {
						headingSources.add(d);
					}
					continue;
				}
				offset = Math.max(offset ?? 0, position);
				clues++;
				if (!outside && own.length >= 2) {
					distinctive = true;
				}
				for (const d of own) {
					sources.add(d);
				}
			}
			// An explicit mention in the same section can confirm two other clues.
			const mentioned =
				direct &&
				tag.roots.every((root) => (part.words.get(root) ?? -1) >= 0);
			const supported =
				(clues >= 3 || (mentioned && clues >= 2)) &&
				sources.size >= 2 &&
				(distinctive ||
					(sources.size >= 3 && clues >= 4) ||
					(clues >= 3 &&
						headingSources.size > 0 &&
						new Set([...sources, ...headingSources]).size >= 3));
			if (!(supported || (title && clues >= 2))) {
				continue;
			}
			part.vector ??= this.encoder.encode(part.text, "document");
			if (!part.vector) {
				continue;
			}
			const best = nearest(pool, part.vector, same);
			if (
				(supported &&
					best.first >= 0.26 + bias &&
					best.second >= 0.13 + bias) ||
				(title && best.first >= 0.22 + bias)
			) {
				const item = match(
					tag.value,
					best.first,
					"fragment",
					nearest(sources, part.vector).examples,
					offset,
				);
				return { item, vector: part.vector };
			}
		}
		return undefined;
	}
	/** A nested tag's final word can corroborate an otherwise borderline
	 * example score if it occurs exclusively in independent examples of this tag. */
	private specificLeaf(tag: Tag, doc: Document, same?: Sample) {
		if (this.source.mode === "only" || !tag.value.includes("/")) {
			return false;
		}
		const word = tag.roots.at(-1);
		const hits = word && this.byStem.get(word);
		return (
			!!hits &&
			hits.length <= MAX_STEM_HITS &&
			hits.filter((d) => d !== same).length >= 2 &&
			hits.every((d) => d === same || d.tags.includes(tag)) &&
			doc.fields.some((f) => f.kind === "text" && terms(f.text).has(word))
		);
	}
	rank(
		note: PropertyNote,
		raw: Document,
		original: string,
		slots: number,
		phrases: (doc: Document) => Phrase[],
		centroid?: Vector,
	): TagMatch[] | undefined {
		const doc = this.clean(raw);
		if (!doc.sections) {
			return;
		}
		const learned = this.identities.get(doc.path);
		if (
			(!this.open && !this.known.size) ||
			(learned !== undefined && learned !== original)
		) {
			return [];
		}
		const input = tagInput(
			this.encoder,
			doc,
			doc === raw ? centroid : undefined,
		);
		if (!input.vector) {
			return;
		}
		const bias = this.profile.offset;
		const omit = new Set(note.tags.map(tagKey));
		const id = doc === raw ? original : bodyId(doc);
		// Different punctuation or headings can change which edges were removed.
		const same =
			this.samples.get(this.cleanedIds.get(original) ?? original) ??
			this.samples.get(id);
		const title = new Set(stems(doc.label));
		const covered = new Set([...omit].flatMap(stems));
		// Avoid suggesting a bare list label for an existing nested tag.
		// Distinct vault labels can share stems and still have their own examples.
		const leaves = new Set([...omit].map((id) => id.split("/").at(-1)));
		const topics = new Set(
			[...omit].filter((id) => {
				const leaf = stems(id).at(-1);
				return leaf && input.tokens.has(leaf);
			}),
		);
		let mentions: ReturnType<typeof tagMentions> | undefined;
		const support = () => (mentions ??= tagMentions(doc));
		const { tags, pools, lexical } = this.shortlist(
			input.tokens,
			input.vector,
		);
		const base: TagMatch[] = [],
			extra: TagMatch[] = [],
			manual: TagMatch[] = [];
		let parts: Passage[] | undefined;
		let leader = -Infinity;
		for (const tag of tags) {
			const exact =
				tag.roots.length > 0 &&
				tag.roots.every((k) => input.tokens.has(k));
			const inTitle = exact && tag.roots.every((k) => title.has(k));
			const literal = dot(input.vector, tag.label);
			const copy = same?.tags.includes(tag) ? same : undefined;
			const count = tag.examples.length - Number(!!copy);
			if (!count) {
				if (
					tag.listed &&
					exact &&
					support().body(tag.roots, inTitle ? 1 : 2) &&
					(literal >= 0.31 + bias ||
						(inTitle && literal >= 0.11 + bias))
				) {
					manual.push(match(tag.value, literal, "list", []));
				}
				continue;
			}
			// A matching filename needs either the name in the body or
			// additional vocabulary shared with the tagged examples.
			if (
				inTitle &&
				!support().body(tag.roots, 1) &&
				(lexical.get(tag) ?? 0) <= tag.roots.length
			) {
				continue;
			}
			const capital = tag.named - Number(!!copy?.names.has(tag));
			const name = capital >= 2 && capital * 2 >= count;
			if (name && !exact) {
				continue;
			}
			const twin =
				count >= 2 && (tag.paired || (!!copy && paired(tag, copy)));
			const average = copy ? without(tag.sum, copy.vector) : tag.center;
			const centroid = dot(input.vector, average);
			// A collision only nominates an example, so reuse the same pool for all tags.
			// Keep an exact fallback for rare tags with independent support.
			const overlap = (lexical.get(tag) ?? 0) >= 2;
			const supported = centroid >= 0.275 + bias;
			const strongCenter = centroid >= 0.37 + bias;
			const strongName = literal >= 0.34 + bias;
			let pool =
				!pools ||
				(tag.examples.length <= MAX_EXACT_TAG_EXAMPLES &&
					(exact || overlap))
					? tag.examples
					: pools.get(tag);
			if (
				!pool &&
				(exact ||
					overlap ||
					(tag.fallback && strongCenter) ||
					(strongName && supported))
			) {
				pool = tag.fallback ?? tag.examples;
			}
			if (!pool) {
				continue;
			}
			const best = nearest(pool, input.vector, copy);
			const score = tagScore(centroid, best.first, literal);
			const independent =
				(!twin ||
					exact ||
					literal >= 0.26 + bias ||
					(centroid >= 0.85 && literal >= 0.2 + bias)) &&
				(literal >= 0.16 + bias || best.second >= 0.23 + bias || exact);

			let context = 0;
			if (exact) {
				const center = copy
					? without(
							tag.context,
							copy.masked.has(tag)
								? copy.masked.get(tag)
								: copy.vector,
						)
					: tag.maskCenter;
				context = dot(masked(this.encoder, input, tag.roots), center);
			}
			this.trace?.({
				property: "tags",
				value: tag.value,
				status: "label",
				score,
				labelScore: literal,
				exampleScore: centroid,
				contextScore: exact ? context : undefined,
			});
			if (!independent && twin) {
				continue;
			}
			const compatible =
				(!name || context >= 0.3 + bias) &&
				(!exact ||
					context >= 0.16 + bias ||
					(centroid >= 0.46 + bias &&
						(lexical.get(tag) ?? 0) > tag.roots.length));
			if (!compatible) {
				continue;
			}
			leader = Math.max(leader, score);
			// A fragment may strengthen the name match, but the score always
			// measures the whole note. Never downgrade a direct or self match.
			const review = (item: TagMatch, fragment?: Vector) => {
				const limits =
					!copy && !exact && reviewLimits(tag, this.profile);
				if (
					limits &&
					score < limits.score &&
					literal < limits.name &&
					(!fragment || dot(fragment, tag.label) < limits.name)
				) {
					item.evidence.weak = true;
				}
				return item;
			};
			if (
				best.examples.length &&
				score >= 0.335 + bias &&
				supported &&
				independent &&
				(strongCenter ||
					strongName ||
					this.specificLeaf(tag, doc, same))
			) {
				base.push(
					review(match(tag.value, score, "examples", best.examples)),
				);
			}
			if (count >= 2 && !twin && overlap) {
				parts ??= [...passages(doc)];
				const candidate = this.fragment(
					tag,
					parts,
					pool,
					same,
					inTitle && context >= 0.18 + bias,
					exact && context >= 0.3 + bias,
					count,
				);
				if (candidate) {
					extra.push(review(candidate.item, candidate.vector));
				}
			}
		}
		const compare = (a: TagMatch, b: TagMatch) =>
			b.score - a.score ||
			(a.value < b.value ? -1 : a.value > b.value ? 1 : 0);
		// Existing topics still compete for the lead. A routine label with
		// no support in the text or examples does not block the first topic.
		const leading = base.filter(
			(item) => item.score >= leader - this.profile.leaderGap,
		);
		for (const item of [...leading, ...extra]) {
			const id = tagKey(item.value);
			if (omit.has(id)) {
				topics.add(id);
			}
		}
		const selected = new Map<string, TagMatch>();
		const offer = (item: TagMatch) => {
			const id = tagKey(item.value);
			const words = stems(id);
			if (
				omit.has(id) ||
				selected.has(id) ||
				!validTag(item.value) ||
				(item.evidence.source === "list" && leaves.has(id))
			) {
				return;
			}
			if (
				topics.size &&
				!additionalTopic(item, words, topics, title, support)
			) {
				return;
			}
			this.trace?.({
				property: "tags",
				value: item.value,
				status: "candidate",
				score: item.score,
				offset: item.evidence.offset,
			});
			selected.set(id, item);
			topics.add(id);
			for (const word of words) {
				covered.add(word);
			}
		};
		for (const group of [leading, extra, manual]) {
			for (const item of group.sort(compare)) {
				offer(item);
				if (!this.trace && selected.size >= slots) {
					return [...selected.values()];
				}
			}
		}
		if (this.open) {
			let phraseVector = input.centroid;
			const extracted: TagMatch[] = [];
			for (const phrase of phrases(doc)) {
				const id = tagKey(phrase.value),
					words = stems(id);
				if (
					this.known.has(id) ||
					words.some((w) => covered.has(w)) ||
					clean(id) === clean(doc.label)
				) {
					continue;
				}
				phraseVector ??= documentVector(this.encoder, doc);
				const score =
					dot(
						phraseVector,
						this.encoder.encode(
							phrase.value.replaceAll("-", " "),
							"label",
						),
					) - this.frequency.penalty(words);
				if (score >= (phrase.inTitle ? 0.37 : 0.6) + bias) {
					extracted.push(
						match(phrase.value, score, "phrase", [], phrase.offset),
					);
				}
			}
			for (const item of extracted.sort(compare)) {
				const words = stems(item.value);
				if (!words.some((w) => covered.has(w))) {
					offer(item);
					if (!this.trace && selected.size >= slots) {
						break;
					}
				}
			}
		}
		return [...selected.values()];
	}
}
