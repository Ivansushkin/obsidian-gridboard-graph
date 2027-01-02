import type { SearchDocument, SearchMatch, ExcerptSpan } from "../search/types";
import { matchFocus } from "../search/types";
import { inflectionKey, parseQuery, tokenize } from "../search/engine-query";
import { similarity, type TextEncoderModel } from "./encoder";

const stop = new Set(
	"на от по и в к с как при где куда чем у для когда о а из во об это после почему какой какие какая сколько что нужно ли кто каком the a an in on do does how is of for what where when who to at can which my are i was from it has did and".split(
		" ",
	),
);
const LIMIT = 12;
export const EXCERPT_LENGTH = 240;
interface Sentence {
	text: string;
	offset: number;
	section: number;
	/** Absolute start shared by overlapping pieces of one oversized sentence. */
	origin?: number;
}

/** Preserve every occurrence. Joining the selected span is left to the source with the original line endings. */
export function* sentences(doc: SearchDocument): Generator<Sentence> {
	let section = 0;
	let inline: number | undefined;
	for (const field of doc.fields) {
		if (field.kind !== "text" || field.offset === undefined) {
			// extractFields emits inline tags/links before their containing text line.
			if (
				(field.kind === "tag" || field.kind === "link") &&
				field.offset !== undefined
			) {
				inline ??= field.offset;
			} else {
				section++;
				inline = undefined;
			}
			continue;
		}
		if (inline !== undefined && inline < field.offset) {
			section++;
		}
		inline = undefined;
		let cursor = 0;
		for (const raw of field.text.split(
			/(?<=[.!?。！？])(?:\s+|(?=[А-ЯЁA-Z]))|\n+/u,
		)) {
			const at = field.text.indexOf(raw, cursor);
			cursor = at + raw.length;
			// Score the visible head and tail independently, with overlap across cuts.
			for (let from = at; from < cursor;) {
				let end = Math.min(cursor, from + EXCERPT_LENGTH);
				if (end < cursor) {
					const space =
						from + field.text.slice(from, end + 1).lastIndexOf(" ");
					if (space > from + EXCERPT_LENGTH / 2) {
						end = space;
					} else if (
						/[\uDC00-\uDFFF]/u.test(field.text.charAt(end))
					) {
						end--;
					}
				}
				const piece = field.text.slice(from, end);
				const text = piece.trim();
				if (text) {
					yield {
						text,
						section,
						origin:
							raw.length >= EXCERPT_LENGTH
								? field.offset + at
								: undefined,
						offset: field.offset + from + piece.indexOf(text),
					};
				}
				if (end === cursor) {
					break;
				}
				from = end - EXCERPT_LENGTH / 4;
				const space = from + field.text.slice(from, end).indexOf(" ");
				if (space >= from) {
					from = space + 1;
				} else if (/[\uDC00-\uDFFF]/u.test(field.text.charAt(from))) {
					from++;
				}
			}
		}
	}
}

/** Lexical ordering limits expensive model calls even for long, repetitive notes. */
function lexicalFit(text: string, roots: string[]) {
	const words = tokenize(text).map(inflectionKey);
	let previous = -1,
		found = 0,
		proximity = 0,
		ordered = 0,
		adjacent = 0;
	for (const root of roots) {
		const pos = words.indexOf(root);
		if (pos < 0) {
			continue;
		}
		if (previous >= 0) {
			const distance = Math.abs(pos - previous);
			if (distance <= 6) {
				proximity += 1 / distance;
			}
			if (pos > previous) {
				ordered++;
			}
			if (pos === previous + 1) {
				adjacent++;
			}
		}
		previous = pos;
		found++;
	}
	return {
		coverage: found / roots.length,
		order:
			(0.4 * proximity + 0.4 * ordered + 0.2 * adjacent) /
			Math.max(1, roots.length - 1),
	};
}

function bounds(parts: Sentence[], index: number, point?: number): ExcerptSpan {
	const current = parts[index]!;
	const focus = current.offset;
	const next = parts[index + 1];
	const previous = parts[index - 1];
	const end = focus + current.text.length;
	if (current.origin !== undefined) {
		return {
			from: focus,
			focus:
				point !== undefined && point >= focus && point < end
					? point
					: focus,
			to: end,
		};
	}
	if (
		next?.section !== current.section &&
		previous?.section === current.section &&
		end - previous.offset <= 120
	) {
		return { from: previous.offset, focus, to: end };
	}
	let to = focus;
	for (let i = index; i < parts.length; i++) {
		const part = parts[i]!;
		if (
			part.section !== current.section ||
			part.offset >= focus + EXCERPT_LENGTH ||
			part.offset < to
		) {
			break;
		}
		const room = focus + EXCERPT_LENGTH - part.offset;
		if (part.text.length > room) {
			const fitsWord = /\s/u.test(part.text.charAt(room));
			const slice = part.text.slice(0, room);
			const prefix = (
				fitsWord ? slice : slice.replace(/\s+\S*$/u, "")
			).trimEnd();
			if (i === index || fitsWord || prefix.length < room) {
				to = part.offset + prefix.length;
				if (/[\uDC00-\uDFFF]/u.test(part.text.charAt(prefix.length))) {
					to--;
				}
			}
			break;
		}
		to = part.offset + part.text.length;
	}
	return { from: focus, focus, to };
}

