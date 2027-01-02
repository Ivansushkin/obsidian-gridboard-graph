import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { controlScenarios, searchScenarios } from "./search-scenarios.mjs";

const modes = { text: "По тексту", hybrid: "Гибридный", semantic: "По смыслу" };
const groups = {
	text: "Текст",
	literal: "Точные условия",
	semantic: "Смысл",
	passage: "Фрагменты",
	cross: "Разные языки",
	ranking: "Порядок",
	metadata: "Поля",
	morphology: "Словоформы",
	layout: "Раскладка",
	typo: "Опечатки",
	negative: "Без ответа",
};
const hash = (value) =>
	createHash("sha256").update(JSON.stringify(value)).digest("hex");
const pos = (list, path) => list.findIndex((h) => h.path === path) + 1 || null;
const grade = (c, path) =>
	c.targets.includes(path) ? 2 : c.related.includes(path) ? 1 : 0;
const relevant = (c) => [...c.targets, ...c.related];
const decimal = (n) => n.toFixed(3).replace(".", ",");

/** Offline fixtures store searchable fields instead of raw Markdown. Give them stable UTF-16 offsets. */
function project(doc) {
	let body = "";
	const fields = doc.fields.map((field) => {
		const offset = body.length;
		body += field.text + "\n";
		return { ...field, offset };
	});
	return { body, projected: { ...doc, fields } };
}

/** Project each used document once per corpus. Keep original fields for diagnostics. */
export function excerptSources(docs) {
	return new Map(docs.map((doc) => [doc.path, { doc }]));
}

/** Only lexical matches and the same model passage can be shared across modes. */
export function queryExcerpts(api, encoder, sources, query, terms, textHits) {
	const paths = new Set(textHits.map((hit) => hit.path));
	const snippets = new Map();
	const anchors = new WeakMap();
	function firstExcerpt(hit, reason, refine) {
		const source = sources.get(hit.path);
		const { body, projected } = (source.projection ??= project(source.doc));
		if (paths.has(hit.path) && !snippets.has(hit.path)) {
			snippets.set(hit.path, api.searchMatches(terms, projected));
		}
		const text = snippets.get(hit.path) ?? [];
		if (reason && !anchors.has(reason)) {
			anchors.set(
				reason,
				api.bestExcerpt(encoder, projected, query, reason.passage),
			);
		}
		const {
			matches,
			semantic,
			anchor,
			refine: eligible,
		} = api.prepareHybridExcerpt(
			query,
			terms,
			hit,
			text,
			reason,
			anchors.get(reason),
			body,
		);
		const first = matches[0]?.text ?? "";
		const span =
			refine && eligible
				? api.selectSearchExcerpt(encoder, projected, query, anchor)
				: undefined;
		const excerpt = span
			? (api.promoteExcerpt(matches, span, body, !!reason)[0]?.text ??
				first)
			: first;
		return { excerpt, semanticExcerpt: semantic?.text };
	}
	return { firstExcerpt, paths };
}

