import { topics, type Concept } from "./property-dictionary";
import { relatedTopics } from "./property-russian";
import { purposeOf, purposeSignals } from "./property-purpose";
import { fold, inflectionKey } from "../search/engine-query";
import { displayTitle } from "../file-types";
import {
	Examples,
	isName,
	TopicFrequency,
	type Known,
} from "./property-examples";
import { documentVector } from "./documents";
import { normalize, similarity, type TextEncoderModel } from "./encoder";
import {
	analyzeLanguage,
	propertyDocument,
	type Phrase,
	type Term,
} from "./property-language";
import {
	validTag,
	type PropertyNote,
	type PropertyOptions,
	type PropertySource,
	type PropertySuggestion,
} from "./property-types";

const key = (value: string) => value.normalize("NFC").toLowerCase();
const words = (value: string) =>
	key(value)
		.replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
		.trim();

function roots(text: string) {
	return fold(words(text)).split(" ").map(inflectionKey);
}

type Document = ReturnType<typeof propertyDocument>;

/** Count sections, not overlapping embedding windows or repetitions in one list. */
function topicEvidence(document: Document) {
	const support = new Map<
		string,
		{ last: number; count: number; occurrences: number; offset?: number }
	>();
	for (const field of document.fields) {
		if (field.section >= document.sections) {
			continue;
		}
		for (const stem of roots(field.text)) {
			const record = support.get(stem);
			if (!record) {
				support.set(stem, {
					last: field.section,
					count: 1,
					occurrences: 1,
					offset: field.offset,
				});
			} else {
				record.occurrences++;
				if (record.last !== field.section) {
					record.last = field.section;
					record.count++;
				}
			}
		}
	}
	const names = new Set(roots(document.label));
	const query = new Set([...names, ...support.keys()]);
	const incidental = (value: string) => {
		if (document.sections < 3) {
			return false;
		}
		const tokens = roots(value);
		return tokens.some((stem) => {
			const hits = support.get(stem)?.count;
			return !names.has(stem) && hits && hits * 3 <= document.sections;
		});
	};
	const corroborated = relatedTopics(
		new Set(
			[...support]
				.filter(
					([, record]) =>
						document.sections < 3 ||
						record.count * 3 > document.sections,
				)
				.map(([stem]) => stem),
		),
	);
	return { support, query, incidental, corroborated, document };
}

/** One vocabulary per property. Never use predictions as examples for the same run. */
class Vocabulary {
	readonly known = new Map<string, Known>();
	readonly open: boolean;
	readonly examples = new Examples();
	constructor(
		private encoder: TextEncoderModel,
		private source: PropertySource,
	) {
		this.open = source.mode === "auto" || source.mode === "more";
		if (source.mode === "only" || source.mode === "more") {
			for (const value of source.values) {
				this.include(value);
			}
		}
	}
	private include(value: string) {
		const id = key(value);
		let item = this.known.get(id);
		if (!item) {
			const title = words(value);
			item = {
				value,
				title,
				label: this.encoder.encode(title, "label"),
				count: 0,
				support: 0,
				short: /^[\p{Script=Latin}\p{Script=Cyrillic}]{1,3}$/u.test(
					title,
				),
			};
			this.known.set(id, item);
		}
		return item;
	}
	observe(
		values: string[],
		document: Document,
		vector: Float32Array | undefined,
	) {
		const labels = new Set<Known>();
		for (const value of values) {
			const entry =
				this.source.mode === "only"
					? this.known.get(key(value))
					: this.include(value);
			if (entry) {
				labels.add(entry);
			}
		}
		if (vector) {
			this.examples.add(document, vector, [...labels]);
		}
	}
	finish() {
		for (const item of this.known.values()) {
			item.sum =
				item.sum && item.count >= 2 ? normalize(item.sum) : undefined;
			this.examples.indexLabel(item, this.known.size > 256);
		}
	}
}

interface Choice {
	value: string;
	score: number;
}

// A literal match can refer to an unrelated sense. Score the remainder
// against the description and its closest competing concepts.
const senses = new Map<string, Concept>();
for (const topic of topics) {
	if (topic.contextGroup) {
		for (const value of Object.values(topic.labels)) {
			senses.set(key(value), topic);
		}
	}
}

