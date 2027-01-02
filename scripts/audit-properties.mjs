import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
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
		baseline: { type: "string", multiple: true },
		report: { type: "string" },
		limit: { type: "string" },
		check: { type: "boolean" },
		control: { type: "boolean" },
		"review-off": { type: "boolean" },
		"compare-review": { type: "boolean" },
	},
});
const [baseline] = values.baseline ?? [];
if (values.baseline && (values.baseline.length !== 1 || !baseline)) {
	throw new Error("Укажите один файл для --baseline");
}
if (values.check && !baseline) {
	throw new Error("--check требует --baseline");
}
if (values["compare-review"] && !baseline) {
	throw new Error("--compare-review требует --baseline");
}
const paths = [values.save, baseline, values.report]
	.filter(Boolean)
	.map((path) => resolve(path));
if (new Set(paths).size !== paths.length) {
	throw new Error("Используйте разные файлы для снимков и отчёта");
}
const { api, encoder } = await propertyEngine(directory);
const limit = Number(values.limit ?? api.defaultTagLimit);
if (!Number.isSafeInteger(limit) || limit < 1) {
	throw new Error("--limit должен быть целым положительным числом");
}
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
const active = api.propertyProfile("blink");
const tags = values["review-off"]
	? { ...active, review: { rule: "off" } }
	: active;
const digest = (settings) =>
	createHash("sha256").update(JSON.stringify(settings)).digest("hex");
