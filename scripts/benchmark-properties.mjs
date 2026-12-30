// node scripts/benchmark-properties.mjs <pinned Blink directory> [--tune] [--details] [--trace] [--compare] [--scale=10000]
// All notes are synthetic. Labels are withheld when ranking and matched literally.
import { propertyEngine } from "./property-engine.mjs";
const { api, encoder } = await propertyEngine(process.argv[2]);

const examples = [
	[
		"Coffee brewing",
		"How to brew coffee using a filter and hot water.",
		"coffee",
		"guide",
	],
	[
		"Pour over",
		"Step by step guide to grinding coffee beans.",
		"coffee",
		"guide",
	],
	[
		"Vegetable soup",
		"Recipe with ingredients, quantities and cooking instructions.",
		"cooking",
		"recipe",
	],
	[
		"Bread",
		"Mix flour and water. Let the dough rise, bake for 25 minutes.",
		"cooking",
		"recipe",
	],
	[
		"Kitchen renovation",
		"Calculate expenses for installing kitchen cabinets.",
		"renovation kitchen",
		"estimate",
	],
	[
		"Flooring",
		"Labour and material costs for a kitchen renovation.",
		"renovation kitchen",
		"estimate",
	],
	[
		"City tour",
		"Travel to Paris by train, check in, then visit the museum.",
		"travel",
		"itinerary",
	],
	[
		"Rome",
		"A week in Italy. Day one arrival. Day two walking tour.",
		"travel",
		"itinerary",
	],
	[
		"Restore files",
		"How to restore files from a backup archive.",
		"backup",
		"guide",
	],
	[
		"Snapshots",
		"Configure an external disk to save a nightly backup.",
		"backup",
		"guide",
	],
];

// Tune on one collection. Keep the second collection separate for evaluation.
const tune = [
	[
		"Coffee guide",
		"How to brew coffee with a paper filter and a kettle.",
		"coffee",
		"guide",
	],
	[
		"Bread recipe",
		"Bread made with flour and yeast. Let it rise before baking.",
		"cooking",
		"recipe",
		"bread",
	],
	[
		"Renovation estimate",
		"Kitchen renovation costs, estimate of expenses for materials and labour.",
		"renovation kitchen",
		"estimate",
	],
	[
		"Travel itinerary",
		"Visit Rome by train. Day one, check in to the hotel. Day two, museum.",
		"travel",
		"itinerary",
	],
	[
		"Archive",
		"Restore lost documents from a backup copy on an external disk.",
		"backup",
		"",
	],
	[
		"Смета",
		"Стоимость ремонта кухни с учётом покупки мебели и работы мастера.",
		"renovation kitchen furniture",
		"estimate",
	],
	[
		"Volcanoes",
		"Volcanoes erupt when pressure in the magma chamber increases.",
		"science nature",
		"",
		"volcanoes",
	],
	[
		"Chess",
		"A chess opening determines the positions of the pieces in a chess game.",
		"",
		"",
		"chess",
	],
	["Notes", "First line. Second line. End.", "", ""],
];
const check = [
	[
		"Cold brew",
		"Steep the ground coffee beans overnight and strain out the grounds.",
		"coffee",
		"recipe",
		"cold-brew",
	],
	[
		"Pancakes",
		"Pancakes recipe. Mix eggs, milk and flour. Cook pancakes in a hot pan.",
		"cooking",
		"recipe",
		"pancakes",
	],
	[
		"Kitchen",
		"Estimated price for replacing the floor and renovating old kitchen cabinets.",
		"kitchen renovation furniture",
		"estimate",
	],
	[
		"Travel plan",
		"A travel plan for three days in Spain. Day one in Madrid, day two in Toledo and day three in Barcelona.",
		"travel",
		"plan",
	],
	[
		"Recovery guide",
		"How to recover yesterday's database copy after a disk failure.",
		"backup data",
		"guide",
	],
	[
		"Поездка",
		"Маршрут на неделю по городам Италии. Первый день в Милане, затем два дня в Венеции.",
		"travel",
		"itinerary",
	],
	[
		"Astronomy",
		"Observational astronomy studies distant stars. Astronomy also covers planets and galaxies.",
		"science",
		"",
		"astronomy",
	],
	[
		"Pottery",
		"Pottery is made of clay. Fire the pottery after decorating the surface.",
		"art",
		"",
		"pottery",
	],
	["Draft", "To be filled in later.", "", ""],
];