/** Reproduce the renderer's order of excerpts without filesystem or UI access. */
function evaluate({ api, encoder, features }, lexical, name, { docs, cases }) {
	const search = lexical(api, docs);
	const sources = excerptSources(docs);
	const vectors = docs
		.filter((doc) => api.isSemanticFile(doc.path, doc.kind === "file"))
		.map((doc) => ({ path: doc.path, stamp: "", ...features(doc) }));
	const byPath = new Map(vectors.map((v) => [v.path, v]));
	const ids = new Set();
	if (sources.size !== docs.length) {
		throw new Error("Duplicate synthetic document");
	}
	const rows = cases.map(
		({
			id,
			query,
			group,
			targets,
			excerpt,
			related = [],
			forbidden = [],
		}) => {
			id ??= group + "-" + hash(query).slice(0, 10);
			const labels = [...targets, ...related, ...forbidden];
			if (
				ids.has(id) ||
				new Set(labels).size !== labels.length ||
				labels.some((p) => !sources.has(p)) ||
				targets.some(
					(p) =>
						excerpt &&
						![
							p,
							...sources.get(p).doc.fields.map((f) => f.text),
						].some((t) => t.includes(excerpt)),
				)
			) {
				throw new Error("Invalid synthetic labels: " + id);
			}
			ids.add(id);
			const terms = api.parseQuery(query);
			const { raw, text, allowed } = search(terms, query);
			const v = api.allowSemantic(query, terms, api.defaultAiSearch)
				? encoder.encode(query, "query")
				: undefined;
			const candidates = api.rankSemantic(v, vectors);
			const { firstExcerpt, paths } = queryExcerpts(
				api,
				encoder,
				sources,
				query,
				terms,
				text,
			);
			// Projected offsets can change deduplication. Judge availability on the original fields.
			const snippets = new Map();
			if (excerpt) {
				for (const path of targets) {
					if (paths.has(path)) {
						snippets.set(
							path,
							api.searchMatches(terms, sources.get(path).doc),
						);
					}
				}
			}
			const results = {};
			for (const mode of Object.keys(modes)) {
				const options = {
					...api.defaultAiSearch,
					aiSearchMode: mode === "text" ? "textOnly" : mode,
				};
				const use = api.allowSemantic(query, terms, options);
				const hybrid = use && options.aiSearchMode === "hybrid";
				const merged = use
					? api.mergeHits(
							query,
							text,
							candidates,
							options,
							hybrid ? allowed : undefined,
						)
					: { hits: text, reasons: new Map() };
				const hits = merged.hits.map((hit, index) => {
					const reason = merged.reasons.get(hit);
					const hasText = paths.has(hit.path);
					return {
						path: hit.path,
						source: reason
							? hybrid && hasText
								? "both"
								: "semantic"
							: "text",
						...firstExcerpt(
							hit,
							reason,
							hybrid && index < api.EXCERPT_WINDOW,
						),
						similarity: reason?.similarity,
					};
				});
				const diagnostics = [...targets, ...related].map((path) => {
					const position = pos(hits, path);
					const doc = byPath.get(path);
					const hit = position && hits[position - 1];
					const similarity =
						use && v && doc
							? api.passageScore(v, doc).similarity
							: undefined;
					const lexicalRank = pos(text, path);
					const candidateRank = use ? pos(candidates, path) : null;
					const stages = [];
					if (!position && hybrid && allowed && !allowed.has(path)) {
						stages.push("нет точного номера");
					} else if (!position) {
						if (!use || mode !== "semantic") {
							stages.push(
								pos(raw, path)
									? "не прошёл буквальную проверку"
									: "нет текстового кандидата",
							);
						}
						if (use) {
							if (!v || !doc) {
								stages.push("нет вектора");
							} else if (!candidateRank) {
								stages.push("ниже порога кандидатов");
							} else {
								stages.push(
									"отсечён при объединении или лимитом",
								);
							}
						}
					} else if (position > 8) {
						stages.push("ниже восьмого места");
					}
					const check = excerpt && targets.includes(path);
					const first = check
						? !!hit?.excerpt.includes(excerpt)
						: undefined;
					const available = check
						? !!(
								hit &&
								(first ||
									hit.semanticExcerpt?.includes(excerpt) ||
									snippets
										.get(path)
										?.some((t) => t.text.includes(excerpt)))
							)
						: undefined;
					if (position && position <= 8 && first === false) {
						stages.push(
							available
								? "отрывок ниже первого"
								: "нет нужного отрывка",
						);
					}
					return {
						path,
						position,
						stage: stages.join(" + ") || "найден",
						first,
						available,
						similarity,
						lexicalRank,
						candidateRank,
					};
				});
				results[mode] = {
					fallback: !use && mode !== "text",
					hits,
					diagnostics,
				};
			}
			return {
				id,
				group,
				query,
				targets,
				excerpt,
				related,
				forbidden,
				results,
			};
		},
	);
	return { name, fingerprint: hash({ docs, cases }), docs, cases: rows };
}