const profile = {
	additional,
	version: 2,
	model: api.MODEL,
	revision: api.BLINK.revision,
	encoding: api.BLINK_ENCODING,
	tags,
	profileHash: digest(tags),
	language: "ru",
	limit,
	modes,
	suites,
};
function validReview(review) {
	if (review?.rule === "off") {
		return Object.keys(review).length === 1;
	}
	if (!["median", "capped"].includes(review?.rule)) {
		return false;
	}
	const counts = ["minExamples", "maxExamples", "minVotes"];
	const weights = ["share", "nameGap"];
	if (review.rule === "capped") {
		weights.push("maxName", "maxScore");
	}
	return (
		Object.keys(review).length === counts.length + weights.length + 1 &&
		counts.every(
			(key) => Number.isSafeInteger(review[key]) && review[key] >= 0,
		) &&
		review.minExamples <= review.maxExamples &&
		weights.every((key) => Number.isFinite(review[key])) &&
		review.share >= 0 &&
		review.share <= 1
	);
}
function comparable(snapshot) {
	if (
		!validReview(snapshot?.tags?.review) ||
		snapshot.profileHash !== digest(snapshot.tags)
	) {
		throw new Error(
			"Снимок без проверенного профиля тегов. Повторите исходный замер.",
		);
	}
	if (!values["compare-review"]) {
		return snapshot;
	}
	return {
		...snapshot,
		profileHash: undefined,
		tags: { ...snapshot.tags, review: undefined },
	};
}
/** Check the entire snapshot before scoring any targets or writing output. */
function readBaseline(path) {
	const snapshot = JSON.parse(readFileSync(path, "utf8"));
	if (
		!isDeepStrictEqual(
			comparable(snapshot?.profile),
			comparable(JSON.parse(JSON.stringify(profile))),
		)
	) {
		throw new Error(
			"Состав набора, параметры или модель изменились. Повторите исходный замер.",
		);
	}
	const keysMatch = (obj, keys) =>
		obj && isDeepStrictEqual(Object.keys(obj).sort(), [...keys].sort());
	if (!keysMatch(snapshot.runs, Object.keys(suites))) {
		throw new Error("Несовместимый набор результатов в исходном снимке");
	}
	for (const [name, { cases }] of Object.entries(suites)) {
		const runs = snapshot.runs[name];
		if (!keysMatch(runs, modes)) {
			throw new Error("Несовместимые режимы в исходном снимке " + name);
		}
		for (const mode of modes) {
			const rows = runs[mode];
			if (!Array.isArray(rows) || rows.length !== cases.length) {
				throw new Error(
					`Неверное число строк в исходном снимке ${name} / ${mode}`,
				);
			}
			const { vocabulary, types } = inputs(suites[name], mode);
			for (const [i, { id, title }] of cases.entries()) {
				const row = rows[i];
				if (
					row?.id !== id ||
					row.actual?.path !== title + ".md" ||
					!Array.isArray(row.actual.tags) ||
					!row.actual.tags.every((v) => typeof v === "string") ||
					(row.actual.type != null &&
						typeof row.actual.type !== "string") ||
					!isDeepStrictEqual(
						row.recommended,
						api.recommendedTags(row.actual),
					) ||
					!Object.entries(
						classify(cases[i], row.actual, mode, vocabulary, types),
					).every(([key, value]) =>
						isDeepStrictEqual(value, row[key]),
					)
				) {
					throw new Error(
						`Повреждена строка исходного снимка ${name} / ${mode} / ${id}`,
					);
				}
			}
		}
	}
	return snapshot;
}
const before = baseline ? readBaseline(baseline) : undefined;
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
			actual.tags.length >
				Math.max(
					0,
					profile.limit - unique((row.old ?? []).map(norm)).length,
				) ||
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
function inputs({ examples, cases }, mode) {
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
	return { training, vault, vocabulary, types };
}
function evaluate(suite, mode) {
	const { cases } = suite;
	const { training, vault, vocabulary, types } = inputs(suite, mode);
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
		profile.tags,
	);
	for (const item of vault) {
		ranker.add(item);
	}
	const refresh = new Set(ranker.prepare());
	for (const item of vault) {
		if (refresh.has(item.doc.path)) {
			ranker.refresh(item);
		}
	}
	// Count the same preview rows as the plugin, but score only the targets.
	const traces = [];
	const results = vault.map((item, i) => {
		trace = [];
		const result = ranker.suggest(item);
		if (i >= training.length) {
			traces.push(trace);
		}
		return result;
	});
	api.finalizeTagReview(results, profile.tags.review);
	return cases.map((row, i) => {
		const actual = results[training.length + i];
		const trace = traces[i];
		const judged = classify(row, actual, mode, vocabulary, types);
		const recommended = api.recommendedTags(actual);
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
			recommended,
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
		...a.correct
			.filter(
				(tag) =>
					a.recommended.includes(tag) &&
					b.correct.includes(tag) &&
					!b.recommended.includes(tag),
			)
			.map((tag) => "снята отметка #" + tag),
		...b.forbidden
			.filter(
				(tag) =>
					b.recommended.includes(tag) &&
					a.forbidden.includes(tag) &&
					!a.recommended.includes(tag),
			)
			.map((tag) => "добавлена отметка запрещённого #" + tag),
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
			row.previous = prev?.actual;
			row.previousRecommended = prev?.recommended;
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
		sum((r) => r.recommended.length),
		sum(
			(r) =>
				r.correct.filter((tag) => r.recommended.includes(tag)).length,
		),
		sum(
			(r) =>
				r.recommended.filter(
					(tag) =>
						!r.allowed.includes(tag) && !r.correct.includes(tag),
				).length,
		),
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
		` · ru · общий лимит тегов ${limit}. Только синтетика.`,
	"Профиль тегов " +
		(before ? before.profile.profileHash.slice(0, 12) + " → " : "") +
		profile.profileHash.slice(0, 12) +
		". Лишние отметки включают запрещённые и неразмеченные значения.",
	"",
	"Сначала собираются примеры, затем рассчитываются предложения. Ожидаемые ответы скрыты. В **cold** убраны примеры, в **existing** доступны значения хранилища, в **only** из явного списка исключено каждое третье значение в порядке появления. В **more** доступны дополнительные варианты из настроек. Для двух ограниченных режимов обязательны лишь доступные значения. Допустимые и неразмеченные теги считаются отдельно. Неразмеченные требуют проверки.",
	"",
	"| Набор | Заметок | Верных тегов | Ожидалось | Предложено | Отмечено | Верных отметок | Лишних отметок | Допустимо | Запрещено | На разбор | Верных типов | Ожидалось типов | Ложных типов | Нарушений |",
	"| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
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
		"| Сценарий | Предложено до · тип | Отмечено до | Предложено после · тип | Отмечено после | Пропущено | Запрещено | На разбор | Ожидаемый тип |",
		"| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
	);
	for (const [i, row] of byMode.auto.entries()) {
		lines.push(
			"| " +
				[
					suites[name].cases[i].title,
					show(row.previous),
					list(row.previousRecommended ?? []),
					show(row.actual),
					list(row.recommended),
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
		? "Учитываются потери обязательных тегов и отметок, новые запрещённые теги и отметки, ухудшение типа и нарушения настроек."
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
