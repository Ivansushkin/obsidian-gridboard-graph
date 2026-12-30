import { displayTitle } from "../file-types";
import { comparePaths } from "../layout/model";
import {
	thresholds,
	usesModel,
	type AiSearchPreferences,
} from "../settings/ai-search";
import { fold, type SearchTerm } from "./engine-query";
import type { SearchHit, SearchMatch, SemanticHit } from "./types";

const WINDOW = 20;
const RANK_OFFSET = 10;

export function allowSemantic(
	query: string,
	terms: SearchTerm[],
	options: AiSearchPreferences,
) {
	return (
		usesModel(options) &&
		terms.length > 0 &&
		!query.includes('"') &&
		!terms.some((term) => term.literal)
	);
}

/** Fuse ranks only after literal checks. Retain the original objects for verified excerpts. */
export function mergeHits(
	query: string,
	text: readonly SearchHit[],
	semantic: readonly SemanticHit[],
	options: AiSearchPreferences,
) {
	const reasons = new Map<SearchHit, SemanticHit>();
	const onlyModel = options.aiSearchMode === "semantic";
	if (!usesModel(options)) {
		return { hits: text, reasons };
	}
	const files = new Map(
		text.filter((h) => h.kind === "file").map((h) => [h.path, h]),
	);
	const model: SearchHit[] = [];
	for (const item of semantic) {
		if (!(item.similarity >= thresholds[options.aiSearchStrictness])) {
			continue;
		}
		const hit: SearchHit = files.get(item.path) ?? {
			kind: "file",
			path: item.path,
			partial: false,
			score: 0,
		};
		if (reasons.has(hit)) {
			continue;
		}
		files.set(item.path, hit);
		reasons.set(hit, item);
		model.push(hit);
		if (model.length === WINDOW) {
			break;
		}
	}
	if (onlyModel) {
		return { hits: model, reasons };
	}
	// A title match can be outside the scoring window, including in another folder.
	const pinned = new Set<SearchHit>();
	if (options.aiSearchPreferExact) {
		const needle = fold(query.trim());
		for (const hit of text) {
			if (fold(displayTitle(hit)) === needle) {
				pinned.add(hit);
			}
		}
	}
	if (!model.length) {
		return {
			hits: pinned.size
				? [...pinned, ...text.filter((hit) => !pinned.has(hit))]
				: text,
			reasons,
		};
	}
	const w = options.aiSearchWeight / 100;
	const score = new Map<SearchHit, number>();
	const head = text.slice(0, WINDOW);
	head.forEach((h, i) => score.set(h, (1 - w) / (RANK_OFFSET + i)));
	model.forEach((h, i) =>
		score.set(h, (score.get(h) ?? 0) + w / (RANK_OFFSET + i)),
	);
	const ranks = new Map(head.map((hit, i) => [hit, i]));
	const ranked = [...score.keys()]
		.filter((h) => !pinned.has(h))
		.sort(
			(a, b) =>
				score.get(b)! - score.get(a)! ||
				(ranks.get(a) ?? WINDOW) - (ranks.get(b) ?? WINDOW) ||
				comparePaths(a.path, b.path),
		);
	// A model candidate can also come from far down the text list.
	const hits = [
		...pinned,
		...ranked,
		...text.slice(WINDOW).filter((h) => !score.has(h) && !pinned.has(h)),
	];
	return { hits, reasons };
}

/** A partial heading often repeats the title without answering a multi-term query.
 * Keep literal ranges on identical passages and preserve every alternative. */
export function mergeExcerpts(
	query: string,
	matches: SearchMatch[],
	reason: SearchMatch,
) {
	const existing = matches.findIndex((m) => m.text === reason.text);
	const merged =
		existing < 0
			? [...matches, reason]
			: matches.map((m) =>
					m.text === reason.text
						? {
								...m,
								reason: reason.reason,
								semantic: reason.semantic,
							}
						: m,
				);
	const first = matches[0];
	if (
		first &&
		reason.text.trim() &&
		existing !== 0 &&
		(first.kind === "name" ||
			first.kind === "heading" ||
			first.kind === "path") &&
		/\S\s+\S/u.test(query) &&
		!fold(first.text).includes(fold(query.trim()))
	) {
		const [preferred] = merged.splice(
			existing < 0 ? merged.length - 1 : existing,
			1,
		);
		merged.unshift(preferred!);
	}
	return merged;
}