function metrics(c, mode) {
	const { hits, diagnostics } = c.results[mode];
	const head = hits.slice(0, 8).map((h) => h.path);
	const gain = (list) =>
		list
			.slice(0, 5)
			.reduce(
				(sum, path, i) =>
					sum + (2 ** grade(c, path) - 1) / Math.log2(i + 2),
				0,
			);
	const error = head.filter((path) => !grade(c, path));
	const evidence = diagnostics.filter(
		(d) => d.first !== undefined && d.position && d.position <= 8,
	);
	return {
		top1: +head.slice(0, 1).some((p) => c.targets.includes(p)),
		top3: +head.slice(0, 3).some((p) => c.targets.includes(p)),
		top8: +head.some((p) => c.targets.includes(p)),
		recall: head.filter((p) => c.targets.includes(p)).length,
		ndcg: c.targets.length ? gain(head) / gain(relevant(c)) : 0,
		false8: error.length,
		false3: head.slice(0, 3).filter((p) => !grade(c, p)).length,
		slots: head.length,
		forbidden: head.filter((p) => c.forbidden.includes(p)).length,
		evidence: evidence.length,
		first: evidence.filter((d) => d.first).length,
		available: evidence.filter((d) => d.available).length,
	};
}

function summary(rows, mode) {
	const positive = rows.filter((c) => c.targets.length);
	const data = positive.map((c) => metrics(c, mode));
	const sum = (k) => data.reduce((n, r) => n + r[k], 0);
	const failures = rows.filter(
		(c) => !c.targets.length && c.results[mode].hits.length,
	).length;
	const count = positive.length;
	const negative = rows.length - count;
	const evidence = positive.reduce(
		(n, c) => n + (c.excerpt ? c.targets.length : 0),
		0,
	);
	return [
		count,
		count ? [sum("top1"), sum("top3"), sum("top8")].join(" / ") : "—",
		count
			? sum("recall") +
				"/" +
				positive.reduce((n, c) => n + c.targets.length, 0)
			: "—",
		count ? decimal(sum("ndcg") / count) : "—",
		count ? sum("false3") + " / " + sum("false8") : "—",
		sum("slots"),
		sum("forbidden"),
		negative ? failures + "/" + negative : "—",
		evidence
			? [sum("first"), sum("available"), sum("evidence"), evidence].join(
					" / ",
				)
			: "—",
		rows.filter((c) => c.results[mode].fallback).length,
	];
}

function snapshot(model, lexical) {
	const { api } = model;
	return {
		version: 1,
		model: api.MODEL,
		revision: api.BLINK.revision,
		encoding: api.BLINK_ENCODING,
		options: api.defaultAiSearch,
		ranking: api.searchProfiles.blink,
		words: api.WINDOW_WORDS,
		suites: [
			evaluate(model, lexical, "development", searchScenarios()),
			evaluate(model, lexical, "control", controlScenarios()),
		],
	};
}