function note([title, body, tags, type], labeled = false) {
	const path = title + ".md";
	return {
		doc: { path, kind: "file", fields: api.extractFields(path, body) },
		tags: labeled ? tags.split(" ") : [],
		type: labeled ? type : undefined,
	};
}
function evaluate(dataset, mode) {
	const learned = mode === "existing";
	const vocabulary = (i) =>
		new Set(examples.flatMap((row) => row[i].split(" ")));
	const source = (i) => ({
		mode,
		values: mode === "only" ? [...vocabulary(i)] : [],
	});
	const ranker = new api.PropertyRanker(encoder, {
		language: "en",
		limit: 5,
		tags: source(2),
		type: source(3),
	});
	if (learned) {
		for (const row of examples) {
			ranker.add(note(row, true));
		}
	}
	const tags = vocabulary(2);
	const types = vocabulary(3);
	const counts = { notes: dataset.length, withSuggestions: 0 };
	function score(group, actual, expected) {
		const bucket = (counts[group] ??= {
			matched: 0,
			offered: 0,
			expected: 0,
		});
		bucket.expected += expected.length;
		bucket.offered += actual.length;
		bucket.matched += actual.filter((item) =>
			expected.includes(item),
		).length;
	}
	for (const row of dataset) {
		const target = note(row);
		const result = ranker.suggest(target);
		if (result.tags.length || result.type) {
			counts.withSuggestions++;
		}
		if (process.argv.includes("--details")) {
			console.log(row[0], result.tags, result.type ?? "-");
		}
		const expected = row[2].split(" ").filter(Boolean);
		const isOpen = mode === "auto";
		if (isOpen) {
			const words = new Set(
				api.analyzeLanguage(target, "en").tags.map((t) => t.value),
			);
			score(
				"dictionary",
				result.tags.filter((t) => words.has(t)),
				expected,
			);
			score(
				"phrases",
				result.tags.filter((t) => !words.has(t)),
				row[4] ? [row[4]] : [],
			);
		} else {
			score(
				"tags",
				result.tags,
				expected.filter((t) => tags.has(t)),
			);
		}
		score(
			"type",
			result.type ? [result.type] : [],
			row[3] && (isOpen || types.has(row[3])) ? [row[3]] : [],
		);
	}
	return counts;
}
// Markdown tables and generic verbs can look similar across unrelated subjects.
// Evaluate both passes, including vault examples in automatic mode.
function checkConfusions(mode) {
	const hardware = "ford авто техника аудио";
	const electrical = "ремонт электрика квартира";
	const training = [
		[
			"Сборка ПК",
			"| Деталь | Стоимость |\n|---|---|\n| Видеокарта | 55000 |\n| Процессор | 35000 |",
			"пк",
		],
		[
			"Компьютер",
			"| Покупка | Цена |\n|---|---|\n| Блок питания | 5000 |\n| Монитор | 25000 |",
			"пк",
		],
		[
			"Магнитола Ford",
			"Установка магнитолы и подключение аудио в автомобиле",
			hardware,
		],
		[
			"Установка усилителя",
			"Подключение усилителя к магнитоле и динамикам автомобиля Ford",
			hardware,
		],
		[
			"Свет в ванной",
			"Схема подключения освещения и выключателей",
			electrical,
		],
		["Разводка", "Прокладка кабеля и розетки на кухне", electrical],
	];
	const cases = [
		{
			row: [
				"Автокредит — расчёт платежей",
				"| месяц | взнос | остаток |\n|---|---|---|\n| 01 | 300000 | 900000 |\n| 02 | 85000 | 815000 |",
			],
			expected: mode === "auto" ? ["автокредит"] : [],
			exact: true,
		},
		{
			row: [
				"Сборка щитка",
				"Установка и подключение вводного автомата. Схема сборки. Как подключить провода на клеммы.",
				electrical,
			],
			expected: [],
			exact: true,
		},
		{
			row: [
				"Сборка игрового компьютера",
				"Выбор корпуса под видеокарту и процессор, требования к блоку питания.",
			],
			expected: ["пк"],
		},
		{
			row: [
				"Музыка в машине",
				"Установка магнитолы Ford и подключение усилителя.",
			],
			expected: ["ford", "аудио"],
		},
	];
	const ranker = new api.PropertyRanker(encoder, {
		tags: { mode, values: [] },
		language: "auto",
		limit: 5,
	});
	const targets = cases.map(({ row }) => note(row, !!row[2]));
	for (const example of [
		...training.map((row) => note(row, true)),
		...targets,
	]) {
		ranker.add(example);
	}
	for (const [i, { row, expected, exact }] of cases.entries()) {
		const { tags } = ranker.suggest(targets[i]);
		if (process.argv.includes("--details")) {
			console.log(row[0], tags);
		}
		if (
			!expected.every((t) => tags.includes(t)) ||
			(exact && tags.length !== expected.length)
		) {
			throw new Error(`${mode}: ${row[0]} returned [${tags.join(", ")}]`);
		}
	}
	console.log(mode, "topic checks passed", cases.length);
}

