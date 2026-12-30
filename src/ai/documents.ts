import { displayTitle } from "../file-types";
import type { SearchDocument, SearchField } from "../search/types";
import { normalize, similarity, type TextEncoderModel } from "./encoder";

export const WINDOW_WORDS = 80;
export function isSemanticFile(path: string, isFile: boolean) {
	return isFile && path.toLowerCase().endsWith(".md");
}

type Anchor = { field: SearchField; offset: number };
type Passage = { text: string; anchor: Anchor };
/** Bound both word count and unbroken text. Preserve offsets into the original fields. */
export function* passages(
	doc: SearchDocument,
	width = WINDOW_WORDS,
	maxChars = 8192,
): Generator<Passage> {
	const prefix = Math.floor(maxChars / 8);
	const title = displayTitle(doc).slice(0, prefix);
	let heading: SearchField | undefined;
	let words: string[] = [];
	let anchors: Anchor[] = [];
	let length = 0;
	const budget = maxChars - 2 * prefix - 3;
	const chunk = (): Passage => ({
		text: [title, heading?.text.slice(0, prefix), ...words].join(" "),
		anchor: anchors[Math.floor(words.length / 2)]!,
	});
	const clear = () => {
		words = [];
		anchors = [];
		length = 0;
	};
	let body = false;
	for (const field of doc.fields) {
		if (field.kind === "heading") {
			if (words.length) {
				yield chunk();
				clear();
			}
			if (heading && !body) {
				yield {
					text: title + " " + heading.text.slice(0, budget),
					anchor: { field: heading, offset: 0 },
				};
			}
			heading = field;
			body = false;
		} else if (field.kind === "text") {
			for (const match of field.text.matchAll(/\S+/gu)) {
				body = true;
				const token = match[0];
				for (let start = 0; start < token.length;) {
					let end = Math.min(
						token.length,
						start + Math.max(1, Math.floor(budget / 2)),
					);
					if (
						end < token.length &&
						end > start + 1 &&
						/[\uD800-\uDBFF]/u.test(token[end - 1]!)
					) {
						end--;
					}
					const part = token.slice(start, end);
					if (
						words.length &&
						(words.length >= width ||
							length + part.length + 1 > budget)
					) {
						yield chunk();
						const keep =
							words.length >= width ? Math.floor(width / 5) : 0;
						words = keep ? words.slice(-keep) : [];
						anchors = keep ? anchors.slice(-keep) : [];
						length = words.reduce(
							(sum, w) => sum + w.length + 1,
							0,
						);
						if (length + part.length + 1 > budget) {
							clear();
						}
					}
					words.push(part);
					anchors.push({ field, offset: match.index + start });
					length += part.length + 1;
					start = end;
				}
			}
		}
	}
	if (words.length) {
		yield chunk();
	}
	if (heading && !body) {
		yield {
			text: title + " " + heading.text.slice(0, budget),
			anchor: { field: heading, offset: 0 },
		};
	}
}

/** Stream each window once and return the shared centroid to either consumer. */
function* encodeDocument(
	encoder: TextEncoderModel,
	doc: SearchDocument,
	width: number,
) {
	const sum = new Float32Array(encoder.dimensions);
	let count = 0;
	for (const part of passages(doc, width, encoder.maxPassageChars)) {
		const v = encoder.encode(part.text, "document");
		if (v) {
			if (v.length !== sum.length) {
				throw new Error("Invalid document embedding");
			}
			count++;
			for (let i = 0; i < sum.length; i++) {
				sum[i] = sum[i]! + v[i]!;
			}
		}
		yield v;
	}
	return count
		? normalize(sum)
		: encoder.encode(displayTitle(doc), "document");
}

export function documentVector(
	encoder: TextEncoderModel,
	doc: SearchDocument,
	width = WINDOW_WORDS,
	visit?: (v: Float32Array | undefined) => void,
) {
	const windows = encodeDocument(encoder, doc, width);
	let next = windows.next();
	while (!next.done) {
		visit?.(next.value);
		next = windows.next();
	}
	return next.value;
}

/** Yield at passage boundaries so a query can interrupt long background documents. */
export function* buildFeatures(
	encoder: TextEncoderModel,
	doc: SearchDocument,
	width = WINDOW_WORDS,
) {
	const windows = encodeDocument(encoder, doc, width);
	const dim = encoder.dimensions;
	let compact = new Int8Array(dim * 2);
	const scales: number[] = [];
	let next = windows.next();
	while (!next.done) {
		const v = next.value;
		const offset = scales.length * dim;
		if (offset >= compact.length) {
			const larger = new Int8Array(compact.length * 2);
			larger.set(compact);
			compact = larger;
		}
		let peak = 0;
		if (v) {
			for (const x of v) {
				peak = Math.max(peak, Math.abs(x));
			}
		}
		const scale = peak / 127;
		scales.push(scale);
		if (scale && v) {
			for (let j = 0; j < dim; j++) {
				compact[offset + j] = Math.round(v[j]! / scale);
			}
		}
		yield;
		next = windows.next();
	}
	const vector = next.value;
	return scales.length > 1
		? {
				vector,
				passages: compact.slice(0, scales.length * dim),
				scales: Float32Array.from(scales),
			}
		: { vector };
}
export function bestExcerpt(
	encoder: TextEncoderModel,
	doc: SearchDocument,
	query: string,
	passage?: number,
) {
	const target =
		passage === undefined ? encoder.encode(query, "query") : undefined;
	let best = 0;
	let anchor: Anchor | undefined;
	let i = 0;
	for (const part of passages(doc, WINDOW_WORDS, encoder.maxPassageChars)) {
		if (passage !== undefined) {
			if (i++ === passage) {
				anchor = part.anchor;
				break;
			}
			continue;
		}
		if (!target) {
			return;
		}
		const vector = encoder.encode(part.text, "document");
		const score = vector ? similarity(target, vector) : 0;
		if (score > best) {
			best = score;
			anchor = part.anchor;
		}
	}
	if (!anchor) {
		return;
	}
	const line = anchor.field.text;
	let start = Math.max(0, anchor.offset - 140);
	if (start > 0) {
		const next = line.indexOf(" ", start);
		if (next >= start && next < anchor.offset) {
			start = next + 1;
		}
	}
	return line.slice(start, start + 300).trim();
}