/** Compare the same synthetic queries even when the model or thresholds change. */
function comparison(suite, old) {
	if (!old) {
		return [
			"Снимок предыдущего прогона не указан. Этот отчёт можно использовать как исходный вместе с сохранённым JSON.",
		];
	}
	if (suite.fingerprint !== old.fingerprint) {
		throw new Error("Cannot compare different synthetic corpora or labels");
	}
	const previous = new Map(old.cases.map((c) => [c.id, c]));
	const changes = [];
	let regressions = 0;
	for (const item of suite.cases) {
		const before = previous.get(item.id);
		if (!before) {
			throw new Error("Missing case in baseline");
		}
		for (const [key, label] of Object.entries(modes)) {
			const oldResult = before.results[key],
				result = item.results[key];
			const b = metrics(before, key),
				a = metrics(item, key);
			const gains = [],
				losses = [];
			for (const d of result.diagnostics) {
				const prev = oldResult.diagnostics.find(
					(t) => t.path === d.path,
				);
				const from = prev.position ?? Infinity,
					to = d.position ?? Infinity;
				if (from !== to) {
					(from < to ? losses : gains).push(
						d.path +
							" " +
							(prev.position ?? "—") +
							" → " +
							(d.position ?? "—"),
					);
				}
			}
			for (const [k, name, sign] of [
				["ndcg", "nDCG", 1],
				["false3", "лишних в тройке", -1],
				["false8", "лишних в восьмёрке", -1],
				["forbidden", "контрпримеров", -1],
				["first", "первых отрывков", 1],
				["available", "доступных отрывков", 1],
			]) {
				if (a[k] !== b[k]) {
					((a[k] - b[k]) * sign < 0 ? losses : gains).push(
						name + " " + decimal(b[k]) + " → " + decimal(a[k]),
					);
				}
			}
			const same = (head) =>
				head.hits
					.slice(0, 8)
					.map((h) => [h.path, h.excerpt, h.semanticExcerpt]);
			if (
				losses.length ||
				gains.length ||
				hash(same(oldResult)) !== hash(same(result))
			) {
				regressions += Number(losses.length > 0);
				changes.push([
					item.query,
					label,
					losses.join(", ") || "—",
					gains.join(", ") ||
						(!losses.length ? "изменилась выдача" : "—"),
				]);
			}
		}
	}
	return [
		`Число изменившихся пар «запрос и режим» — ${changes.length}. Из них с потерями хотя бы по одному критерию — ${regressions}.`,
		...(changes.length
			? [
					"",
					...table(
						["Запрос", "Режим", "Потери", "Изменения и выигрыши"],
						changes,
					),
				]
			: []),
	];
}

const safe = (value) =>
	String(value).replaceAll("|", "\\|").replaceAll("\n", " ");
function table(header, rows) {
	return [header, header.map(() => "---"), ...rows].map(
		(row) => "| " + row.map(safe).join(" | ") + " |",
	);
}
const names = { text: "Т", semantic: "С", both: "ТС" };

