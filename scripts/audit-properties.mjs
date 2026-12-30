import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { propertyEngine } from "./property-engine.mjs";
import { development } from "./property-scenarios.mjs";
import { validation } from "./property-validation.mjs";
import { control } from "./property-control.mjs";

const {
	positionals: [directory],
	values,
} = parseArgs({
	allowPositionals: true,
	options: {
		save: { type: "string" },
		baseline: { type: "string" },
		report: { type: "string" },
		check: { type: "boolean" },
		control: { type: "boolean" },
	},
});
if (values.check && !values.baseline) {
	throw new Error("--check требует --baseline");
}
const paths = [values.save, values.baseline, values.report]
	.filter(Boolean)
	.map((path) => resolve(path));
if (new Set(paths).size !== paths.length) {
	throw new Error("Используйте разные файлы для снимков и отчёта");
}
const { api, encoder } = await propertyEngine(directory);
const suites = values.control
	? { development, control, validation }
	: { development };
const modes = ["auto", "existing", "cold", "only", "more"];
const unique = (items) => [...new Set(items)];
const norm = (v) => v.normalize("NFC").toLowerCase();
const additional = {
	tags: ["фото", "задачи", "обучение"],
	types: ["статья", "отчёт"],
};
const profile = {
	additional,
	version: 1,
	model: api.MODEL,
	revision: api.BLINK.revision,
	language: "ru",
	limit: 5,
	modes,
	suites,
};
const before = values.baseline
	? JSON.parse(readFileSync(values.baseline, "utf8"))
	: null;
if (
	before &&
	!isDeepStrictEqual(before.profile, JSON.parse(JSON.stringify(profile)))
) {
	throw new Error(
		"Состав набора, параметры или модель изменились. Повторите исходный замер.",
	);
}
function note({ title, body }, tags = [], type, prefix = "") {
	const path = prefix + title + ".md";
	return {
		doc: {
			path,
			kind: "file",
			fields: api.extractFields(path, body, undefined, "md"),
		},
		tags,
		type,
	};
}
function classify(row, actual, mode, vocabulary, types) {
	const constrained = mode === "only" || mode === "existing";
	const expected = row.tags.filter(
		(tag) => !constrained || vocabulary.has(tag),
	);
	const missing = expected.filter((tag) => !actual.tags.includes(tag));
	const correct = actual.tags.filter((tag) => expected.includes(tag));
	const allowed = actual.tags.filter((tag) => row.allowed?.includes(tag));
	const forbidden = actual.tags.filter((tag) => row.forbidden.includes(tag));
	const unknown = actual.tags.filter(
		(tag) => ![...correct, ...allowed, ...forbidden].includes(tag),
	);
	const expectedType = constrained && !types.has(row.type) ? null : row.type;
	const invalid = actual.tags.filter(
		(tag) =>
			row.old?.map(norm).includes(norm(tag)) ||
			(constrained && !vocabulary.has(tag)),
	);
	const typeError = (actual.type ?? null) !== expectedType;
	const violations =
		invalid.length +
		Number(
			!!actual.type &&
				(!!row.oldType || (constrained && !types.has(actual.type))),
		) +
		Number(
			actual.tags.length > profile.limit ||
				unique(actual.tags.map(norm)).length !== actual.tags.length,
		);
	return {
		expected,
		missing,
		correct,
		allowed,
		forbidden,
		unknown,
		expectedType,
		typeError,
		violations,
	};
}
function evaluate({ examples, cases }, mode) {
	const training =
		mode === "cold"
			? []
			: examples.map((e) => note(e, e.tags, e.type, "Примеры/"));
	const targets = cases.map((e) => note(e, e.old, e.oldType));
	const vault = [...training, ...targets];
	const vocabulary = new Set(vault.flatMap((r) => r.tags));
	const types = new Set(vault.flatMap((r) => (r.type ? [r.type] : [])));
	if (mode === "only") {
		// A deliberately narrower list, fixed independently of the expected answers.
		for (const set of [vocabulary, types]) {
			[...set].forEach((value, i) => {
				if (i % 3 === 2) {
					set.delete(value);
				}
			});
		}
	}
	const source = (known) => ({
		mode: mode === "cold" ? "auto" : mode,
		values:
			mode === "only"
				? [...known]
				: mode === "more"
					? known === vocabulary
						? additional.tags
						: additional.types
					: [],
	});
	let trace = [];
	const ranker = new api.PropertyRanker(
		encoder,
		{
			tags: source(vocabulary),
			type: source(types),
			limit: profile.limit,
			language: profile.language,
		},
		(t) => trace.push(t),
	);
	for (const item of vault) {
		ranker.add(item);
	}
	return cases.map((row, i) => {
		trace = [];
		const actual = ranker.suggest(targets[i]);
		const judged = classify(row, actual, mode, vocabulary, types);
		const watch = new Set(
			[
				...row.tags,
				...row.forbidden,
				...actual.tags,
				row.type,
				actual.type,
				...trace
					.filter((t) => t.status === "candidate")
					.map((t) => t.value),
			].filter(Boolean),
		);
		const evidence = trace.filter((t) => watch.has(t.value));
		return {
			id: row.id,
			group: row.group,
			actual,
			...judged,
			evidence,
			existing: actual.tags.filter((v) => vocabulary.has(v)),
		};
	});
}

