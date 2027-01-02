import { VaultTagRanker } from "./property-tags";
import { propertyProfile } from "./property-profiles";
import { purposeOf, purposeSignals } from "./property-purpose";
import { fold, inflectionKey } from "../search/engine-query";
import { displayTitle } from "../file-types";
import { bodyId, Examples, type Known } from "./property-examples";
import { documentVector } from "./documents";
import { normalize, similarity, type TextEncoderModel } from "./encoder";
import {
	analyzeLanguage,
	propertyDocument,
	type Term,
} from "./property-language";
import {
	tagSlots,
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
	accepts(value: string) {
		return this.source.mode !== "only" || this.known.has(key(value));
	}
	private include(value: string, planning = false) {
		const id = key(value);
		let item = this.known.get(id);
		if (!item) {
			const title = words(value);
			item = {
				value,
				title,
				label: this.encoder.encode(title, "label"),
				count: 0,
			};
			if (!planning) {
				this.known.set(id, item);
			}
		}
		return item;
	}
	observe(
		value: string,
		path: string,
		id: string,
		vector: Float32Array | undefined,
		planning: boolean,
	) {
		const item = this.include(value, planning);
		if (!planning && vector) {
			this.examples.add(path, id, vector, item);
		}
	}
	finish() {
		for (const item of this.known.values()) {
			item.sum =
				item.sum && item.count >= 2 ? normalize(item.sum) : undefined;
		}
		this.examples.finish(this.known);
	}
}

interface Choice {
	value: string;
	score: number;
}

export interface CandidateEvidence {
	property: "tags" | "type";
	value: string;
	score: number;
	status:
		| "candidate"
		| "weak"
		| "incidental"
		| "conflicting"
		| "selected"
		| "label";
	labelScore?: number;
	exampleScore?: number;
	contextScore?: number;
	offset?: number;
}

/** A run lives in the worker until the final suggestion batch. Keep no note bodies. */
export class PropertyRanker {
	private tags?: VaultTagRanker;
	private type?: Vocabulary;
	private ready = false;
	private labels = new Map<string, Float32Array | undefined>();

	constructor(
		private encoder: TextEncoderModel,
		private options: PropertyOptions,
		private trace?: (evidence: CandidateEvidence) => void,
		profile = propertyProfile(encoder.adapter ?? "blink"),
	) {
		if (options.tags) {
			this.tags = new VaultTagRanker(
				encoder,
				options.tags,
				profile,
				trace,
			);
		}
		if (options.type) {
			this.type = new Vocabulary(encoder, options.type);
		}
	}

	/** BGE discovers the same inputs as the commit pass, without changing
	 * vocabulary, document frequencies, templates or examples. */
	private example(note: PropertyNote, refresh: boolean, planning: boolean) {
		const type =
			!refresh && note.type && this.type?.accepts(note.type)
				? note.type
				: undefined;
		if (!type && (!this.tags || (planning && !note.tags.length))) {
			return;
		}
		const document = propertyDocument(note);
		const id = bodyId(document);
		if (refresh) {
			this.tags?.refresh(note, document, id, planning);
			return;
		}
		const vector =
			type && document.sections
				? documentVector(this.encoder, document)
				: undefined;
		this.tags?.add(note, document, id, planning, vector);
		if (type) {
			this.type?.observe(type, document.path, id, vector, planning);
		}
	}
	planExamples(notes: PropertyNote[], refresh: boolean) {
		for (const note of notes) {
			this.example(note, refresh, true);
		}
	}
	add(note: PropertyNote) {
		this.example(note, false, false);
	}
	prepare() {
		return this.tags?.prepare() ?? [];
	}
	refresh(note: PropertyNote) {
		this.example(note, true, false);
	}
	private label(text: string) {
		if (!this.labels.has(text)) {
			const vector = this.encoder.encode(text, "label");
			if (vector) {
				this.labels.set(text, vector);
			}
		}
		return this.labels.get(text);
	}

	suggest(note: PropertyNote): PropertySuggestion {
		if (!this.ready) {
			this.tags?.finish();
			this.type?.finish();
			this.ready = true;
		}
		const result: PropertySuggestion = { path: note.doc.path, tags: [] };
		const type = note.type ? undefined : this.type;
		const slots = this.tags ? tagSlots(note.tags, this.options.limit) : 0;
		const tags = slots ? this.tags : undefined;
		if (!tags && !type) {
			return { ...result, reason: this.tags ? "limit" : "filled" };
		}
		const document = propertyDocument(note);
		if (!document.sections) {
			return { ...result, reason: "none" };
		}
		const vector = type
			? documentVector(this.encoder, document)
			: undefined;
		if (type && !vector) {
			return { ...result, reason: "none" };
		}
		const id = bodyId(document);

		const language = (doc: typeof document) =>
			analyzeLanguage(
				doc,
				this.options.language,
				this.options.supportedLanguages,
			);
		const terms = tags?.open || type?.open ? language(document) : undefined;
		const matches = tags
			?.rank(
				note,
				document,
				id,
				slots,
				(doc) =>
					doc === document
						? (terms?.phrases ?? [])
						: language(doc).phrases,
				vector,
			)
			?.slice(0, slots);
		if (!matches && !type) {
			return { ...result, reason: "none" };
		}
		if (matches) {
			for (const item of matches) {
				this.trace?.({
					property: "tags",
					status: "selected",
					value: item.value,
					score: item.score,
					offset: item.evidence.offset,
				});
			}
			result.tags = matches.map((item) => item.value);
			result.tagEvidence = matches.map((item) => item.evidence);
		}
		if (type && vector) {
			result.type = this.rankType(
				vector,
				" " + words(displayTitle(note.doc)) + " ",
				type.open ? (terms?.types ?? []) : [],
				purposeSignals(document),
				type.examples.evidence(
					type.known,
					vector,
					document.path,
					id,
					() =>
						new Set([
							...roots(document.label),
							...document.fields.flatMap((f) => roots(f.text)),
						]),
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
		vector: Float32Array,
		title: string,
		terms: Term[],
		{ signals, hints, incidental }: ReturnType<typeof purposeSignals>,
		neighbors: ReturnType<Examples["evidence"]>,
	) {
		const bge = this.encoder.adapter === "bge";
		const minimum = bge ? 0.56 : 0.44;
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
				status: strength < minimum ? "weak" : "candidate",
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
			const weight = neighbors.comparable ? (bge ? 0.75 : 0.3) : 0;
			offer(
				item.value,
				0.88 * literal + weight * Math.max(0, support - literal),
			);
		}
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
		const [best, second] = [...choices.values()].sort(
			(a, b) => b.score - a.score,
		);
		if (
			!best ||
			best.score < minimum ||
			(second && best.score - second.score < (bge ? 0.03 : 0.06))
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
}
