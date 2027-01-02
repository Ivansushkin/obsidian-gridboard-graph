import type { SearchFieldKind } from "./types";

/** Exact fields outrank token matches. Match quality is compared before field weights. */
export const fieldWeight: Record<SearchFieldKind, number> = {
	name: 6,
	alias: 4,
	path: 2,
	heading: 3,
	tag: 2,
	property: 1.5,
	text: 1,
	canvas: 1,
	link: 1,
};

export interface SearchTerm {
	text: string;
	literal: boolean;
	quoted: boolean;
	fuzzy: boolean;
	swaps?: ReadonlySet<string>;
	/** Disallow prefix matches that silently change a numeric value or issue number. */
	numbered: boolean;
	layout: string;
	stem: string;
}

const ask =
	/^(как|когда|где|како\S*|как[аи]\S*|почему|кем|кого|что|во сколько|сколько|зачем|кто|чем|кому|куда|откуда|можно|чего|на ч[её]м|when|who|where|why|what|how|do|does|can|which|is|was|are)(?:\s|$)/iu;

export function isSearchQuestion(query: string): boolean {
	return query.includes("?") || ask.test(query);
}

/** A free-standing number or an explicit series ID can constrain the whole result. */
export function requiredNumbers(terms: readonly SearchTerm[]): string[] {
	const numbers = terms.filter((t) => t.numbered).map((t) => t.text);
	return terms.length === 1 || numbers.some((t) => /[-_]/u.test(t))
		? numbers
		: [];
}

const eastAsian =
	/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const glyphs = new RegExp(eastAsian.source, "gu");