function markdown(snapshot, baseline) {
	const { ranking } = snapshot;
	const lines = [
		"# Проверка поиска Grid Board",
		"",
		`${snapshot.model}, ревизия \`${snapshot.revision}\`. Окно ${snapshot.words} слов. Базовое влияние модели в гибридном режиме ${ranking.weight * 100} %. Для вопросов вес растёт до ${ranking.question * 100} или ${ranking.confident * 100} %. Порог показа ${decimal(ranking.candidate)}, порог участия в ранжировании ${decimal(ranking.minimum)}. Приоритет точного имени ${snapshot.options.aiSearchPreferExact ? "включён" : "выключен"}.`,
		"",
		"Стенд запускает локальные алгоритмы плагина с проверенной моделью на двух независимых синтетических хранилищах. Время ответа интерфейса, актуальность при изменениях и видимость элементов в Obsidian здесь не проверяются.",
		"",
		"## Как читать результаты",
		"",
		"- N — число запросов с ответом. В тройке 1 / 3 / 8 указано число таких запросов хотя бы с одной основной целью на соответствующей глубине. Полнота показывает число найденных основных документов в восьмёрке из всех ожидаемых.",
		"- Для nDCG@5 основная цель получает оценку 2, дополнительная 1, остальные 0. Выигрыш равен 2 в степени оценки минус 1. В среднем учтены только запросы с ответом.",
		"- Лишние — нерелевантные документы в первой тройке и восьмёрке по положительным запросам. Слоты — все фактически занятые позиции в этих восьмёрках. Ловушки — отдельно отмеченные контрпримеры среди лишних. Ложные ответы — отрицательные запросы с хотя бы одной строкой.",
		"- Отрывки — контрольная фраза видна в первом отрывке / доступна среди всех / нужный документ попал в восьмёрку / всего целей с разметкой фрагмента. Так можно отличить потерю документа от неудачного выбора отрывка. Проверяется точное вхождение заранее отмеченной части текста.",
		"- Обход — сколько запросов в выбранном режиме фактически выполнились по тексту из-за кавычек или буквальных условий. Они учитываются в пользовательском режиме и отдельно исключаются из строки «с вызовом модели». Т — текст, С — смысл, ТС — оба источника.",
		"",
	];
	if (baseline) {
		lines.push(
			`Предыдущий прогон использовал ${safe(baseline.model)}, ревизия ${safe(baseline.revision)}. Настройки и пороги ${hash([snapshot.options, snapshot.words, snapshot.ranking]) === hash([baseline.options, baseline.words, baseline.ranking]) ? "совпадают" : "отличаются, учитывайте это при сравнении"}.`,
			"",
		);
	}
	for (const suite of snapshot.suites) {
		const { cases, docs } = suite;
		const title =
			suite.name === "development" ? "Настройка" : "Независимый контроль";
		const old = baseline?.suites.find((s) => s.name === suite.name);
		if (baseline && !old) {
			throw new Error("Incomplete comparison file");
		}
		lines.push(
			"## " + title,
			"",
			`${docs.length} документов, ${cases.length} запросов. Идентификатор разметки \`${suite.fingerprint.slice(0, 12)}\`.`,
			"",
		);
		const rows = [];
		for (const [group, list] of [
			["Все", cases],
			...Object.entries(Object.groupBy(cases, (c) => c.group)),
		]) {
			for (const [mode, label] of Object.entries(modes)) {
				rows.push([
					groups[group] ?? group,
					label,
					...summary(list, mode),
				]);
				if (group === "Все" && mode !== "text") {
					rows.push([
						"С вызовом модели",
						label,
						...summary(
							list.filter((c) => !c.results[mode].fallback),
							mode,
						),
					]);
				}
			}
		}
		lines.push(
			...table(
				[
					"Группа",
					"Режим",
					"N",
					"1 / 3 / 8",
					"Полнота",
					"nDCG@5",
					"Лишние 3 / 8",
					"Слоты",
					"Ловушки",
					"Ложные ответы",
					"Отрывки",
					"Обход",
				],
				rows,
			),
			"",
			"### Сравнение с предыдущим запуском",
			"",
			...comparison(suite, old),
			"",
		);
		const failures = [],
			distractions = [];
		for (const c of cases) {
			for (const [mode, label] of Object.entries(modes)) {
				const { hits, diagnostics } = c.results[mode];
				if (c.targets.length) {
					for (const [i, h] of hits.slice(0, 8).entries()) {
						if (
							(i === 0 && !grade(c, h.path)) ||
							c.forbidden.includes(h.path)
						) {
							distractions.push([
								c.query,
								label,
								i + 1,
								h.path,
								names[h.source],
								h.similarity === undefined
									? "—"
									: decimal(h.similarity),
								h.excerpt.slice(0, 110),
							]);
						}
					}
				}
				for (const d of diagnostics.filter(
					(d) => d.stage !== "найден",
				)) {
					const h = hits.find((h) => h.path === d.path);
					failures.push([
						c.query,
						label,
						d.path,
						d.stage,
						d.lexicalRank ?? "—",
						d.candidateRank ?? "—",
						d.similarity === undefined
							? "—"
							: decimal(d.similarity),
						d.position ?? "—",
						h?.excerpt?.slice(0, 110) ?? "—",
					]);
				}
				if (!c.targets.length && hits.length) {
					failures.push([
						c.query,
						label,
						hits[0].path,
						"ложный ответ",
						"—",
						"—",
						"—",
						1,
						hits[0].excerpt.slice(0, 110),
					]);
				}
			}
		}
		lines.push(
			"### Пропущенные цели, неверные отрывки и ложные ответы",
			"",
			"Т и С в таблице — позиции в текстовой выдаче после проверки и среди смысловых кандидатов до рабочего порога. Сходство приведено даже при отсеве. Дополнительные цели также видны в диагностике.",
			"",
			...table(
				[
					"Запрос",
					"Режим",
					"Документ",
					"Причина",
					"Т",
					"С",
					"Сходство",
					"Итог",
					"Первый отрывок",
				],
				failures,
			),
			"",
			"### Лишние документы при наличии правильного ответа",
			"",
			"Здесь собраны все ошибочные первые места и отмеченные заранее ловушки из первой восьмёрки. Полная разметка остальных выданных документов приведена ниже.",
			"",
			...table(
				[
					"Запрос",
					"Режим",
					"Место",
					"Лишний документ",
					"Источник",
					"Сходство",
					"Первый отрывок",
				],
				distractions,
			),
			"",
			"### Выдача по запросам",
			"",
			"Знак + отмечает основные цели, знак ~ — дополнительные, ! — заданные ловушки, − — прочие лишние документы. Показаны первые восемь строк. В скобках после источника указано сходство с запросом, если оно участвовало в выдаче.",
			"",
		);
		for (const c of cases) {
			lines.push(
				"#### " + c.query + " · " + c.id,
				"",
				"Ожидается " +
					(c.targets.join(", ") || "пустая выдача") +
					(c.related.length
						? ". Также полезны " + c.related.join(", ")
						: "") +
					(c.forbidden.length
						? ". Ловушки — " + c.forbidden.join(", ")
						: "") +
					(c.excerpt
						? ". Контрольный фрагмент «" + c.excerpt + "»"
						: "") +
					".",
				"",
			);
			for (const [mode, label] of Object.entries(modes)) {
				const { hits, fallback } = c.results[mode];
				lines.push(
					"- **" +
						label +
						(fallback ? " (обход)" : "") +
						"** " +
						(hits
							.slice(0, 8)
							.map(
								(h) =>
									(c.targets.includes(h.path)
										? "+"
										: c.related.includes(h.path)
											? "~"
											: c.forbidden.includes(h.path)
												? "!"
												: "−") +
									h.path +
									" (" +
									names[h.source] +
									(h.similarity === undefined
										? ""
										: " " + decimal(h.similarity)) +
									")",
							)
							.join(" · ") || "пусто"),
				);
			}
			lines.push("");
		}
	}
	return lines.join("\n") + "\n";
}