// Different subjects with the same purpose and the same subject in different
// formats. Include cases where the right answer is to leave the field empty.
const mixed = [
	[
		"Тестирование приложения",
		"Итоги спринта и результаты тестирования. Завершили тестирование формы входа.",
		"отчёт",
		["тестирование"],
	],
	[
		"Новые комнаты",
		"Сначала сделать пол, потом покрасить стены, через неделю занести мебель.",
		"план",
		["ремонт"],
	],
	[
		"Список покупок",
		"- [ ] Зерновой кофе\n- [ ] Молоко\n- [ ] Хлеб",
		"чек-лист",
		[],
	],
	[
		"Пятничный созвон",
		"Повестка на пятницу. Участники согласовали дату запуска. Решили подключить ещё одного сотрудника.",
		"встреча",
		[],
	],
	[
		"Чечевичный суп",
		"Ингредиенты на четыре порции. Варить чечевицу 20 минут, добавить лук.",
		"рецепт",
		["кулинария"],
	],
	[
		"Железная дорога",
		"День первый — отъезд в Тверь. День второй — поезд в Москву. Отправление утром и прибытие к обеду.",
		"маршрут",
		["путешествия"],
	],
	[
		"Отделка стен",
		"Стоимость материалов. Краска 12 литров, кисти 3 штуки. Итого 4800 рублей.",
		"смета",
		["ремонт"],
	],
	[
		"Лекции по истории",
		"Краткое содержание лекции. Основные тезисы из главы об истории городов.",
		"конспект",
		["история"],
	],
	[
		"Смена пароля",
		"Откройте настройки. Перейдите к разделу безопасности. Введите новый пароль и сохраните.",
		"инструкция",
		[],
	],
	[
		"Сравнение мониторов",
		"Плюсы и минусы двух мониторов. Сравнение мониторов по яркости и цене.",
		"обзор",
		["монитор"],
	],
	[
		"Два протокола",
		"Гипотеза о скорости передачи данных и описание эксперимента. Результаты замеров опубликованы.",
		"исследование",
		["данные"],
	],
	[
		"Вечером",
		"Записываю в дневник впечатления о прошедшем дне и настроение.",
		"дневник",
		[],
	],
	["Памятные даты", "Праздники в июне и июле. Подарки близким.", "", []],
	["Цены в магазине", "Молоко 92 рубля, хлеб 42 рубля.", "", []],
	[
		"Параметры сети",
		"Маска сети и адрес сети для тестового стенда.",
		"",
		["сеть"],
	],
	[
		"Пересадка цветов",
		"Подбор грунта для растений. Освещение и полив растений.",
		"",
		["садоводство", "растение", "освещение"],
	],
	[
		"Обслуживание велосипеда",
		"Размер колёс велосипеда и цепь для велосипеда.",
		"",
		["велосипед"],
	],
	["Продолжение", "Совсем короткая запись.", "", []],
	[
		"График выплат",
		"Выплаты по кредиту. Проценты по кредиту. Досрочное погашение кредита.",
		"",
		["кредит", "финансы"],
	],
	[
		"Аудиотека",
		"Записи концертов. Подборка концертов для прослушивания.",
		"",
		["концерт", "музыка"],
	],
];