function differences(prev, next) {
	if (!prev) {
		return [];
	}
	const diff = (a, b) => a.filter((tag) => !b.includes(tag));
	const changes = (a, b) => [
		...diff(a.correct, b.correct).map((tag) => "потерян #" + tag),
		...diff(b.forbidden, a.forbidden).map((tag) => "запрещён #" + tag),
		...(!a.typeError && b.typeError ? ["ошибка type"] : []),
		...(b.violations > a.violations ? ["нарушение настроек"] : []),
	];
	return changes(prev, next);
}
const runs = {};
let regressions = 0;
for (const [name, suite] of Object.entries(suites)) {
	const ids = suite.cases.map((row) => row.id);
	if (unique(ids).length !== ids.length) {
		throw new Error("Повтор id");
	}
	for (const row of suite.cases) {
		const labels = [...row.tags, ...(row.allowed ?? []), ...row.forbidden];
		if (unique(labels).length !== labels.length) {
			throw new Error("Противоречивая разметка " + row.id);
		}
	}
	runs[name] = {};
	for (const mode of modes) {
		const next = evaluate(suite, mode);
		runs[name][mode] = next;
		for (const [i, row] of next.entries()) {
			const prev = before?.runs[name][mode][i];
			if (before && prev?.id !== row.id) {
				throw new Error("Несовместимый снимок");
			}
			row.previous = prev?.actual;
			row.priorEvidence = prev?.evidence;
			const loss = differences(prev, row);
			row.regressions = loss;
			regressions += loss.length + row.violations;
		}
	}
}
function summary(rows) {
	const sum = (f) => rows.reduce((n, r) => n + f(r), 0);
	return [
		rows.length,
		sum((r) => r.correct.length),
		sum((r) => r.expected.length),
		sum((r) => r.actual.tags.length),
		sum((r) => r.allowed.length),
		sum((r) => r.forbidden.length),
		sum((r) => r.unknown.length),
		sum((r) => Number(!r.typeError && !!r.expectedType)),
		sum((r) => Number(!!r.expectedType)),
		sum((r) => Number(r.typeError && !!r.actual.type)),
		sum((r) => r.violations),
	];
}
const lines = [
	"# Свойства заметок в Grid Board",
	"",
	profile.model +
		" · " +
		profile.revision.slice(0, 8) +
		" · ru · лимит 5. Только синтетика.",
	"",
	"Сначала собираются примеры, затем рассчитываются предложения. Ожидаемые ответы скрыты. В **cold** убраны примеры, в **existing** доступны значения хранилища, в **only** из явного списка исключено каждое третье значение в порядке появления. В **more** доступны дополнительные варианты из настроек. Для двух ограниченных режимов обязательны лишь доступные значения. Допустимые и неразмеченные теги считаются отдельно. Неразмеченные требуют проверки.",
	"",
	"| Набор | Заметок | Верных тегов | Ожидалось | Предложено | Допустимо | Запрещено | На разбор | Верных типов | Ожидалось типов | Ложных типов | Нарушений |",
	"| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
];
for (const [name, byMode] of Object.entries(runs)) {
	for (const [mode, rows] of Object.entries(byMode)) {
		if (before) {
			lines.push(
				"| " +
					name +
					" " +
					mode +
					" до | " +
					summary(before.runs[name][mode]).join(" | ") +
					" |",
			);
		}
		lines.push(
			"| " + name + " " + mode + " | " + summary(rows).join(" | ") + " |",
		);
		console.log(name, mode, summary(rows).join("/"));
	}
}
const list = (vals) => vals.join(", ") || "—";
const show = (actual) =>
	actual ? list(actual.tags) + " · " + (actual.type ?? "—") : "—";
for (const [name, byMode] of Object.entries(runs)) {
	lines.push(
		"",
		"## " + name + " · auto",
		"",
		"| Сценарий | До | После | Пропущено | Запрещено | На разбор | Ожидаемый тип |",
		"| --- | --- | --- | --- | --- | --- | --- |",
	);
	for (const [i, row] of byMode.auto.entries()) {
		lines.push(
			"| " +
				[
					suites[name].cases[i].title,
					show(row.previous),
					show(row.actual),
					list(row.missing),
					list(row.forbidden),
					list(row.unknown),
					row.expectedType ?? "—",
				]
					.map((t) => t.replaceAll("|", "\\|"))
					.join(" | ") +
				" |",
		);
	}
}
lines.push(
	"",
	"## Потери относительно исходного прогона",
	"",
	before
		? "Учитывается потеря обязательного тега, появление запрещённого, ухудшение типа или нарушение настройки."
		: "Исходный снимок не указан.",
);
if (before) {
	for (const [name, byMode] of Object.entries(runs)) {
		for (const [mode, rows] of Object.entries(byMode)) {
			for (const r of rows.filter((r) => r.regressions.length)) {
				lines.push(
					"- " +
						name +
						" · " +
						mode +
						" · " +
						r.id +
						" — " +
						list(r.regressions),
				);
			}
		}
	}
	if (!regressions) {
		lines.push("Потерь нет.");
	}
}
if (values.save) {
	writeFileSync(values.save, JSON.stringify({ profile, runs }) + "\n");
}
if (values.report) {
	writeFileSync(values.report, lines.join("\n") + "\n");
}

if (values.check && regressions) {
	process.exitCode = 1;
}