interface CandidateEvidence {
	property: "tags" | "type";
	value: string;
	score: number;
	status:
		| "candidate"
		| "weak"
		| "incidental"
		| "conflicting"
		| "selected"
		| "name"
		| "context"
		| "bundle"
		| "label";
	labelScore?: number;
	exampleScore?: number;
	contextScore?: number;
	rivalScore?: number;
	offset?: number;
}

/** A run lives in the worker until the final suggestion batch. Keep no note bodies. */
export class PropertyRanker {
	private tags?: Vocabulary;
	private frequency = new TopicFrequency();
	private type?: Vocabulary;
	private ready = false;
	private labels = new Map<string, Float32Array | undefined>();
	private phrases = new Map<string, Float32Array | undefined>();
	constructor(
		private encoder: TextEncoderModel,
		private options: PropertyOptions,
		private trace?: (evidence: CandidateEvidence) => void,
	) {
		if (options.tags) {
			this.tags = new Vocabulary(encoder, options.tags);
		}
		if (options.type) {
			this.type = new Vocabulary(encoder, options.type);
		}
	}

	add(note: PropertyNote) {
		const labeled =
			(this.tags && note.tags.length) || (this.type && note.type);
		if (!labeled && !this.tags?.open) {
			return;
		}
		const document = propertyDocument(note);
		if (this.tags?.open) {
			this.frequency.add(document);
		}
		if (!labeled) {
			return;
		}
		const vector = documentVector(this.encoder, document);
		this.tags?.observe(note.tags.filter(validTag), document, vector);
		if (note.type) {
			this.type?.observe([note.type], document, vector);
		}
	}

	private label(text: string, cache = this.labels) {
		if (!cache.has(text)) {
			// The vocabulary is fixed but the number of unique phrases is not.
			if (cache === this.phrases && cache.size >= 512) {
				cache.clear();
			}
			cache.set(text, this.encoder.encode(text, "label"));
		}
		return cache.get(text);
	}

	suggest(note: PropertyNote): PropertySuggestion {
		if (!this.ready) {
			this.tags?.finish();
			this.type?.finish();
			this.ready = true;
		}
		const result: PropertySuggestion = { path: note.doc.path, tags: [] };
		const type = note.type ? undefined : this.type;
		if (!this.tags && !type) {
			return { ...result, reason: "filled" };
		}
		const document = propertyDocument(note);
		if (!document.sections) {
			return { ...result, reason: "none" };
		}
		const vector = documentVector(this.encoder, document);
		if (!vector) {
			return { ...result, reason: "none" };
		}
		const title = " " + words(displayTitle(note.doc)) + " ";
		const evidence = topicEvidence(document);
		const open = this.tags?.open || type?.open;
		const terms = open
			? analyzeLanguage(
					note,
					this.options.language,
					this.options.supportedLanguages,
					!!this.tags?.open,
					document,
				)
			: undefined;
		if (this.tags) {
			const omit = new Set(note.tags.map(key));
			const purposes = new Set(
				terms?.types.flatMap((term) => roots(term.value)),
			);
			const phrases = terms?.phrases ?? [];
			result.tags = this.rankTags(
				this.tags,
				vector,
				title,
				terms?.tags ?? [],
				phrases.filter(
					({ value }) =>
						!roots(value).some((word) => purposes.has(word)),
				),
				omit,
				this.options.limit,
				evidence,
				this.tags.examples.evidence(
					this.tags.known,
					vector,
					document,
					evidence.query,
				),
			);
		}
		if (type) {
			result.type = this.rankType(
				type,
				vector,
				title,
				terms?.types ?? [],
				purposeSignals(document),
				type.examples.evidence(
					type.known,
					vector,
					document,
					evidence.query,
				),
			);
		}
		if (!result.tags.length && !result.type) {
			result.reason = terms && !terms.language ? "language" : "none";
		}
		return result;
	}

