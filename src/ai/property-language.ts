import { displayTitle } from "../file-types";
import {
	dictionaryLanguages,
	type Concept,
	type PropertyLanguage,
	purposes,
} from "./property-dictionary";

import type { PropertyNote } from "./property-types";

export interface Term {
	value: string;
	hint: string;
	source?: string;
}

const common: Record<PropertyLanguage, string> = {
	en: "and is are for the of a an with on as at to into in how what why when this these do does not have has my you your by from that using use we can about it be first then will here after more need before also each our without some or where which than should all make best create made possible think note notes introduction important today common line other second third new sample title default untitled",
	es: "la el los las un una unos para en de del por y con cómo qué se que es a al su sobre esta este más nos son como entre desde sin todo está también hacer sus cada primer primera primeros primeras segundo segunda nueva nuevo",
	de: "der die das ein eine eines einer für und ist sind mit von zum zur beim auf wie zu im den des dem in nicht aus an oder über ich es auch am als nach bei wir wird aber sich gibt werden erste erster ersten zweite zweiten neue neues",
	ja: "の に は が を と も で です ある する いる この その ます から まで 方法 について ため たい 必要 なる こと できる 初めて 最初 第二 新しい",
	fr: "le la les un une des de du dans en pour par et avec qui que sur au aux est sont comment plus nous sans avant ce cette ces pas se aussi il mais à ou tous vous son ses notre premier premiers première premières nouvelle nouveau deuxième",
	pt: "o a os as para em de com do da dos das um uma como por que sobre mais são ou no na nos nas ao pelo este esta não também é e entre cada sem nosso sua fazer primeiro primeira primeiros primeiras novo nova segundo segunda",
	ru: "в на и с к по от до у из про не что как для перед под над при этом за но или об без чтобы где когда нужно зачем есть все это во после можно нас мы вы если было будет будут потом я эту чем также его уже еще нет всех между мне здесь почему какой первый второй который очень более были сделать выбрать обычный текст пример заметка заметки быстро новый стоит делать нужен важный самый вариант первые первая первую вторая вторые третий новая новые один раз простой простая самое сегодня заголовок название только какие обычно",
	it: "il lo la gli le un una di da con del della come per questo che in sul nel e non a è si sono più alla dei delle al o anche ogni senza tra quando primo prima prime primi secondo seconda nuovo nuova",
	nl: "de het een van voor in op met en te hoe is zijn om uit als bij we aan over niet dat ik dit deze of die wat meer na naar door alle heeft kunnen eerste tweede nieuw nieuwe",
	pl: "w i do z na po jak dla się jest to ze o co za oraz przy od nie są aby który przez ten lub jego czy można między pod przed pierwszy pierwsza pierwsze drugi druga nowe",
	tr: "ve veya bir de da ile için nasıl bu hangi olan ne daha olarak en gibi sonra yeni önce çok her ama var ise ilgili içinde yapılır tüm ilk ikinci",
	id: "dan di untuk yang pada dengan ke dari ini itu cara dalam adalah agar atau bisa bagaimana mengapa juga tidak saya setelah kita akan perlu setiap serta sebelum menggunakan pertama kedua baru",
	zh: "的 这 与 和 在 是 为 有 了 将 后 不 及 要 从 一个 一些 需要 我们 如何 可以 进行 关于 通过 使用 方法 选择 最早 第一 第二 最新 主要",
	fa: "و در از برای است که با به را این یک تا روی ما چگونه باید می آن مورد شود انجام ها های خود یا دو کار چه اول اولین نخستین جدید دوم",
	cs: "a je jak na do pro v se co při z jsou po bez za o nebo že ze mezi od který tak jako které ve před naše bude kde první druhý druhá nové",
	vi: "và trong của cho một là các những với để về khi tại như trên cách làm được không này sau có từ theo thì ra sẽ chỉ chúng tôi cần từng qua đến đầu tiên mới thứ",
	ko: "이 에 그 수 및 에서 방법 있다 있는 위해 어떻게 대한 하는 합니다 것을 위한 사용 다음 먼저 그리고 최초의 첫번째 새로운",
	ar: "في و من عن إلى هذا هذه على التي الذي مع ما هو هي كان أن كيف بعد قبل خلال يتم بين أو كل عند لم يمكن هناك طريقة يجب استخدام قد الأول الأولى الثاني الثانية جديد",
	uk: "в та на і й з як для що до це не чи за щоб по від про після або під між із без ми є при буде я коли його якщо ще можна також які вже потрібно чому перший перша перші друга другий другі новий нова нові",
	hu: "a az egy és is hogy vagy meg van nem hogyan ez kell mint már ha után több csak de lehet amikor előtt amely minden majd során ahol milyen mi között első második új",
};

