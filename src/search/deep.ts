import { displayTitle } from "../file-types";
import { searchProfiles } from "../ai/manifest";
import type { AiSearchPreferences } from "../settings/ai-search";
import { modelState } from "./model-wait";
import { fold, parseQuery, type SearchTerm } from "./engine-query";
import { allowSemantic, semanticHit } from "./hybrid";
import { matchFocus } from "./types";
import type {
	ReadStatus,
	SearchHit,
	SearchMatch,
	SearchSource,
	SemanticHit,
} from "./types";

export interface DeepQuote {
	hit: SearchHit;
	coverage?: { done: number; total: number };
	match: SearchMatch;
	current(): boolean;
}

export interface DeepRequest {
	manual?: { requested: boolean };
	delay: number;
	failed(): void;
	preparing(): boolean;
	progress(): number | undefined;
	run(signal: AbortSignal): Promise<DeepQuote | "indexing" | undefined>;
}

/** A partial provider must explicitly account for at least one current document. */
export function canQuote(source: SearchSource) {
	const state = modelState(source, "bge");
	return (
		state === "ready" ||
		(state === "partial" && !!source.modelCoverage?.("bge")?.done)
	);
}

const MAX_DEEP_FILES = 3;

/** A window anchor can point to a word inside the sentence chosen by the other model. */
function focusSentence(match: SearchMatch, offset: number) {
	const focus = matchFocus(match, offset) - offset;
	let cursor = 0;
	for (const sentence of match.text.split(
		/(?<=[.!?。！？])(?:\s+|(?=[А-ЯЁA-Z]))|\r?\n/u,
	)) {
		const start = match.text.indexOf(sentence, cursor);
		cursor = start + sentence.length;
		if (start <= focus && focus < cursor && sentence.trim()) {
			return { offset: offset + start, text: sentence };
		}
	}
	return;
}

/** Compare verbatim UTF-16 ranges only after both source revisions have been checked. */
export function samePassage(a: SearchMatch, b: SearchMatch): boolean {
	if (
		a.kind !== "text" ||
		b.kind !== "text" ||
		a.offset === undefined ||
		b.offset === undefined ||
		a.offset < 0 ||
		b.offset < 0 ||
		!a.text.trim() ||
		!b.text.trim()
	) {
		return false;
	}
	if (a.offset === b.offset && a.text === b.text) {
		return true;
	}
	const first = focusSentence(a, a.offset);
	const second = focusSentence(b, b.offset);
	return (
		!!first && first.offset === second?.offset && first.text === second.text
	);
}

/** Navigation queries never start the large model, even when Blink is absent. */
export function deepIntent(
	query: string,
	text: readonly SearchHit[],
	options: AiSearchPreferences,
	terms: SearchTerm[] = parseQuery(query),
) {
	if (
		!allowSemantic(query, terms, options, "bge") ||
		terms.some((t) => t.numbered) ||
		/(^|\s)[#@]|[\\/]|\d+[-._]\d+|\p{L}+[-_]\d+/u.test(query)
	) {
		return;
	}
	const title = fold(query.trim());
	if (
		text.some((hit) => hit.exactField || fold(displayTitle(hit)) === title)
	) {
		return;
	}
	return options.aiSearchMode === "semantic" || terms.length >= 2;
}

/** One independently cancellable suggestion per list, without mutating its hits or their tickets. */
export function deepRequest(
	source: SearchSource,
	query: string,
	text: readonly SearchHit[],
	options: AiSearchPreferences,
	started: number,
	activation: { requested: boolean },
	valid: (item: SemanticHit) => boolean,
	register: (hit: SearchHit, item: SemanticHit, match: SearchMatch) => void,
	failed: () => void,
	status?: ReadStatus,
): DeepRequest {
	const state = () => modelState(source, "bge");
	return {
		manual: options.aiCardMode === "manual" ? activation : undefined,
		delay: Math.max(0, 350 - (performance.now() - started)),
		failed,
		preparing: () => state() === "preparing",
		progress: () => source.deepProgress?.(),
		async run(signal) {
			const ranked = await source.deep!(query, signal, text);
			if (signal.aborted || state() === "off") {
				return;
			}
			if (state() === "preparing") {
				return "indexing";
			}
			if (!canQuote(source)) {
				failed();
				return;
			}
			// Use BGE order even when the primary list ranks a different file first.
			let inspected = 0;
			for (const item of ranked) {
				if (
					signal.aborted ||
					!canQuote(source) ||
					inspected === MAX_DEEP_FILES
				) {
					return;
				}
				if (
					!(item.similarity >= searchProfiles.bge.candidate) ||
					!valid(item)
				) {
					continue;
				}
				inspected++;
				const textHit = text.find(
					(hit) => hit.kind === "file" && hit.path === item.path,
				);
				const candidate = textHit ?? semanticHit(item.path);
				// Unrelated edits can put the index back into preparation while this source is still current.
				const current = () =>
					valid(item) &&
					(canQuote(source) || state() === "preparing");
				const matches = await source.deepDetails!(
					query,
					candidate,
					item,
					!!textHit,
					signal,
					status,
				).catch(() => undefined);
				const match = matches?.[0];
				if (
					signal.aborted ||
					!current() ||
					!match?.text.trim() ||
					match.kind !== "text"
				) {
					continue;
				}
				const hit = { ...candidate };
				register(hit, item, match);
				return {
					hit,
					match,
					current,
					coverage:
						state() === "partial"
							? source.modelCoverage?.("bge")
							: undefined,
				};
			}
			return;
		},
	};
}