/** Keep a text-only hint only when all occurrences point to one place. */
function anchorPoint(parts: Sentence[], anchor?: SearchMatch | string) {
	if (!anchor) {
		return;
	}
	if (typeof anchor !== "string") {
		if (anchor.kind !== "text") {
			return;
		}
		if (anchor.offset !== undefined) {
			return matchFocus(anchor, anchor.offset);
		}
		anchor = anchor.text;
	}
	if (!anchor) {
		return;
	}
	let point: number | undefined;
	for (const part of parts) {
		const at = part.text.indexOf(anchor);
		if (at < 0) {
			continue;
		}
		const offset = part.offset + at;
		if (
			(point !== undefined && point !== offset) ||
			part.text.lastIndexOf(anchor) !== at
		) {
			return;
		}
		point = offset;
	}
	return point;
}

/** Select one sentence, then supply context from the same section without embedding pairs. */
export function selectSearchExcerpt(
	encoder: TextEncoderModel,
	doc: SearchDocument,
	query: string,
	anchor?: SearchMatch | string,
): ExcerptSpan | undefined {
	return prepareExcerpt(Array.from(sentences(doc)), query, anchor)(encoder);
}

/** Keep original occurrences and reuse the lexical shortlist across encoder passes. */
export function prepareExcerpt(
	parts: Sentence[],
	query: string,
	anchor?: SearchMatch | string,
) {
	const terms = parseQuery(query);
	const meaningful = terms.filter((t) => !stop.has(t.text));
	const roots = [
		...new Set((meaningful.length ? meaningful : terms).map((t) => t.stem)),
	];
	if (!roots.length) {
		return () => undefined;
	}
	const point = anchorPoint(parts, anchor);
	const center =
		point === undefined
			? -1
			: parts.findIndex(
					(p) =>
						point >= p.offset && point < p.offset + p.text.length,
				);
	const reference = parts[center];
	const distance = (index: number) => Math.abs(index - Math.max(0, center));
	const proximity = (index: number) =>
		distance(index) +
		(parts[index]!.section === reference?.section ? 0 : parts.length);
	// Identical texts have equal scores. Keep the nearest occurrence in the selected section.
	const nearest = new Map<string, number>();
	for (const [index, part] of parts.entries()) {
		const prior = nearest.get(part.text);
		if (prior === undefined || proximity(index) < proximity(prior)) {
			nearest.set(part.text, index);
		}
	}
	const candidates = Array.from(nearest, ([text, index]) => ({
		index,
		distance: distance(index),
		...lexicalFit(text, roots),
	}));
	if (candidates.length > LIMIT) {
		// Reserve at most two distinct inputs. The lexical sorter fills any unused slots.
		let neighbor = -1;
		for (const { index } of candidates) {
			if (
				index !== center &&
				parts[index]!.section === reference?.section &&
				(neighbor < 0 ||
					distance(index) < distance(neighbor) ||
					(distance(index) === distance(neighbor) &&
						index > neighbor))
			) {
				neighbor = index;
			}
		}
		const reserved = (i: number) => Number(i === center || i === neighbor);
		candidates.sort(
			(a, b) =>
				reserved(b.index) - reserved(a.index) ||
				b.coverage - a.coverage ||
				b.order - a.order ||
				a.distance - b.distance,
		);
		candidates.length = LIMIT;
	}
	// A passage midpoint is useful for shortlisting, but not proof that its last words answer the query.
	const exact =
		typeof anchor === "object" && anchor.semantic ? undefined : point;
	const prefer = (index: number, best: number) => {
		if (
			exact !== undefined &&
			reference?.origin !== undefined &&
			(index === center || best === center) &&
			parts[index]!.origin === parts[best]?.origin
		) {
			return index === center;
		}
		return index < best;
	};
	return (encoder: TextEncoderModel) => {
		const target = encoder.encode(query, "query");
		if (!target) {
			return;
		}
		let best = -1,
			score = -Infinity;
		for (const { index, coverage } of candidates) {
			const vector = encoder.encode(parts[index]!.text, "document");
			if (!vector) {
				continue;
			}
			const value = 0.7 * similarity(target, vector) + 0.3 * coverage;
			if (value > score || (value === score && prefer(index, best))) {
				best = index;
				score = value;
			}
		}
		return best < 0 ? undefined : bounds(parts, best, exact);
	};
}
