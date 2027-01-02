import { displayTitle } from "../file-types";
import { comparePaths } from "../layout/model";
import { searchProfiles, type ModelKey } from "../ai/manifest";
import { usesModel, type AiSearchPreferences } from "../settings/ai-search";
import {
	fold,
	parseQuery,
	isSearchQuestion,
	type SearchTerm,
} from "./engine-query";
import type { SemanticClient } from "../ai/client";
import type { SearchClient } from "./client";
import type {
	SearchDocument,
	ExcerptSpan,
	SearchHit,
	SearchMatch,
	SemanticHit,
} from "./types";

const WINDOW = 20;
const RANK_OFFSET = 10;

export function allowSemantic(
	query: string,
	terms: SearchTerm[],
	options: AiSearchPreferences,
	model: ModelKey = "blink",
) {
	return (
		usesModel(options, model) &&
		terms.length > 0 &&
		!query.includes('"') &&
		!terms.some((term) => term.literal)
	);
}

/** Give Blink more weight when a question has a clear semantic winner. */
function hybridWeight(
	query: string,
	text: readonly SearchHit[],
	accepted: readonly SemanticHit[],
	profile: typeof searchProfiles.blink,
) {
	if (!isSearchQuestion(query)) {
		return profile.weight;
	}
	const first = accepted[0];
	const second = accepted[1]?.similarity ?? profile.minimum;
	const agreed = accepted
		.slice(0, 2)
		.some((item) => item.path === text[0]?.path);
	return first && !agreed && first.similarity >= second + 0.08
		? profile.confident
		: profile.question;
}

/** Represent a model-only result until the source passage is verified. */
export function semanticHit(path: string): SearchHit {
	return { kind: "file", path, partial: false, score: 0 };
}