/** Never enable path-level reporting for an externally supplied corpus. */
export async function writeEvaluation(model, lexical, args) {
	const flags = new Map();
	for (let i = 0; i < args.length; i += 2) {
		if (
			!["--save", "--report", "--compare"].includes(args[i]) ||
			!args[i + 1] ||
			args[i + 1].startsWith("--") ||
			flags.has(args[i])
		) {
			throw new Error(
				"Expected --report result.md / --save result.json / --compare previous.json",
			);
		}
		flags.set(args[i], resolve(args[i + 1]));
	}
	if (new Set(flags.values()).size !== flags.size) {
		throw new Error(
			"Specify distinct paths for the baseline, snapshot and report",
		);
	}
	const previous = flags.has("--compare")
		? JSON.parse(readFileSync(flags.get("--compare"), "utf8"))
		: undefined;
	if (previous && previous.version !== 1) {
		throw new Error("Unsupported baseline schema");
	}
	const data = snapshot(model, lexical);
	const output = markdown(data, previous);
	if (flags.has("--save")) {
		writeFileSync(
			flags.get("--save"),
			JSON.stringify(data, null, 2) + "\n",
		);
	}
	if (flags.has("--report")) {
		writeFileSync(flags.get("--report"), output);
	} else {
		console.log(output);
	}
}