// Independent, fixed targets. No vocabulary or examples are learned from these notes.
const holdout = [
	[
		"Ремонт студии",
		"## Пол\nСтоимость ремонта пола и количество досок.\n## Окна\nРемонт окон и монтаж. Итого 25000.\n## Приложение\nИнструкция по настройке роутера. Параметры роутера.",
		"смета",
		["ремонт"],
	],
	[
		"Записи",
		"Справочная информация о текущем состоянии объекта.\n".repeat(155) +
			"## Велосипед\nПодготовка велосипеда. Ремонт велосипеда и обслуживание велосипеда.\nСтоимость работ и количество деталей. Итого 8000.",
		"смета",
		["велосипед", "ремонт"],
	],
	[
		"Домашние данные",
		"## Резервные копии\nОткройте настройки копирования. Выберите диск. Нажмите кнопку создания резервной копии.",
		"инструкция",
		["резервные-копии"],
	],
	[
		"Дача",
		"Полив растений утром. После полива растения укрывают от солнца. Уход за растениями.",
		"",
		["растение", "садоводство", "полив"],
	],
	[
		"Проверка релиза",
		"## Основная часть\n- [ ] Тестирование форм\n- [ ] Тестирование кнопки выхода\n- [ ] Тестирование навигации",
		"чек-лист",
		["тестирование"],
	],
	[
		"Горная дорога",
		"## На машине\nОтправление из Перми. Прибытие в гостиницу. Маршрут через Казань.\n## Далее\nМаршрут к озеру.",
		"маршрут",
		["путешествия"],
	],
	[
		"Проектирование",
		"## Обсуждение\nПовестка созвона и участники. Решили оставить текущие размеры.\n## Ссылки\n[[План переезда]]",
		"встреча",
		[],
	],
	["Понедельник", "На улице дождь. Засыпаю рано.", "", []],
	[
		"Travel records",
		"## Expenses\nTravel costs by day. Price per ticket and total cost of travel.\n## Notes\nTravel expenses by month.",
		"estimate",
		["travel", "budget"],
	],
	[
		"Practice",
		"## Journal\nMood and reflections on practicing the guitar. Today I listened to music and wrote music.",
		"journal",
		["music"],
	],
	[
		"Grinding coffee",
		"## Review\nPros and cons of two different coffee grinders. Comparison of my coffee beans.",
		"review",
		["coffee"],
	],
	[
		"Empty",
		"```md\n# Recipe\nIngredients and cooking instructions.\n```",
		"",
		[],
	],
];