// Function words, purpose labels and distinctive spellings are independent
// language signals. Unknown words alone should not imply English.
const evidence = new Map<string, Set<PropertyLanguage>>();
const stopWords = new Set<string>();
for (const lang of dictionaryLanguages) {
	const stop = common[lang].split(" ");
	const labels = purposes.flatMap((concept) =>
		concept.labels[lang].toLocaleLowerCase(lang).split(/[- ]/),
	);
	for (const word of stop) {
		stopWords.add(word);
	}
	for (const word of [...stop, ...labels]) {
		const langs = evidence.get(word) ?? new Set<PropertyLanguage>();
		langs.add(lang);
		evidence.set(word, langs);
	}
}
for (const concept of purposes) {
	for (const value of Object.values(concept.labels)) {
		for (const part of value.toLowerCase().split(/[- ]/)) {
			stopWords.add(part);
		}
	}
}
const englishTerms = new Set(
	purposes.flatMap((c) => c.hint.split(" ")).filter((w) => w.length >= 4),
);
const spelling: Partial<Record<PropertyLanguage, RegExp>> = {
	pl: /[ąćęłńśźż]/iu,
	cs: /[čďěřšťůž]/iu,
	de: /ß/iu,
	es: /[ñ¿¡]/iu,
	pt: /[ãõ]/iu,
	tr: /[ıİğşĞŞ]/u,
	vi: /[ăơưạ-ỹ]/iu,
	hu: /[őű]/iu,
};
const wordForm = /[\p{L}\p{M}]+/gu;

/** Resolve dominant language conservatively. This is separate from semantic ranking. */
function detect(text: string): PropertyLanguage | undefined {
	const scores = new Map<PropertyLanguage, number>();
	const vote = (lang: PropertyLanguage, points: number) => {
		scores.set(lang, (scores.get(lang) ?? 0) + points);
	};
	for (const [word] of text.toLowerCase().matchAll(wordForm)) {
		const matches = evidence.get(word);
		if (matches) {
			for (const lang of matches) {
				vote(lang, (word.length > 2 ? 3 : 1.5) / matches.size);
			}
		} else if (englishTerms.has(word)) {
			vote("en", 2);
		}
	}
	for (const lang of dictionaryLanguages) {
		if (spelling[lang]?.test(text)) {
			vote(lang, 4);
		}
	}
	if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) {
		vote("ja", 9);
	} else if (/\p{Script=Han}{2}/u.test(text)) {
		// An exact Japanese-only label may be written entirely in Han characters.
		if ((scores.get("ja") ?? 0) <= (scores.get("zh") ?? 0)) {
			vote("zh", 6);
		}
	}
	if (/\p{Script=Hangul}/u.test(text)) {
		vote("ko", 9);
	}
	if (/[іїєґ]/iu.test(text)) {
		vote("uk", 6);
	} else if (/[а-яё]{3}/iu.test(text) && !/[ўәұөқңғүќђљњѕћј]/iu.test(text)) {
		vote("ru", 4);
	}
	if (/\p{Script=Arabic}{3}/u.test(text)) {
		vote(/[گچپژیک]/u.test(text) ? "fa" : "ar", 5);
	}
	const [[best, top = 0] = [], [, next = 0] = []] = [...scores].sort(
		(a, b) => b[1] - a[1],
	);
	return top >= 3 && top - next >= 1 ? best : undefined;
}

interface Fragment {
	offset?: number;
	text: string;
	title: boolean;
}