	/** Compare competing purposes. Examples may confirm a type but cannot
	 * establish it from topic similarity alone. */
	private rankType(
		vocabulary: Vocabulary,
		vector: Float32Array,
		title: string,
		terms: Term[],
		{ signals, hints, incidental }: ReturnType<typeof purposeSignals>,
		neighbors: ReturnType<Examples["evidence"]>,
	) {
		const cosine = (v?: Float32Array) => (v ? similarity(vector, v) : 0);
		const choices = new Map<string, Choice>();
		const offer = (value: string, score: number) => {
			const purpose = purposeOf(value);
			const id = purpose ?? key(value);
			const explicit = purpose
				? signals.has(purpose)
				: title.includes(" " + words(value) + " ");
			if (incidental.has(id) || (signals.size && !explicit)) {
				this.trace?.({
					property: "type",
					value,
					score,
					status: incidental.has(id) ? "incidental" : "conflicting",
				});
				return;
			}
			const strength = explicit
				? 0.8 + 0.2 * score
				: score + (hints.has(id) ? 0.08 : 0);
			this.trace?.({
				property: "type",
				value,
				score: strength,
				status: strength < 0.44 ? "weak" : "candidate",
			});
			const current = choices.get(id);
			if (!current || strength > current.score) {
				// Reuse a vault spelling when a dictionary translation has the same purpose.
				choices.set(id, {
					value: current?.value ?? value,
					score: strength,
				});
			}
		};
		for (const item of neighbors.items) {
			const literal = cosine(item.label);
			const support = neighbors.support(item);
			// Do not treat a lone example category as a trained classifier.
			const weight = neighbors.comparable ? 0.3 : 0;
			offer(
				item.value,
				0.88 * literal + weight * Math.max(0, support - literal),
			);
		}
		if (vocabulary.open) {
			for (const term of terms) {
				const name = Math.max(
					cosine(this.label(words(term.value))),
					term.source ? cosine(this.label(words(term.source))) : 0,
				);
				const description = cosine(this.label(term.hint));
				offer(
					term.value,
					0.7 * Math.max(name, description) +
						0.3 * Math.min(name, description),
				);
			}
		}
		const [best, second] = [...choices.values()].sort(
			(a, b) => b.score - a.score,
		);
		if (
			!best ||
			best.score < 0.44 ||
			(second && best.score - second.score < 0.06)
		) {
			return;
		}
		this.trace?.({
			property: "type",
			value: best.value,
			score: best.score,
			status: "selected",
		});
		return best.value;
	}

