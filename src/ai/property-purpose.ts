import { fold, inflectionKey } from "../search/engine-query";
import { purposes } from "./property-dictionary";
import type { propertyDocument } from "./property-language";

// Each group describes a different aspect of a document's purpose.
// Repeating a single word is never equivalent to two independent cues.
const indicators: Record<string, string[]> = {
	plan: [
		"этап фаза milestone phase",
		"срок дедлайн deadline schedule",
		"следующий next",
		"шаг steps",
	],
	project: [
		"цель задача goal objective",
		"результат deliverable",
		"границы scope",
		"команда team",
	],
	guide: [
		"инструкция руководство tutorial instructions",
		"шаг пошаговый step",
		"выполните нажмите выберите click select",
		"откройте перейдите open navigate",
		"введите сохраните установите enter save install",
	],
	review: [
		"сравнение comparison",
		"преимущество плюс pros",
		"недостаток минус cons",
		"рейтинг оценка rating",
	],
	report: [
		"результат results",
		"вывод итог findings",
		"выполнено прогресс progress",
	],
	checklist: [
		"чеклист checklist",
		"задача tasks todo",
		"отметить проверить check",
	],
	meeting: [
		"повестка agenda",
		"участник attendees",
		"решили договорились minutes",
	],
	journal: ["дневник diary", "настроение mood", "впечатление reflections"],
	recipe: [
		"ингредиенты ingredients",
		"приготовление preparation",
		"смешать добавить перемешать mix stir",
		"варить жарить выпекать bake boil fry",
	],
	estimate: [
		"смета estimate",
		"стоимость цена price cost",
		"количество объём quantity",
		"итого сумма total",
	],
	itinerary: [
		"маршрут route",
		"остановка stop",
		"отправление выезд departure",
		"прибытие arrival",
	],
	research: [
		"гипотеза hypothesis",
		"методика methodology",
		"эксперимент experiment",
		"наблюдение observations",
	],
	summary: [
		"конспект summary",
		"лекция lecture",
		"глава chapter",
		"тезис outline",
	],
};

const byName = new Map<string, string>();
const cues = new Map<string, { purpose: string; group: number }[]>();
for (const { labels } of purposes) {
	for (const label of Object.values(labels)) {
		byName.set(fold(label), labels.en);
	}
	indicators[labels.en]?.forEach((group, index) => {
		for (const word of group.split(" ")) {
			const root = inflectionKey(fold(word));
			const matches = cues.get(root) ?? [];
			matches.push({ purpose: labels.en, group: index });
			cues.set(root, matches);
		}
	});
}

export function purposeOf(value: string) {
	return byName.get(fold(value));
}

/** Look for evidence about document function independent of subject similarity. */
export function purposeSignals(doc: ReturnType<typeof propertyDocument>) {
	const explicit = new Set<string>();
	const hits = new Map<
		string,
		{ groups: Set<number>; sections: Set<number>; named: boolean }
	>();
	function inspect(line: string, section: number, heading: boolean) {
		const text = fold(line);
		const tokens = text.split(" ");
		function mark(purpose: string, group?: number) {
			if (section < 0 && group === undefined) {
				explicit.add(purpose);
				return;
			}
			const data = hits.get(purpose) ?? {
				groups: new Set<number>(),
				sections: new Set<number>(),
				named: false,
			};
			if (section >= 0) {
				data.sections.add(section);
			}
			if (group === undefined) {
				data.named = true;
			} else {
				data.groups.add(group);
			}
			hits.set(purpose, data);
		}
		for (const [i, token] of tokens.entries()) {
			if (heading) {
				const purpose =
					byName.get(token) ??
					byName.get(token + "-" + tokens[i + 1]);
				if (purpose) {
					mark(purpose);
				}
			}
			for (const { purpose, group } of cues.get(inflectionKey(token)) ??
				[]) {
				mark(purpose, group);
			}
		}
		if (doc.numbered >= 2 && /(?:^| )(?:как|how to) /u.test(text)) {
			mark("guide");
		}
	}
	inspect(doc.label, -1, true);
	for (const field of doc.fields) {
		inspect(field.text, field.section, field.kind === "heading");
	}
	const signals = new Set(explicit);
	const hints = new Set<string>();
	const incidental = new Set<string>();
	// A heading or format inside an appendix cannot classify the entire note.
	if (
		!explicit.size &&
		doc.checkboxes >= 2 &&
		doc.checkboxes * 3 >= doc.fields.length
	) {
		signals.add("checklist");
	}
	for (const [purpose, data] of hits) {
		if (
			!explicit.has(purpose) &&
			doc.sections >= 3 &&
			data.sections.size * 3 <= doc.sections
		) {
			// A local cue like "check" cannot veto boxes distributed across the note.
			if (
				purpose !== "checklist" ||
				!signals.has(purpose) ||
				doc.checkboxSections * 3 <= doc.sections
			) {
				incidental.add(purpose);
			}
			continue;
		}
		hints.add(purpose);
		if (!explicit.size && (data.named || data.groups.size >= 2)) {
			signals.add(purpose);
		}
	}
	return { signals, hints, incidental };
}