const markup =
	/`[^`]*`|\[\[[^\]]+\]\]|!?\[[^\]]*\]\([^)]+\)|<[^>]+>|(?:https?:\/\/|www\.|#)\S+|(?:^|\s)\S+@\S+/gu;
/** Preserve original UTF-16 offsets when selecting matches for the preview. */
export function alignedText(line: string) {
	return line.replace(markup, (match) => " ".repeat(match.length));
}
export function plainText(line: string) {
	return line.replace(markup, " ").normalize("NFC").trim();
}

/** Mask table separators and standalone numbers without shifting UTF-16
 * evidence offsets or removing punctuation between sentences. */
export function tagLine(line: string) {
	return alignedText(line).replace(
		/\||(?<![\p{L}\p{M}\p{N}])\p{N}+(?![\p{L}\p{M}\p{N}])/gu,
		(match) => " ".repeat(match.length),
	);
}

/** Use identical text for template identity and short tag embeddings. */
export function tagProse(line: string) {
	return tagLine(line).normalize("NFC").replace(/\s+/gu, " ").trim();
}

function* prose(note: PropertyNote) {
	let fence: string | undefined;
	for (const field of note.doc.fields) {
		if (field.kind !== "heading" && field.kind !== "text") {
			continue;
		}
		const marker = /^(`{3,}|~{3,})/.exec(field.text)?.[1];
		if (marker) {
			if (!fence) {
				fence = marker;
			} else if (
				marker.startsWith(fence) &&
				field.text.trim() === marker
			) {
				fence = undefined;
			}
			continue;
		}
		if (!fence) {
			yield field;
		}
	}
}

/** Keep table headings and cell words without letting shared prices or Markdown
 * dominate similarity. Use the same representation for examples and targets. */
export function propertyDocument(note: PropertyNote) {
	const content = (text: string) =>
		(plainText(text).match(/[\p{L}\p{M}\p{N}]+/gu) ?? [])
			.filter((token) => /\p{L}/u.test(token))
			.join(" ");
	const fields = [];
	const seen = new Set<string>();
	let checkboxes = 0;
	const checkboxSections = new Set<number>();
	let numbered = 0;
	let section = 0;
	let body = false;
	for (const { kind, text, offset } of prose(note)) {
		const value = content(text);
		// Ignore repeated template lines even when dates or amounts differ.
		const id = kind + ":" + value.toLowerCase();
		if (!value || seen.has(id)) {
			continue;
		}
		seen.add(id);
		if (kind === "heading" && body) {
			section++;
			body = false;
		}
		if (kind === "text") {
			body = true;
		}
		if (/^[-*+]\s+\[[ xX]\]\s+/u.test(text)) {
			checkboxes++;
			checkboxSections.add(section);
		}
		if (/^\d+[.)]\s+/u.test(text)) {
			numbered++;
		}
		fields.push({ kind, text: value, section, offset, original: text });
	}
	return {
		...note.doc,
		label: content(displayTitle(note.doc)),
		fields,
		sections: section + Number(body),
		checkboxes,
		checkboxSections: checkboxSections.size,
		numbered,
	};
}

/** Scan the entire document once for candidates, bounding each segmenter input. */
function* fragments(
	doc: ReturnType<typeof propertyDocument>,
): Generator<Fragment> {
	yield { text: doc.label, title: true };
	for (const field of doc.fields) {
		const title = field.kind === "heading";
		for (const match of alignedText(field.original).matchAll(
			/[^\n:;.!?。؟！；。：、,，]+/gu,
		)) {
			const part = match[0];
			for (let start = 0; start < part.length;) {
				let end = Math.min(start + 1024, part.length);
				if (end < part.length) {
					const space = part.lastIndexOf(" ", end);
					if (space > start + 512) {
						end = space;
					}
				}
				yield {
					text: part.slice(start, end),
					title,
					offset:
						field.offset === undefined
							? undefined
							: field.offset + match.index + start,
				};
				start = end;
			}
		}
	}
}

const segmenters = new Map<PropertyLanguage, Intl.Segmenter>();
const arabic = /^\p{Script=Arabic}+$/u;
const latin = /^[\p{Script=Latin}\p{M}]+$/u;
function script(lang: PropertyLanguage) {
	switch (lang) {
		case "en":
			return /^[a-z]+$/u;
		case "es":
			return /^[a-záéíóúüñ]+$/u;
		case "de":
			return /^[a-zäöüß]+$/u;
		case "ru":
			return /^[а-яё]+$/u;
		case "uk":
			return /^[а-щьюяіїєґ]+$/u;
		case "fa":
		case "ar":
			return arabic;
		case "ja":
			return /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u;
		case "zh":
			return /^\p{Script=Han}+$/u;
		case "ko":
			return /^\p{Script=Hangul}+$/u;
		default:
			return latin;
	}
}

export interface Phrase {
	offset?: number;
	value: string;
	inTitle: boolean;
}