	/** Compare names and descriptions independently. Cosines are not probabilities. */
	private rankTags(
		vocabulary: Vocabulary,
		vector: Float32Array,
		title: string,
		terms: Term[],
		phrases: Phrase[],
		omit: Set<string>,
		limit: number,
		evidence: ReturnType<typeof topicEvidence>,
		neighbors: ReturnType<Examples["evidence"]>,
	): string[] {
		const choices = new Map<string, Choice>();
		const fileName = title.trim();
		const repeatedTitle = phrases.some(
			({ value }) => words(value) === fileName,
		);
		const cosine = (v?: Float32Array) => (v ? similarity(vector, v) : 0);
		const named = (label: string) =>
			label.length > 1 && title.includes(" " + label + " ");
		// If multiple names compete, a single body mention does not
		// distinguish the main subject from an incidental reference.
		let mentions: Map<string, number> | undefined;
		const nameStatus = (id: string) => {
			const { document } = evidence;
			if (!mentions) {
				mentions = new Map();
				for (const field of document.fields) {
					for (const token of key(field.text).split(" ")) {
						if (isName(vocabulary.known.get(token))) {
							mentions.set(token, (mentions.get(token) ?? 0) + 1);
						}
					}
				}
				for (const token of key(document.label).split(" ")) {
					if (isName(vocabulary.known.get(token))) {
						mentions.set(token, 2);
					}
				}
			}
			const count = mentions.get(id) ?? 0;
			return !count
				? "name"
				: count === 1 && mentions.size > 1
					? "incidental"
					: undefined;
		};
		const contexts = new Map<
			string,
			{ contextScore: number; rivalScore: number }
		>();
		const contextFor = (id: string, concept: Concept) => {
			const cached = contexts.get(id);
			if (cached) {
				return cached;
			}
			const mask = new Set(roots(id));
			const { document } = evidence;
			const clean = (text: string) =>
				text
					.split(" ")
					.filter((word) => !mask.has(inflectionKey(fold(word))))
					.join(" ");
			const context = documentVector(this.encoder, {
				...document,
				label: clean(document.label),
				fields: document.fields.map((field) => ({
					...field,
					text: clean(field.text),
				})),
			});
			const score = (topic: Concept) => {
				const hint = this.label(topic.hint);
				return context && hint ? similarity(context, hint) : 0;
			};
			const result = {
				contextScore: score(concept),
				rivalScore: Math.max(
					0,
					...topics
						.filter(
							(t) =>
								t !== concept &&
								t.contextGroup === concept.contextGroup,
						)
						.map(score),
				),
			};
			contexts.set(id, result);
			return result;
		};
		const offer = (value: string, score: number) => {
			const id = key(value);
			const known = vocabulary.known.get(id);
			const status =
				score < 0.31
					? "weak"
					: evidence.incidental(value)
						? "incidental"
						: isName(known)
							? nameStatus(id)
							: undefined;
			if (status) {
				this.trace?.({ property: "tags", value, score, status });
				return;
			}
			const concept = senses.get(id);
			if (concept) {
				const context = contextFor(id, concept);
				if (
					context.contextScore < 0.14 ||
					context.rivalScore - context.contextScore > 0.06
				) {
					this.trace?.({
						property: "tags",
						value,
						score,
						status: "context",
						...context,
					});
					return;
				}
			}
			// A generated multi-word tag should not be the file name with dashes.
			if (
				!vocabulary.known.has(id) &&
				(fileName.includes(" ") || !repeatedTitle) &&
				words(value) === fileName
			) {
				return;
			}
			if (
				!omit.has(id) &&
				validTag(value) &&
				score > (choices.get(id)?.score ?? 0)
			) {
				this.trace?.({
					property: "tags",
					value,
					score,
					status: "candidate",
					offset: evidence.support.get(roots(value)[0]!)?.offset,
				});
				choices.set(id, { value, score });
			}
		};
		let strongest = 0;
		let runnerUp = 0;
		let indirect: Choice | undefined;
		for (const item of neighbors.items) {
			const id = key(item.value);
			if (omit.has(id)) {
				continue;
			}
			const literal = cosine(item.label);
			const examples = neighbors.support(item);
			const inTitle = named(item.title);
			// Split each example's evidence between its tags. A repeated bundle
			// conveys less about any single tag than a set of focused examples.
			const weight = examples
				? item.support / Math.max(4, item.count)
				: 0;
			const minimum = item.short ? 0.28 : 0.18 - 0.08 * weight;
			const blended = (examples + literal) / 2;
			const score = examples
				? blended +
					weight * (Math.max(literal, examples) - blended + 0.04)
				: literal;
			this.trace?.({
				property: "tags",
				value: item.value,
				status: "label",
				score,
				labelScore: literal,
				exampleScore: examples,
			});
			// Only near duplicates can independently support a whole tag bundle.
			// Otherwise require a match to this particular label.
			const bundled =
				item.count >= 2 &&
				item.support * 2 <= item.count &&
				!isName(item);
			if (inTitle) {
				offer(item.value, Math.max(literal, score) + 0.2);
			} else if (
				bundled &&
				examples < 0.85 &&
				literal < 0.28 &&
				!roots(item.title).every((stem) => evidence.query.has(stem)) &&
				!evidence.corroborated.has(item.title)
			) {
				this.trace?.({
					property: "tags",
					value: item.value,
					score,
					status: "bundle",
				});
			} else if (literal >= minimum) {
				offer(item.value, score);
			}
			// A weak label can still be a synonym. Require several focused
			// examples and a clear lead over other topics. Never infer acronyms this way.
			if (examples > strongest) {
				runnerUp = strongest;
				strongest = examples;
				indirect =
					!item.short && literal < minimum && weight >= 0.75
						? { value: item.value, score }
						: undefined;
			} else {
				runnerUp = Math.max(runnerUp, examples);
			}
		}
		if (indirect && strongest - runnerUp >= 0.06) {
			offer(indirect.value, indirect.score);
		}
		if (vocabulary.open) {
			const titleRoots = new Set(roots(title));
			const bodyRoots = evidence.support;
			for (const term of terms) {
				const id = key(term.value);
				const source = words(term.source ?? term.value);
				if (
					term.source &&
					(omit.has(key(term.source)) ||
						evidence.incidental(term.source))
				) {
					continue;
				}
				const target = words(term.value);
				const literal = Math.max(
					cosine(this.label(target)),
					source === target ? 0 : cosine(this.label(source)),
				);
				const description = cosine(this.label(term.hint));
				// Prefer a literal spelling to its newly translated synonym.
				const name =
					vocabulary.known.get(id)?.value ??
					(term.source
						? vocabulary.known.get(key(term.source))?.value
						: undefined) ??
					term.value;
				const inTitle =
					named(source) ||
					named(target) ||
					titleRoots.has(inflectionKey(fold(source)));
				// For short notes an isolated semantic match often reflects
				// a single incidental word. Require lexical or contextual support.
				const sourceRoots = roots(source);
				const direct = sourceRoots.every((stem) => bodyRoots.has(stem));
				const repeated = sourceRoots.every(
					(stem) => (bodyRoots.get(stem)?.occurrences ?? 0) >= 2,
				);
				const best = Math.max(literal, description);
				if (evidence.corroborated.has(source)) {
					offer(name, Math.max(0.45, best));
				} else if (inTitle || direct) {
					const boost =
						inTitle && direct ? 0.18 : repeated ? 0.12 : 0;
					const penalty = inTitle
						? 0
						: this.frequency.penalty(sourceRoots);
					offer(name, best + boost - penalty);
				} else if (bodyRoots.size >= 6) {
					offer(
						name,
						0.65 * best +
							0.35 * Math.min(literal, description) -
							0.04,
					);
				}
			}
			// Do not offer a second spelling or an overlapping title phrase
			// when we already have a matching known value or dictionary term.
			const occupied = new Set(
				[...omit, ...choices.keys()].flatMap(roots),
			);
			for (const { value, form, inTitle } of phrases) {
				const id = key(value);
				const known =
					vocabulary.known.get(id) ?? vocabulary.known.get(fold(id));
				if (
					omit.has(id) ||
					roots(value).some((word) => occupied.has(word))
				) {
					continue;
				}
				// Score the attested form as well as the normalized label. Only
				// the latter can become a new tag.
				const score = Math.max(
					cosine(this.label(words(value), this.phrases)),
					form === value
						? 0
						: cosine(this.label(words(form), this.phrases)),
				);
				const penalty =
					inTitle || known ? 0 : this.frequency.penalty(roots(value));
				offer(
					known?.value ?? value,
					score - (inTitle ? 0.06 : 0.29) - penalty,
				);
				if (choices.has(key(known?.value ?? value))) {
					for (const word of roots(value)) {
						occupied.add(word);
					}
				}
			}
		}
		const sorted = [...choices.values()].sort((a, b) => b.score - a.score);
		// Keep close runners-up and independently strong matches on multi-topic notes.
		const first = sorted[0];
		if (!first) {
			return [];
		}
		const eligible = sorted.filter(
			(item) => item.score >= Math.min(first.score - 0.13, 0.44),
		);
		const pool = eligible
			.slice(0, Math.max(32, limit * 3))
			.map(({ value, score }) => ({
				value,
				score,
				topic: roots(value).join(" "),
				vector:
					vocabulary.known.get(key(value))?.label ??
					this.label(words(value), this.phrases),
				redundancy: 0,
			}));
		const selected: string[] = [];
		const seen = new Set([...omit].map((value) => roots(value).join(" ")));
		// Maximal marginal relevance. Update each candidate only against the
		// latest selection and retain its maximum redundancy.
		while (selected.length < limit && pool.length) {
			let best = -1;
			let maximum = -Infinity;
			for (const [i, item] of pool.entries()) {
				if (seen.has(item.topic)) {
					continue;
				}
				const score = item.score - 0.22 * item.redundancy;
				if (
					item.redundancy < 0.92 &&
					score > maximum &&
					score >= 0.26
				) {
					maximum = score;
					best = i;
				}
			}
			if (best < 0) {
				break;
			}
			const { value, topic, vector } = pool.splice(best, 1)[0]!;
			if (vector) {
				for (const other of pool) {
					if (other.vector) {
						other.redundancy = Math.max(
							other.redundancy,
							similarity(vector, other.vector),
						);
					}
				}
			}
			this.trace?.({
				property: "tags",
				value,
				score: maximum,
				status: "selected",
				offset: evidence.support.get(roots(value)[0]!)?.offset,
			});
			selected.push(value);
			seen.add(topic);
		}
		return selected;
	}
}
