import { displayTitle } from "../file-types";
import { comparePaths } from "../layout/model";
import {
	thresholds,
	usesModel,
	type AiSearchPreferences,
} from "../settings/ai-search";
import { fold, type SearchTerm } from "./engine-query";
import type { SearchHit, SemanticHit } from "./types";

const WINDOW = 20;
const RANK_OFFSET = 10;

export function allowSemantic(
	query: string,
	terms: SearchTerm[],
	text: readonly SearchHit[],
	options: AiSearchPreferences,
) {
	if (
		!usesModel(options) ||
		(options.aiSearchMode === "rerank" &&
			!text.some((hit) => hit.kind === "file")) ||
		!terms.length ||
		query.includes('"') ||
		terms.some((t) => t.literal) ||
		(options.aiSearchMode === "fallback" && text.length)
	) {
		return false;
	}
	if (!options.aiSearchPreferExact || !text.length) {
		return true;
	}
	const needle = fold(query.trim());
	return !text.some((hit) => fold(displayTitle(hit)) === needle);
}

/** Fuse ranks only after literal checks. Retain the original objects for verified excerpts. */
export function mergeHits(
	text: readonly SearchHit[],
	semantic: readonly SemanticHit[],
	options: AiSearchPreferences,
) {
	const mode = options.aiSearchMode;
	const reasons = new Map<SearchHit, SemanticHit>();
	const onlyModel = mode === "semantic" || mode === "fallback";
	if (!semantic.length) {
		return { hits: onlyModel ? [] : text, reasons };
	}
	const files = new Map(
		text.filter((h) => h.kind === "file").map((h) => [h.path, h]),
	);
	const model: SearchHit[] = [];
	for (const item of semantic) {
		if (!(item.similarity >= thresholds[options.aiSearchStrictness])) {
			continue;
		}
		const existing = files.get(item.path);
		if (!existing && mode === "rerank") {
			continue;
		}
		const hit: SearchHit = existing ?? {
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
	if (!model.length) {
		return { hits: text, reasons };
	}
	const w = options.aiSearchWeight / 100;
	const pinned = text.slice(0, options.aiSearchPreferExact ? 2 : 0);
	const score = new Map<SearchHit, number>();
	const head = text.slice(0, WINDOW);
	head.forEach((h, i) => score.set(h, (1 - w) / (RANK_OFFSET + i)));
	model.forEach((h, i) =>
		score.set(h, (score.get(h) ?? 0) + w / (RANK_OFFSET + i)),
	);
	const ranks = new Map(head.map((hit, i) => [hit, i]));
	const ranked = [...score.keys()]
		.filter((h) => !pinned.includes(h))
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
		...text.slice(WINDOW).filter((h) => !score.has(h)),
	];
	return { hits, reasons };
}