/** Titles can corroborate body text, but repeated headings alone are not evidence. */
function extract(parts: Iterable<Fragment>, lang: PropertyLanguage): Phrase[] {
	if (typeof Intl.Segmenter !== "function") {
		return [];
	}
	const segmenter =
		segmenters.get(lang) ??
		new Intl.Segmenter(lang, { granularity: "word" });
	segmenters.set(lang, segmenter);
	interface Occurrences {
		inTitle: boolean;
		count: number;
		offset?: number;
		last?: number;
		leading: boolean;
	}
	const candidates = new Map<string, Occurrences>();
	const eastAsian = lang === "ja" || lang === "zh" || lang === "ko";
	const allowed = script(lang);
	let number = 0;
	for (const { text, title, offset } of parts) {
		number++;
		const detected = detect(text);
		if (detected && detected !== lang) {
			continue;
		}
		let previous = "";
		let previousStart = 0;
		const first = text.search(/\S/u);
		function add(value: string, start: number) {
			if (!value || stopWords.has(value)) {
				return;
			}
			// Reduce the least frequent candidates when a large note has
			// thousands of distinct words. Later sections can still nominate terms.
			if (candidates.size >= 4096 && !candidates.has(value)) {
				for (const [key, item] of candidates) {
					if (!item.inTitle && item.count <= 1) {
						candidates.delete(key);
					}
				}
				if (candidates.size > 3072) {
					const weakest = [...candidates].sort(
						(a, b) => a[1].count - b[1].count,
					);
					for (const [key] of weakest.slice(
						0,
						candidates.size - 3072,
					)) {
						candidates.delete(key);
					}
				}
			}
			const item: Occurrences = candidates.get(value) ?? {
				inTitle: false,
				count: 0,
				leading: false,
			};
			item.inTitle ||= title;
			// Literal forms at the beginning of a phrase are less likely to be
			// inflected complements. Do not invent a dictionary form for a new tag.
			item.leading ||= start === first;
			if (!title && item.last !== number) {
				item.count++;
				item.offset ??=
					offset === undefined ? undefined : offset + start;
				item.last = number;
			}
			candidates.set(value, item);
		}
		for (const { segment, index, isWordLike } of segmenter.segment(text)) {
			const word = segment.normalize("NFC").toLocaleLowerCase(lang);
			if (!isWordLike && word.trim() === "") {
				continue;
			}

			const known = evidence.get(word);
			if (
				!isWordLike ||
				word.length < (eastAsian ? 2 : 4) ||
				word.length > 32 ||
				!allowed.test(word) ||
				stopWords.has(word) ||
				(known && !known.has(lang))
			) {
				previous = "";
				continue;
			}
			add(word, index);
			if (
				lang !== "ru" &&
				previous &&
				previous.length + word.length <= 40 &&
				!(known && evidence.has(previous))
			) {
				add(previous + (eastAsian ? "" : "-") + word, previousStart);
			}
			previous = word;
			previousStart = index;
		}
	}
	return [...candidates]
		.filter(
			([, item]) =>
				item.leading &&
				((item.inTitle && item.count >= 2) || item.count >= 3),
		)
		.sort(([, a], [, b]) => b.count - a.count)
		.slice(0, 12)
		.map(([value, item]) => ({
			value,
			offset: item.offset,
			inTitle: item.inTitle,
		}));
}

function localize(
	concepts: Concept[],
	lang: PropertyLanguage,
	source?: PropertyLanguage,
): Term[] {
	return concepts.map(({ hint, labels }) => ({
		value: labels[lang],
		hint,
		source: source ? labels[source] : undefined,
	}));
}

/** Resolve output language before extracting new tags. Literal inputs are handled by the ranker. */
export function analyzeLanguage(
	document: ReturnType<typeof propertyDocument>,
	language: string,
	supported: readonly string[] = dictionaryLanguages,
) {
	const source = detect(
		[document.label, ...document.fields.map((f) => f.text)].join("\n"),
	);
	const requested =
		language === "auto"
			? source
			: dictionaryLanguages.find((lang) => lang === language);
	const target =
		requested && supported.includes(requested) ? requested : undefined;
	return {
		language: target,
		get phrases() {
			return target && target === source
				? extract(fragments(document), target)
				: [];
		},
		get types() {
			return target ? localize(purposes, target, source) : [];
		},
	};
}