/** Fuse Blink and text ranks. Retain the original objects for verified excerpts. */
export function mergeHits(
	query: string,
	text: readonly SearchHit[],
	semantic: readonly SemanticHit[],
	options: AiSearchPreferences,
	allowed?: ReadonlySet<string> | null,
	profile = searchProfiles.blink,
) {
	const reasons = new Map<SearchHit, SemanticHit>();
	const onlyModel = options.aiSearchMode === "semantic";
	if (!usesModel(options, "blink")) {
		return { hits: text, reasons };
	}
	const files = new Map(
		text.filter((h) => h.kind === "file").map((h) => [h.path, h]),
	);
	const model: SearchHit[] = [];
	for (const item of semantic) {
		if (!(item.similarity >= profile.minimum)) {
			continue;
		}
		const hit = files.get(item.path) ?? semanticHit(item.path);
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
	const ranked = onlyModel
		? model
		: rankHybrid(
				query,
				text,
				model,
				options.aiSearchPreferExact,
				hybridWeight(query, text, [...reasons.values()], profile),
			);
	const hits = allowed
		? ranked.filter((hit) => allowed.has(hit.path))
		: ranked;

	// Lower scores fill unused slots without voting in the main ranking.
	const tail: SearchHit[] = [];
	for (const item of semantic) {
		if (reasons.size === WINDOW) {
			break;
		}
		if (
			!(
				item.similarity >= profile.candidate &&
				item.similarity < profile.minimum
			) ||
			(allowed && !allowed.has(item.path))
		) {
			continue;
		}
		const existing = files.get(item.path);
		if (existing && (!onlyModel || reasons.has(existing))) {
			continue;
		}
		const hit = semanticHit(item.path);
		files.set(item.path, hit);
		reasons.set(hit, item);
		tail.push(hit);
	}
	return { hits: tail.length ? [...hits, ...tail] : hits, reasons };
}

/** Combine strong Blink matches with the text list before filtering exact numbers. */
function rankHybrid(
	query: string,
	text: readonly SearchHit[],
	model: readonly SearchHit[],
	preferExact: boolean,
	w: number,
) {
	// A title match can be outside the scoring window, including in another folder.
	const pinned = new Set<SearchHit>();
	if (preferExact) {
		const needle = fold(query.trim());
		for (const hit of text) {
			if (fold(displayTitle(hit)) === needle) {
				pinned.add(hit);
			}
		}
	}
	// Promote one explicit owner in the final order, never the entire tag group.
	// An exact title already owns the first position, even outside the window.
	const promote = (hits: readonly SearchHit[]) => {
		if (!preferExact || pinned.size) {
			return hits;
		}
		const first = hits.findIndex((hit) => hit.exactField);
		return first > 0
			? [hits[first]!, ...hits.slice(0, first), ...hits.slice(first + 1)]
			: hits;
	};
	if (!model.length) {
		return pinned.size
			? [...pinned, ...text.filter((hit) => !pinned.has(hit))]
			: promote(text);
	}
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
	return promote(hits);
}

/** A missing address is recoverable only for a unique verbatim occurrence in this revision. */
export function locateExcerpt(match: SearchMatch, source: string) {
	if (match.kind !== "text" || !match.text.trim()) {
		return;
	}
	const offset = match.offset ?? source.indexOf(match.text);
	const focus = match.focusOffset ?? offset;
	if (
		!Number.isInteger(offset) ||
		offset < 0 ||
		!source.startsWith(match.text, offset) ||
		(match.offset === undefined &&
			source.indexOf(match.text, offset + 1) >= 0) ||
		!Number.isInteger(focus) ||
		focus < offset ||
		focus >= offset + match.text.length
	) {
		return;
	}
	return { ...match, offset };
}

/** A partial heading often repeats the title without answering a multi-term query.
 * Keep literal ranges on identical passages and preserve every alternative. */
export function mergeExcerpts(
	query: string,
	matches: SearchMatch[],
	reason: SearchMatch,
) {
	const existing = matches.findIndex(
		(m) =>
			reason.offset !== undefined &&
			Number.isInteger(reason.offset) &&
			reason.offset >= 0 &&
			m.offset === reason.offset &&
			m.kind === reason.kind &&
			m.text === reason.text,
	);
	const merged = [...matches];
	if (existing < 0) {
		merged.push(reason);
	} else {
		merged[existing] = {
			...matches[existing]!,
			reason: reason.reason,
			semantic: reason.semantic,
			focusOffset: reason.focusOffset ?? matches[existing]!.focusOffset,
		};
	}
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

export const EXCERPT_WINDOW = 8;
const protectedFields = new Set([
	"tag",
	"alias",
	"property",
	"path",
	"canvas",
	"link",
]);

/** Exact titles and metadata already explain why the file matched. */
export function canRefineExcerpt(
	query: string,
	terms: readonly SearchTerm[],
	hit: SearchHit,
	first?: SearchMatch,
) {
	return (
		terms.length > 1 &&
		hit.kind === "file" &&
		hit.path.toLowerCase().endsWith(".md") &&
		fold(query.trim()) !== fold(displayTitle(hit)) &&
		(!first || !protectedFields.has(first.kind) || isSearchQuestion(query))
	);
}

/** Project existing literal highlights onto the exact source slice, never fabricated whitespace. */
export function promoteExcerpt(
	matches: SearchMatch[],
	span: ExcerptSpan,
	body: string,
	semantic: boolean,
): SearchMatch[] {
	const { from, to, focus } = span;
	if (from < 0 || to > body.length || focus < from || focus >= to) {
		return matches;
	}
	const text = body.slice(from, to);
	const ranges: SearchMatch["ranges"] = [];
	let label: string | undefined;
	for (const m of matches) {
		if (
			m.offset === undefined ||
			m.offset >= to ||
			m.offset + m.text.length <= from ||
			!body.startsWith(m.text, m.offset)
		) {
			continue;
		}
		if (m.kind === "text") {
			label ??= m.label;
		}
		for (const [x, y] of m.ranges) {
			const a = m.offset + x,
				b = m.offset + y;
			if (a >= from && b <= to) {
				ranges.push([a - from, b - from]);
			}
		}
	}
	ranges.sort((a, b) => a[0] - b[0]);
	const merged: SearchMatch["ranges"] = [];
	for (const range of ranges) {
		const last = merged.at(-1);
		if (last && range[0] < last[1]) {
			last[1] = Math.max(last[1], range[1]);
		} else {
			merged.push(range);
		}
	}
	const preferred: SearchMatch = {
		kind: "text",
		text,
		label,
		offset: from,
		focusOffset: focus,
		semantic,
		ranges: merged,
	};
	return [
		preferred,
		...matches.filter((m) => {
			if (
				m.kind !== "text" ||
				(m.offset !== from && m.offset !== focus)
			) {
				return true;
			}
			// A refinement can add trailing context to the same semantic occurrence.
			const rest = text.slice(m.offset - from);
			return m.text !== rest && !(m.semantic && rest.startsWith(m.text));
		}),
	];
}

/** Use the same verified source positions in the live search and offline evaluation. */
export function prepareHybridExcerpt(
	query: string,
	terms: readonly SearchTerm[],
	hit: SearchHit,
	text: SearchMatch[],
	item: SemanticHit | undefined,
	passage: SearchMatch | undefined,
	sourceText: string,
) {
	const semantic =
		passage?.kind === "text" ? locateExcerpt(passage, sourceText) : passage;
	const matches = item
		? mergeExcerpts(
				query,
				text,
				semantic ?? {
					kind: "text",
					semantic: true,
					text: "",
					ranges: [],
				},
			)
		: text;
	const refine =
		(!item || !!semantic) &&
		canRefineExcerpt(query, terms, hit, matches[0]);
	return { matches, semantic, anchor: semantic ?? matches[0], refine };
}

/** Resolve details lazily for one revision. A failed model request must not hide a text match. */
export async function hybridMatches({
	query,
	hit,
	item,
	hasTextHit,
	current,
	doc,
	sourceText,
	client,
	ai,
}: {
	query: string;
	hit: SearchHit;
	item?: SemanticHit;
	hasTextHit: boolean;
	current: () => boolean;
	doc: SearchDocument;
	sourceText: string;
	client: Pick<SearchClient, "details">;
	ai: Pick<SemanticClient, "excerptAnchor" | "searchExcerpt">;
}): Promise<SearchMatch[] | undefined> {
	const [text, passage] = await Promise.all([
		hasTextHit ? client.details(query, doc) : [],
		item
			? ai.excerptAnchor(query, doc, item.passage).catch(() => undefined)
			: undefined,
	]);
	if (!current()) {
		return;
	}
	const { matches, anchor, refine } = prepareHybridExcerpt(
		query,
		parseQuery(query),
		hit,
		text,
		item,
		passage,
		sourceText,
	);
	if (!refine) {
		return matches;
	}
	const span = await ai
		.searchExcerpt(query, doc, anchor)
		.catch(() => undefined);
	if (!current()) {
		return;
	}
	return span ? promoteExcerpt(matches, span, sourceText, !!item) : matches;
}
