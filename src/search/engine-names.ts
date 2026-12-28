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

type Range = [number, number];

/** Collapse overlaps from multiple matching rules into a single highlight. */
function mergeRanges(ranges: Range[]): Range[] {
	const merged: Range[] = [];
	for (const pair of ranges.sort((a, b) => a[0] - b[0])) {
		const last = merged.at(-1);
		if (last && pair[0] < last[1]) {
			last[1] = Math.max(last[1], pair[1]);
		} else {
			merged.push(pair);
		}
	}
	return merged;
}

/** Keep all highlighted terms together where possible, and retain source offsets. */
function excerpts(field: SearchField, spans: Range[]): SearchMatch[] {
	if (field.kind === "name" || field.kind === "path") {
		return [{ ...field, ranges: spans }];
	}
	const matches: SearchMatch[] = [];
	let i = 0;
	while (i < spans.length) {
		const start = spans[i]![0];
		const from = Math.max(0, start - 48);
		const ranges: Range[] = [];
		let end = start;
		while (i < spans.length && spans[i]![0] - start < 100) {
			const [a, b] = spans[i++]!;
			ranges.push([a - from, b - from]);
			end = b;
		}
		// Supply two lines even when the match starts at the left edge.
		const until = Math.max(end + 64, from + 144);
		matches.push({
			...field,
			text: field.text.slice(
				from,
				Math.min(until, spans[i]?.[0] ?? Infinity),
			),
			offset:
				field.offset === undefined ? undefined : field.offset + from,
			ranges,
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
	const entries: { match: SearchMatch; score: number }[] = [];
	const seen = new Set<string>();
	for (const field of fields) {
		const text = fold(field.text);
		const spans: Range[] = [];
		let best = 0;
		const identity = field.kind === "name" || field.kind === "path";
		for (const [i, term] of terms.entries()) {
			visitMatches(text, term, identity, (start, end, precision) => {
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
				best = Math.max(best, precision);
				spans.push([start, end]);
			});
		}
		if (!spans.length) {
			continue;
		}
		for (const match of excerpts(field, mergeRanges(spans))) {
			if (
				match.kind === "property" &&
				match.label &&
				match.text.startsWith(match.label + ":")
			) {
				match.label = undefined;
			}
			entries.push({
				match,
				score: best * 100 + fieldWeight[field.kind],
			});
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