const word = /[\p{L}\p{N}\p{M}]+(?:[-_][\p{L}\p{N}\p{M}]+)*/gu;
const symbol = /^[a-z](?:\+\+|#)$/u;
const letters = /^(?:\p{Script=Latin}+|\p{Script=Cyrillic}+)$/u;
const latin = "qwertyuiop[]asdfghjkl;'zxcvbnm,.";
const cyrillic = "йцукенгшщзхъфывапролджэячсмитьбю";

/** Keep offsets in the original UTF-16 coordinate space, including dotted I. */
export function fold(text: string): string {
	return text.replaceAll("İ", "I").toLowerCase().replaceAll("ё", "е");
}

/** Derive conservative inflection keys only for the two supported languages. */
export function inflectionKey(text: string): string {
	if (text.length < 4 || text.length > 64) {
		return text;
	}
	if (/^[а-я]+$/.test(text)) {
		// Apply the fleeting vowel rule to both the base and declined forms
		// (заметок / заметки, but also поток / потока).
		const root = text
			.replace(
				/(иями|ием|ью|ьям|ьях|ьями|ьем|ье|ья|ями|ами|ого|его|ому|ему|ыми|ими|ией|иям|иях|ая|яя|ое|ее|ий|ый|ой|ые|ие|ую|юю|ых|их|ым|им|ей|ов|ев|ам|ям|ом|ем|ах|ях|ия|ию|ии|а|я|ь|у|ю|ы|и|о|е)$/u,
				"",
			)
			.replace(/([бвгджзклмнпрстфхцчшщ])ок$/u, "$1к");
		return root.length >= 3 ? root : text;
	}
	if (/^[a-z]+$/.test(text)) {
		const root = text
			.replace(/(ied|ies)$/, "y")
			.replace(/(ch|sh|ss|x|z)es$/, "$1")
			.replace(/(?<![sui])s$/, "")
			.replace(/([bdfgmnprt])\1(ing|ed)$/, "$1")
			.replace(/(ing|ed)$/, "")
			.replace(/(?<=[^aeiou])e$/, "");
		return root.length >= 3 ? root : text;
	}
	return text;
}

function swapLayout(text: string): string {
	if (text.length < 3 || text.length > 64) {
		return "";
	}
	const [from, to] = /^[a-z[\];',.]+$/.test(text)
		? [latin, cyrillic]
		: [cyrillic, latin];
	let other = "";
	for (const c of text) {
		const pos = from.indexOf(c);
		if (pos < 0) {
			return "";
		}
		other += to.charAt(pos);
	}
	return other;
}

/** Probe adjacent swaps directly rather than allowing all pairs of edits. */
function transpositions(text: string): Set<string> {
	const result = new Set<string>();
	for (let i = 1; i < text.length; i++) {
		if (text[i - 1] !== text[i]) {
			result.add(
				text.slice(0, i - 1) +
					text.charAt(i) +
					text.charAt(i - 1) +
					text.slice(i + 1),
			);
		}
	}
	return result;
}

/** Preserve quoted phrases and path fragments as single, verifiable requirements. */
export function parseQuery(query: string): SearchTerm[] {
	const terms = new Map<string, SearchTerm>();
	for (const part of fold(query).matchAll(/"([^"]*)"|[^\s"]+/gu)) {
		const quoted = part[1] !== undefined;
		const text = (part[1] ?? part[0]).trim();
		if (!text) {
			continue;
		}
		// Some Cyrillic letters occupy punctuation keys (;ehyfk → журнал).
		// Keep dotted paths and normal punctuation on their literal route.
		const keyboard =
			!quoted &&
			text.length <= 64 &&
			!text.endsWith("'") &&
			/^(?:[;,']|[b-df-hj-np-tv-z]+;).*[a-z]/.test(text) &&
			swapLayout(text);
		const literal =
			quoted ||
			symbol.test(text) ||
			eastAsian.test(text) ||
			(!keyboard && /[/.]/u.test(text)) ||
			!/[\p{L}\p{N}]/u.test(text);
		const values = literal || keyboard ? [text] : (text.match(word) ?? []);
		for (const value of values) {
			const key = quoted ? '"' + value : value;
			const fuzzy =
				!literal &&
				value.length >= 6 &&
				value.length <= 64 &&
				letters.test(value);
			terms.set(key, {
				text: value,
				literal,
				quoted,
				// Keep zero-padded prefixes available while browsing numbered series.
				numbered: /^\d+$|^\p{L}+[-_][1-9]\d*$/u.test(value),
				fuzzy,
				swaps: fuzzy ? transpositions(value) : undefined,
				layout: literal ? "" : swapLayout(value),
				stem: literal ? value : inflectionKey(value),
			});
		}
	}
	return [...terms.values()];
}

// Keep other tokens addressable at their original offsets in mixed-script fields.
function separateScripts(text: string): string {
	return text.replace(glyphs, (glyph) => " ".repeat(glyph.length));
}

/** Avoid verifying every file with a C prefix when searching for C++ or C#. */
export function literalTokens(text: string): string[] {
	return symbol.test(text) ? ["!" + text] : tokenize(text);
}

/** CJK glyphs nominate candidates. Source verification checks their order and adjacency. */
export function tokenize(text: string): string[] {
	const normalized = fold(text);
	if (!eastAsian.test(normalized)) {
		return normalized.match(word) ?? [];
	}
	return [
		...(normalized.match(glyphs) ?? []),
		...(separateScripts(normalized).match(word) ?? []),
	];
}

/** A single insertion, deletion or substitution, consistent with MiniSearch fuzzy=1. */
function oneEdit(a: string, b: string): boolean {
	if (Math.abs(a.length - b.length) > 1) {
		return false;
	}
	let i = 0;
	while (i < a.length && a[i] === b[i]) {
		i++;
	}
	return (
		a.slice(i + Number(a.length >= b.length)) ===
		b.slice(i + Number(b.length >= a.length))
	);
}

export const EXACT = 4;

/** Assign the same precision to a candidate in the index, filename and excerpt. */
export function quality(term: SearchTerm, token: string): number {
	if (term.text === token) {
		return EXACT;
	}
	if (token.startsWith(term.text)) {
		return term.numbered && /\d/.test(token.charAt(term.text.length))
			? 0
			: 3;
	}
	if (term.layout && token.startsWith(term.layout)) {
		return token === term.layout ? 1.5 : 1;
	}
	if (
		token.length >= 3 &&
		(token.startsWith(term.stem.slice(0, 3)) ||
			(term.swaps &&
				token.length >= term.text.length &&
				token.length <= term.text.length + 5))
	) {
		const stem = inflectionKey(token);
		if (stem === term.stem) {
			return 2;
		}
		if (term.swaps?.has(stem)) {
			return 1;
		}
	}
	if (
		term.fuzzy &&
		letters.test(token) &&
		(oneEdit(term.text, token) || term.swaps?.has(token))
	) {
		return 1;
	}
	return 0;
}

// A one-edit match must still contain either the beginning or end of the word.
// Reject common misses before tokenizing thousands of filenames on each keystroke.
function mightHaveVariant(text: string, term: SearchTerm): boolean {
	return (
		(term.layout !== "" && text.includes(term.layout)) ||
		(term.stem.length >= 3 &&
			letters.test(term.stem) &&
			text.includes(term.stem.slice(0, 3))) ||
		(term.fuzzy &&
			(text.includes(term.text.slice(0, 2)) ||
				text.includes(term.text.slice(-2))))
	);
}

type Visit = (start: number, end: number, precision: number) => void;

/** Match against folded text but return spans relative to the original string. */
export function visitMatches(
	text: string,
	term: SearchTerm,
	substring: boolean,
	visit?: Visit,
	metadata = false,
): number {
	let best = 0;
	if (term.literal || substring) {
		let from = 0;
		while (from < text.length) {
			const start = text.indexOf(term.text, from);
			if (start < 0) {
				break;
			}
			const end = start + term.text.length;
			const boundary = !eastAsian.test(term.text) && /[\p{L}\p{N}_-]/u;
			const inside =
				boundary &&
				(boundary.test(text.charAt(start - 1)) ||
					boundary.test(text.charAt(end)));
			const changedNumber =
				term.numbered &&
				(/\d/.test(text.charAt(end)) ||
					/\d/.test(text.charAt(start - 1)));
			if (!changedNumber && (!term.quoted || !inside)) {
				const precision = inside ? 3 : EXACT;
				best = Math.max(best, precision);
				visit?.(start, end, precision);
				if (!visit && best === EXACT) {
					return best;
				}
			}
			from = end;
		}
		if (
			term.literal ||
			(!visit && best > 0) ||
			!mightHaveVariant(text, term)
		) {
			return best;
		}
	}
	const source = eastAsian.test(text) ? separateScripts(text) : text;
	const normalized = metadata ? fold(term.text.normalize("NFC")) : undefined;
	for (const token of source.matchAll(word)) {
		// Metadata lookup also accepts NFC-equivalent values. Highlight the
		// original token including all of its combining marks.
		const precision =
			metadata && fold(token[0].normalize("NFC")) === normalized
				? EXACT
				: quality(term, token[0]);
		if (precision && !(substring && precision >= 3)) {
			const length = precision === 3 ? term.text.length : token[0].length;
			best = Math.max(best, precision);
			visit?.(token.index, token.index + length, precision);
		}
	}
	return best;
}
