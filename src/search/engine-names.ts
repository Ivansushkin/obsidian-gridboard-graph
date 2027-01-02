import { displayTitle } from "../file-types";
import { comparePaths } from "../layout/model";
import type {
	SearchDocument,
	SearchField,
	SearchHit,
	SearchMatch,
	SearchTarget,
	VerifiedResult,
} from "./types";
import {
	EXACT,
	fieldWeight,
	fold,
	visitMatches,
	type SearchTerm,
} from "./engine-query";

/** Keep equal scores stable through both index updates and immediate filename results. */
export function compareHits(a: SearchHit, b: SearchHit): number {
	return (
		Number(a.partial) - Number(b.partial) ||
		b.score - a.score ||
		comparePaths(a.path, b.path)
	);
}

/** Combine independent field matches without counting an occurrence more than once. */
export function rankTargets(
	terms: readonly SearchTerm[],
	targets: Iterable<SearchTarget>,
	content?: ReadonlyMap<string, number[]>,
	proximity?: (path: string) => number,
): SearchHit[] {
	if (!terms.length) {
		return [];
	}
	const hits: SearchHit[] = [];
	const phrase = terms.map((t) => t.text).join(" ");
	for (const target of targets) {
		const hit = rankTarget(
			target,
			terms,
			phrase,
			content?.get(target.path),
		);
		if (hit) {
			if (proximity && !hit.partial && content?.has(hit.path)) {
				hit.score += proximity(hit.path);
			}
			hits.push(hit);
		}
	}
	return hits.sort(compareHits);
}

function rankTarget(
	target: SearchTarget,
	terms: readonly SearchTerm[],
	phrase: string,
	scores?: readonly number[],
	verified = false,
): SearchHit | undefined {
	const path = fold(target.path);
	const label = fold(displayTitle(target));
	let needsVerification = false;
	let meaningful = false;
	let covered = 0,
		exact = 0,
		weight = 0;

	for (const [i, term] of terms.entries()) {
		let best = scores?.[i] ?? 0;
		if (!verified) {
			const filename = visitMatches(label, term, true);
			const location =
				filename === EXACT ? 0 : visitMatches(path, term, true);
			const identity = Math.max(
				filename ? filename * 100 + fieldWeight.name : 0,
				location ? location * 100 + fieldWeight.path : 0,
			);
			if (term.literal && best > identity) {
				needsVerification = true;
			}
			best = Math.max(identity, best);
		}
		if (best) {
			covered++;
			// An isolated typo or a common connector cannot justify a partial result.
			meaningful ||=
				term.quoted ||
				(best >= 150 &&
					!/^(?:в|и|с|из|на|для|по|от|к|о|у|a|an|in|to|of|the|and|for)$/u.test(
						term.text,
					));
			exact += Number(best >= EXACT * 100);
			weight += best;
		} else if (term.quoted) {
			return undefined;
		}
	}
	if (!covered) {
		return undefined;
	}
	const partial = covered < terms.length;
	if (partial && !meaningful) {
		return undefined;
	}
	const titleBoost =
		label === phrase || path === phrase
			? 50
			: label.includes(phrase)
				? 15
				: 0;
	// Coverage and precision precede the field and relevance tie-breakers.
	const score = covered * 1000 + exact * 500 + weight / covered + titleBoost;
	const hit: SearchHit = {
		kind: target.kind,
		path: target.path,
		label: target.label,
		partial,
		score,
	};
	if (needsVerification) {
		hit.needsVerification = true;
	}
	return hit;
}

type Span = { start: number; end: number; term: number; precision: number };
type Excerpt = { match: SearchMatch; score: number };

