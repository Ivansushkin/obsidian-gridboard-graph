import { displayTitle } from "../file-types";
import type { SearchDocument, SearchField } from "../search/types";
import { DIMENSIONS } from "./manifest";
import { normalize, similarity, type BlinkEncoder } from "./encoder";

export const WINDOW_WORDS = 80;
export function isSemanticFile(path: string, isFile: boolean) {
	return isFile && path.toLowerCase().endsWith(".md");
}

type Anchor = { field: SearchField; offset: number };
/** Keep a source line for each excerpt, never present the synthetic title prefix as a quote. */
function* passages(doc: SearchDocument, width: number, positions = false) {
	const title = displayTitle(doc);
	let heading = "";
	let words: string[] = [];
	let fields: Anchor[] | undefined = positions ? [] : undefined;
	function* flush(final: boolean) {
		// Words arrive one at a time, so at most one window can be full.
		if (words.length >= width || (final && words.length)) {
			yield {
				text: [title, heading, ...words.slice(0, width)].join(" "),
				anchor: fields?.[Math.floor(Math.min(width, words.length) / 2)],
			};
			const step =
				final && words.length <= width ? words.length : width * 0.8;
			words = words.slice(step);
			fields = fields?.slice(step);
		}
	}
	for (const field of doc.fields) {
		if (field.kind === "heading") {
			yield* flush(true);
			heading = field.text;
		} else if (field.kind === "text") {
			for (const match of field.text.matchAll(/\S+/gu)) {
				words.push(match[0]);
				fields?.push({ field, offset: match.index });
				if (words.length > width) {
					yield* flush(false);
				}
			}
		}
	}
	yield* flush(true);
}

export function documentVector(
	encoder: BlinkEncoder,
	doc: SearchDocument,
	width = WINDOW_WORDS,
) {
	const sum = new Float32Array(DIMENSIONS);
	let any = false;
	for (const chunk of passages(doc, width)) {
		const v = encoder.encode(chunk.text);
		if (!v) {
			continue;
		}
		any = true;
		for (let i = 0; i < sum.length; i++) {
			sum[i] = sum[i]! + v[i]!;
		}
	}
	return any
		? normalize(sum)
		: encoder.encode(
				[
					displayTitle(doc),
					...doc.fields
						.filter((f) => f.kind === "heading")
						.map((f) => f.text),
				].join(" "),
			);
}

export function bestExcerpt(
	encoder: BlinkEncoder,
	doc: SearchDocument,
	query: string,
) {
	const target = encoder.encode(query);
	if (!target) {
		return;
	}
	let best = 0;
	let anchor: Anchor | undefined;
	for (const part of passages(doc, WINDOW_WORDS, true)) {
		const vector = encoder.encode(part.text);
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