// Separate blind set for the final comparison after checking the title policy.
const blind = [
	[
		"Квартира",
		"## Стены\nРемонт и покраска. Стоимость шпаклёвки и краски.\n## Потолок\nРемонт потолка. Количество материалов, цена и сумма.\n## Оплата\nСумма платежа. Дата платежа.",
		"смета",
		["ремонт", "квартира"],
	],
	[
		"Доходность",
		"Расчёт доходности облигаций. Сравнение облигаций с банковским вкладом. Преимущества и недостатки.",
		"обзор",
		["облигации", "финансы"],
	],
	[
		"Текущая неделя",
		"Пробежки по утрам и тренировка после обеда. Две тренировки в выходные.",
		"",
		["спорт", "тренировка"],
	],
	[
		"Лабораторная работа",
		"Гипотеза о влиянии температуры на рост томатов. Методика эксперимента. Наблюдения за растениями.",
		"исследование",
		["наука", "растение"],
	],
	["Конференция", "## Выступление\n## Презентация\n## Заметки", "", []],
	[
		"Sprint planning",
		"Team agreed to move one item to June. Meeting minutes. Agenda and attendees.",
		"meeting",
		["work"],
	],
	[
		"Bird photography",
		"Photography outdoors. A camera with a long lens is recommended for bird photography.",
		"",
		["photography", "nature"],
	],
	[
		"Challah",
		"Mix eggs and flour. Bake in a preheated oven. Ingredients for a small loaf of bread.",
		"recipe",
		["cooking"],
	],
	[
		"Road trip",
		"Car rental. Departure from Denver and arrival in Santa Fe. Stops and route details.",
		"itinerary",
		["travel", "transport"],
	],
	[
		"Sync failure",
		"How to fix synchronization.\n1. Open the synchronization settings.\n2. Select the local folder.\n3. Click save.",
		"guide",
		["synchronization"],
	],
];

// Both diagnostic baselines see the same candidates as the complete ranker.
// One uses only structure and attested words, the other only label similarities.
function reference(target, semantic) {
	const doc = api.propertyDocument(target);
	const terms = api.analyzeLanguage(target, "auto", undefined, true, doc);
	const candidates = [
		...new Set([...terms.tags, ...terms.phrases].map((term) => term.value)),
	];
	if (!semantic) {
		const stems = new Set(
			doc.fields.flatMap((f) =>
				api.fold(f.text).split(" ").map(api.inflectionKey),
			),
		);
		const tags = candidates
			.filter((tag) =>
				api
					.fold(tag)
					.split("-")
					.every((word) => stems.has(api.inflectionKey(word))),
			)
			.slice(0, 5);
		const { signals } = api.purposeSignals(doc);
		const type =
			signals.size === 1
				? terms.types.find((term) =>
						signals.has(api.purposeOf(term.value)),
					)?.value
				: undefined;
		return { tags, type };
	}
	const vector = api.documentVector(encoder, doc);
	function ranked(values, threshold) {
		return values
			.map((value) => {
				const label = encoder.encode(
					value.replaceAll("-", " "),
					"label",
				);
				return {
					value,
					score: label && vector ? api.similarity(vector, label) : 0,
				};
			})
			.filter((item) => item.score >= threshold)
			.sort((a, b) => b.score - a.score)
			.map((item) => item.value);
	}
	return {
		tags: ranked(candidates, 0.31).slice(0, 5),
		type: ranked(
			terms.types.map((t) => t.value),
			0.44,
		)[0],
	};
}

function evaluateMixed(dataset, mode = "full") {
	const trace = process.argv.includes("--trace")
		? (item) => console.log(JSON.stringify(item))
		: undefined;
	const ranker = new api.PropertyRanker(
		encoder,
		{
			language: "auto",
			limit: 5,
			tags: { mode: "auto", values: [] },
			type: { mode: "auto", values: [] },
		},
		trace,
	);
	const counts = {
		types: { matched: 0, offered: 0, expected: 0 },
		tags: { matched: 0, offered: 0, expected: 0 },
	};
	for (const row of dataset) {
		const target = note(row);
		if (trace) {
			console.log("document", target.doc.path);
		}
		const result =
			mode === "full"
				? ranker.suggest(target)
				: reference(target, mode === "semantic");
		const [, , type, tags] = row;
		counts.types.expected += Number(!!type);
		counts.types.offered += Number(!!result.type);
		counts.types.matched += Number(!!type && result.type === type);
		counts.tags.expected += tags.length;
		counts.tags.offered += result.tags.length;
		counts.tags.matched += result.tags.filter((t) =>
			tags.includes(t),
		).length;
		if (process.argv.includes("--details")) {
			console.log(row[0], result.type ?? "-", result.tags);
		}
	}
	return counts;
}