/** Score each excerpt on its own evidence, retaining offsets and merging overlaps. */
function excerpts(field: SearchField, spans: Span[]): Excerpt[] {
	// Only the index needs the complete list of aliases or tags.
	if (field.values) {
		field = { ...field };
		delete field.values;
	}
	const identity = field.kind === "name" || field.kind === "path";
	spans.sort((a, b) => a.start - b.start);
	const matches: Excerpt[] = [];
	let i = 0;
	while (i < spans.length) {
		const first = spans[i]!;
		const from = identity ? 0 : Math.max(0, first.start - 48);
		const ranges: SearchMatch["ranges"] = [];
		let end = first.start;
		let best = 0;
		let multiple = false;
		while (
			i < spans.length &&
			(identity ||
				spans[i]!.start - first.start < 100 ||
				spans[i]!.start < end)
		) {
			const span = spans[i++]!;
			multiple ||= span.term !== first.term;
			best = Math.max(best, span.precision);
			const last = ranges.at(-1);
			end = Math.max(end, span.end);
			if (last && span.start - from < last[1]) {
				last[1] = end - from;
			} else {
				ranges.push([span.start - from, end - from]);
			}
		}
		// Supply two lines even when the match starts at the left edge.
		const until = identity
			? field.text.length
			: Math.min(
					Math.max(end + 64, from + 144),
					spans[i]?.start ?? Infinity,
				);
		matches.push({
			match: {
				...field,
				text: field.text.slice(from, until),
				offset:
					field.offset === undefined
						? undefined
						: field.offset + from,
				ranges,
			},
			score: best * 100 + fieldWeight[field.kind] + (multiple ? 8 : 0),
		});
	}
	return matches;
}

/** Resolve ranges only when requested. Quoted phrases must occur within one field. */
export function searchMatches(
	terms: readonly SearchTerm[],
	doc: SearchDocument,
	scores: number[] = [],
): SearchMatch[] {
	const label = displayTitle(doc);
	const fields: SearchField[] = [
		{ kind: "name", text: label },
		{ kind: "path", text: doc.path },
		...doc.fields,
	];
	const entries: Excerpt[] = [];
	const seen = new Set<string>();
	for (const field of fields) {
		const text = fold(field.text);
		const spans: Span[] = [];
		const identity = field.kind === "name" || field.kind === "path";
		for (const [i, term] of terms.entries()) {
			visitMatches(
				text,
				term,
				identity,
				(start, end, precision) => {
					scores[i] = Math.max(
						scores[i] ?? 0,
						precision * 100 + fieldWeight[field.kind],
					);
					if (field.kind === "path") {
						const at = doc.path.lastIndexOf("/") + 1;
						if (
							doc.path.startsWith(label, at) &&
							start >= at &&
							end <= at + label.length
						) {
							return;
						}
					}
					if (field.offset !== undefined) {
						const key = `${field.offset + start}/${field.offset + end}`;
						if (seen.has(key)) {
							return;
						}
						seen.add(key);
					}
					spans.push({ start, end, term: i, precision });
				},
				field.kind === "alias" || field.kind === "tag",
			);
		}
		if (!spans.length) {
			continue;
		}
		for (const entry of excerpts(field, spans)) {
			entries.push(entry);
		}
	}
	if (terms.some((term, i) => term.quoted && !scores[i])) {
		return [];
	}
	return entries
		.sort((a, b) => b.score - a.score)
		.map((entry) => entry.match);
}

export function nameDetails(
	terms: readonly SearchTerm[],
	target: SearchTarget,
): SearchMatch[] {
	return searchMatches(terms, { ...target, fields: [] });
}

/** Re-evaluate the whole query before excerpt clipping or deduplication can hide a term. */
export function verifyDocument(
	terms: readonly SearchTerm[],
	doc: SearchDocument,
): VerifiedResult | undefined {
	const scores: number[] = [];
	const matches = searchMatches(terms, doc, scores);
	if (!matches.length) {
		return undefined;
	}
	const hit = rankTarget(
		doc,
		terms,
		terms.map((t) => t.text).join(" "),
		scores,
		true,
	);
	return hit ? { hit, matches } : undefined;
}