function checkProperties() {
	const cases = [
		[
			"Ипотечный календарь",
			"График выплат по ипотеке и проценты по ипотеке.",
			"ипотека",
		],
		[
			"Расписание",
			"Дата платежа. Сумма платежа. Сведения о платеже и других платежах.",
			"платёж",
		],
		[
			"Настройка роутера",
			"Параметры роутера. Установка прошивки роутера.",
			"роутер",
		],
	];
	const auto = { mode: "auto", values: [] };
	const ranker = new api.PropertyRanker(encoder, {
		language: "auto",
		limit: 5,
		tags: auto,
		type: auto,
	});
	for (const [title, body, expected] of cases) {
		const { tags } = ranker.suggest(note([title, body]));
		if (
			!tags.includes(expected) ||
			tags.includes(title.toLowerCase().replaceAll(" ", "-")) ||
			tags.some((t) =>
				[
					"платежа",
					"платежах",
					"платежей",
					"роутера",
					"ипотеке",
				].includes(t),
			)
		) {
			throw new Error(`${title} returned [${tags.join(", ")}]`);
		}
	}
	// A single category should not spread to other documents on the same subject.
	for (const value of ["plan", "report", "guide"]) {
		const restricted = new api.PropertyRanker(encoder, {
			language: "auto",
			limit: 5,
			type: { mode: "only", values: [value] },
		});
		const body =
			"Количество деталей, цена за штуку и общая стоимость заказа.";
		for (const title of ["Склад", "Закупки", "Магазин"]) {
			restricted.add(note([title, body, "", value], true));
		}
		if (
			restricted.suggest(note(["Поставка", body])).type ||
			restricted.suggest(note([value, "Описание работы."])).type !== value
		) {
			throw new Error(
				`Single-category classification failed for ${value}`,
			);
		}
	}
}

/** Stress both passes without retaining thousands of synthetic note bodies. */
function scale(count) {
	const ranker = new api.PropertyRanker(encoder, {
		tags: { mode: "auto", values: [] },
		type: { mode: "auto", values: [] },
		language: "auto",
		limit: 5,
	});
	function fixture(i) {
		const [title, body, tags, type] = examples[i % examples.length];
		return note(
			[
				title + " " + i,
				body + " Reference" + i + ".",
				tags + " ref" + (i % 1000),
				type,
			],
			i % 3 !== 0,
		);
	}
	const start = performance.now();
	for (let i = 0; i < count; i++) {
		ranker.add(fixture(i));
	}
	const middle = performance.now();
	let offered = 0;
	for (let i = 0; i < count; i++) {
		const result = ranker.suggest(fixture(i));
		offered += Number(!!result.type || result.tags.length > 0);
	}
	console.log("scale", {
		count,
		offered,
		learnMs: Math.round(middle - start),
		suggestMs: Math.round(performance.now() - middle),
	});
}
const started = performance.now();
checkProperties();
if (!process.argv.includes("--tune")) {
	console.log("mixed", evaluateMixed(mixed));
	console.log("holdout", evaluateMixed(holdout));
	console.log("blind", evaluateMixed(blind));
	if (process.argv.includes("--compare")) {
		for (const mode of ["lexical", "semantic"]) {
			console.log("holdout", mode, evaluateMixed(holdout, mode));
			console.log("blind", mode, evaluateMixed(blind, mode));
		}
	}
}
for (const mode of ["existing", "auto"]) {
	checkConfusions(mode);
}
const dataset = process.argv.includes("--tune") ? tune : check;
for (const mode of ["existing", "only", "auto"]) {
	console.log(mode, evaluate(dataset, mode));
}
const count = Number(
	process.argv.find((arg) => arg.startsWith("--scale="))?.slice(8),
);
if (Number.isSafeInteger(count) && count > 0) {
	scale(count);
}
console.log(
	"elapsed ms (excluding model load)",
	Math.round(performance.now() - started),
	"peak RSS MiB",
	Math.round(process.resourceUsage().maxRSS / 1024),
);
