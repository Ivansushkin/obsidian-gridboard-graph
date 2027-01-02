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
/** Historical raw suggestions, without template refresh or final review.
 * Only the existing mode learns from the labelled examples. */
function evaluateRaw(dataset, mode) {
	const learned = mode === "existing";
	const vocabulary = (i) =>
		new Set(examples.flatMap((row) => row[i].split(" ")));
	const source = (i) => ({
		mode,
		values: mode === "only" ? [...vocabulary(i)] : [],
	});
	const ranker = new api.PropertyRanker(encoder, {
		language: "en",
		limit: api.defaultTagLimit,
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
			console.log("raw", mode, row[0], result.tags, result.type ?? "-");
		}
		const expected = row[2].split(" ").filter(Boolean);
		const isOpen = mode === "auto";
		if (isOpen) {
			score("tags", result.tags, [
				...new Set([...expected, ...(row[4] ? [row[4]] : [])]),
			]);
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
// Check raw suggestions after learning examples and targets, without refresh or final review.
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
			// The title alone must not create an unconfirmed subject.
			expected: [],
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
		limit: api.defaultTagLimit,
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
			console.log("raw", mode, row[0], tags);
		}
		if (
			!expected.every((t) => tags.includes(t)) ||
			(exact && tags.length !== expected.length)
		) {
			throw new Error(`${mode}: ${row[0]} returned [${tags.join(", ")}]`);
		}
	}
	console.log("raw", mode, "topic checks passed", cases.length);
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

// Only the note contents are visible to the ranker, never the expected labels.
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

// Compare structure and attested words with label similarity at the same tag limit.
function reference(target, semantic, limit) {
	const slots = api.tagSlots(target.tags, limit);
	const doc = api.propertyDocument(target);
	const terms = api.analyzeLanguage(doc, "auto");
	const candidates = [...new Set(terms.phrases.map((term) => term.value))];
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
			.slice(0, slots);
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
		tags: ranked(candidates, 0.31).slice(0, slots),
		type: ranked(
			terms.types.map((t) => t.value),
			0.44,
		)[0],
	};
}

/** Learn frequencies and templates before suggesting properties for any note. */
function prepare(ranker, notes) {
	const byPath = new Map();
	for (const item of notes) {
		byPath.set(item.doc.path, item);
		ranker.add(item);
	}
	for (const path of ranker.prepare()) {
		ranker.refresh(byPath.get(path));
	}
}

/** Full mode runs the preview pipeline, including template refresh and final review. */
function evaluateMixed(dataset, mode = "full") {
	const trace = process.argv.includes("--trace")
		? (item) => console.log(JSON.stringify(item))
		: undefined;
	const limit = api.defaultTagLimit;
	const notes = dataset.map((row) => note(row));
	const profile = api.propertyProfile(encoder.adapter ?? "blink");
	const ranker =
		mode === "full"
			? new api.PropertyRanker(
					encoder,
					{
						language: "auto",
						limit,
						tags: { mode: "auto", values: [] },
						type: { mode: "auto", values: [] },
					},
					trace,
					profile,
				)
			: undefined;
	if (ranker) {
		prepare(ranker, notes);
	}
	const results = notes.map((target) => {
		if (trace) {
			console.log("document", target.doc.path);
		}
		return ranker
			? ranker.suggest(target)
			: reference(target, mode === "semantic", limit);
	});
	if (ranker) {
		api.finalizeTagReview(results, profile.review);
	}
	const counts = {
		types: { matched: 0, offered: 0, expected: 0 },
		tags: { matched: 0, offered: 0, expected: 0 },
	};
	for (const [i, row] of dataset.entries()) {
		const result = results[i];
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

// A frequent tag can pass both fragment and whole-note ranking for unrelated
// texts. Rejected matches must disappear from the preview and its explanations.
function checkTagReview() {
	const profile = api.propertyProfile("blink");
	const enabled = profile.review.rule !== "off";
	const labeled = [
		[
			"Examples/Продажа кроссовера",
			"Нужно определить стоимость подержанной машины с пробегом. Сравнить цену похожих предложений, проверить документы и историю обслуживания.",
		],
		[
			"Examples/Анализ рынка подержанных автомобилей",
			"Обзор актуальных предложений за ноябрь и декабрь. Анализ динамики цен на рынке легковых автомобилей, сравнение с конкурентами по регионам.",
		],
		[
			"Examples/Рыночная оценка машины",
			"Подборка объявлений на сайте. Пробег, тип двигателя, коробка передач, количество владельцев и средняя стоимость автомобиля.",
		],
		[
			"Examples/Объявление о продаже машины",
			"Как составить описание и подготовить фотографии. Примеры текста объявления и требования к оформлению. Как продать машину на площадке.",
		],
		[
			"Examples/Страхование автомобиля",
			"Полис страхования, срок действия договора и порядок действий после дорожно-транспортного происшествия. Проверить список документов для выплаты.",
		],
	].map((row) => note([...row, "авто"], true));
	const targets = [
		[
			"Рынок CRM и лояльности в ноябре",
			"Обзор актуальных вакансий и предложений работодателей. Анализ динамики зарплат на рынке труда и спроса на специалистов по маркетингу.",
		],
		[
			"Продажа машины с пробегом",
			"Сравнить стоимость подержанного автомобиля и разместить объявление. Указать год выпуска, число владельцев и состояние двигателя.",
		],
		[
			"Требования к резюме в отделе продаж",
			"Сравнение предложений работодателей и оформление резюме. Опыт работы на рынке рекламных услуг. Примеры описания сделок, документооборот, список задач.",
		],
		[
			"Обзор рынка труда",
			"Анализ предложений и зарплат. Сравнение цены услуг и стоимости обучения. Актуальные требования к кандидатам на собеседовании и рекомендации по выбору профессии.",
		],
	].map((row) => note(row));
	const ranker = new api.PropertyRanker(encoder, {
		tags: { mode: "existing", values: [] },
		limit: 3,
		language: "auto",
	});
	const notes = [...labeled, ...targets];
	prepare(ranker, notes);
	const rows = notes.map((item) => ranker.suggest(item));
	const guesses = rows.slice(labeled.length);
	const minority = structuredClone(guesses.slice(0, 3));
	api.finalizeTagReview(minority, profile.review);
	if (minority.some((row) => api.recommendedTags(row).length !== 1)) {
		throw new Error("Three votes must not change preselection");
	}
	for (const others of [3, 4, 5]) {
		const group = structuredClone(guesses);
		const rest = Array.from({ length: others }, () => ({
			tags: ["работа"],
		}));
		api.finalizeTagReview(
			[
				...group,
				...rest,
				{ tags: [], type: "plan" },
				{
					tags: ["авто"],
					tagEvidence: [{ value: "авто", reviewOnly: true }],
				},
			],
			profile.review,
		);
		const offered = group.flatMap((row) => row.tags).length;
		if (offered !== (enabled && others <= 4 ? 1 : 4)) {
			throw new Error(
				`Unexpected suggestions for 4 of ${others + 4} rows`,
			);
		}
	}
	api.finalizeTagReview(rows, profile.review);
	for (const [i, row] of guesses.entries()) {
		if (enabled && i !== 1) {
			if (row.tags.length || row.tagEvidence?.length) {
				throw new Error(`Unrelated авто suggestion for fixture ${i}`);
			}
			continue;
		}
		const evidence = row.tagEvidence?.[0];
		if (
			row.tags.join() !== "авто" ||
			evidence?.source !==
				["fragment", "examples", "examples", "fragment"][i] ||
			"weak" in evidence ||
			api.recommendedTags(row).length !== 1
		) {
			throw new Error(`Unexpected авто recommendation for fixture ${i}`);
		}
	}
}

function checkTagLimits() {
	const values = [
		"кофе",
		"кофеварка",
		"кофейня",
		"кофемашина",
		"кафе",
		"керамика",
	];
	const coffee = note([
		"Кофе в турке",
		"Кофе завариваю в турке. Кофе тонкого помола заливаю водой и нагреваю до появления пенки.",
	]);
	const second = note([
		"Кофе и керамика",
		"## Кофе\nКофе завариваем в турке. Для кофе выбираем помол.\n## Керамика\nКерамика требует обжига. Керамика на гончарном круге покрывается глазурью.",
	]);
	const checklist = note([
		"Список перед выходом",
		"- [ ] Проверить дверь\n- [ ] Выключить свет\n- [ ] Забрать ключи",
	]);
	for (const limit of [1, 3, 6, 40]) {
		const ranker = new api.PropertyRanker(encoder, {
			language: "ru",
			tags: { mode: "only", values },
			type: { mode: "auto", values: [] },
			limit,
		});
		const check = (target, tags, expected) => {
			const result = ranker.suggest({ ...target, tags });
			if (
				result.tags.join() !== expected ||
				(result.tagEvidence ?? []).map((e) => e.value).join() !==
					expected
			) {
				throw new Error(
					`Limit ${limit}, ${target.doc.path}, ${tags.length} present: [${result.tags}]`,
				);
			}
		};
		const full = Array.from({ length: limit }, (_, i) => "old/" + i);
		check(coffee, full, "");
		check(coffee, [...full, "other"], "");
		check(coffee, full.slice(1), "кофе");
		check(coffee, [], "кофе");
		check(coffee, ["КОФЕ"], "");
		check(coffee, ["напитки/кофе"], "");
		check(second, ["кофе"], limit > 1 ? "керамика" : "");
		const result = ranker.suggest({ ...checklist, tags: full });
		if (result.type !== "чек-лист" || result.tags.length) {
			throw new Error("Tag limit interfered with a missing note type");
		}
	}
}

function checkProperties() {
	checkTagLimits();
	checkTagReview();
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
		limit: api.defaultTagLimit,
		tags: auto,
		type: auto,
	});
	for (const [title, body, expected] of cases) {
		const target = note([title, body]);
		const { tags } = ranker.suggest(target);
		// The user supplies the canonical spelling. A declined word without
		// examples must not produce either a guessed lemma or a raw inflection.
		const known = new api.PropertyRanker(encoder, {
			language: "auto",
			limit: api.defaultTagLimit,
			tags: { mode: "existing", values: [] },
		});
		known.add(
			note(
				[
					"Пример " + expected,
					body + " Специальные условия.",
					expected,
				],
				true,
			),
		);
		const learned = known.suggest(target);
		const list = new api.PropertyRanker(encoder, {
			language: "auto",
			limit: api.defaultTagLimit,
			tags: { mode: "only", values: [expected] },
		});
		const listed = list.suggest(target);
		if (
			!learned.tags.includes(expected) ||
			!learned.tagEvidence?.[0]?.examplePaths.length ||
			listed.tags[0] !== expected ||
			!listed.tagEvidence?.[0]?.reviewOnly
		) {
			throw new Error(
				"Missing user spelling or explanation: " + expected,
			);
		}

		if (
			tags.includes(expected) ||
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
	const parcel = note([
		"Сортировка посылок",
		"Отправление посылки со склада зарегистрировано утром. Прибытие в пункт выдачи ожидается к вечеру.",
	]);
	if (ranker.suggest(parcel).tags.includes("путешествия")) {
		throw new Error("Unrelated topic inferred from an association");
	}
	const phrase = ranker.suggest(
		note([
			"Линогравюра дома",
			"Линогравюра начинается с эскиза. Линогравюра требует терпения. Для оттиска нужна краска.",
		]),
	);
	if (
		!phrase.tagEvidence?.some(
			(e) =>
				e.value === "линогравюра" &&
				e.source === "phrase" &&
				e.reviewOnly,
		)
	) {
		throw new Error("Missing literal phrase for review");
	}
	const prefix = "[[Manual|" + "caption".repeat(60) + "]] ";
	const panels = ranker.suggest(
		note([
			"Solar panels at home",
			prefix +
				"Solar panels are installed on the roof. Solar panels generate electricity for the house.",
		]),
	);
	if (
		!panels.tagEvidence?.some(
			(e) =>
				e.value === "solar-panels" &&
				e.offset === prefix.length &&
				e.reviewOnly,
		)
	) {
		throw new Error(
			"Missing compound phrase or incorrect source offset: " +
				JSON.stringify(panels),
		);
	}
	const tail = new api.PropertyRanker(encoder, {
		language: "ru",
		tags: { mode: "existing", values: [] },
		limit: api.defaultTagLimit,
	});
	tail.add(
		note(
			[
				"Учебная керамика",
				"На гончарном круге вытянули из глины чашу, обжиг в печи, глазурь.",
				"Школа/круг",
			],
			true,
		),
	);
	tail.add(
		note(
			[
				"Гончарная мастерская",
				"На круге из глины слепили чашу. Глазурь нанесём перед обжигом в печи.",
				"Школа/круг",
			],
			true,
		),
	);
	// A heading or an unpunctuated paragraph must not connect distant clues.
	for (const length of [720, 1023, 1024, 1025]) {
		const first = "На круге из глины";
		const last = "Глазурь и обжиг в печи";
		const gap = length - first.length - last.length - 2;
		const middle = "печи ".repeat(210).slice(0, gap - 1) + "а";
		for (const separator of [".\n", " "]) {
			const body = [first, middle, last].join(separator);
			const result = tail.suggest(note(["Дневник похода", body]));
			if (result.tags.includes("Школа/круг") !== length <= 1024) {
				throw new Error(
					"Unexpected support across " +
						length +
						" characters: " +
						JSON.stringify(result),
				);
			}
		}
	}
	const lead =
		Array.from(
			{ length: 100 },
			(_, i) =>
				"Этап" +
				i +
				" маршрута по перевалу с подъёмом на вершину и спуском к озеру.",
		).join("\n") +
		"\n## Мастерская\nПосле экскурсии вернулись в город.\n" +
		prefix;
	const second = tail.suggest(
		note([
			"Дневник похода",
			lead + "Из глины на круге вытянула чашу. Обжиг в печи и глазурь.",
		]),
	);
	if (
		!second.tagEvidence?.some(
			(e) =>
				e.value === "Школа/круг" &&
				e.source === "fragment" &&
				new Set(e.examplePaths).size === 2 &&
				e.offset >= lead.length,
		)
	) {
		throw new Error(
			"Missed support at end of a long note: " + JSON.stringify(second),
		);
	}
	// A restricted output list must not erase co-occurrence evidence.
	// Repeated blocks must be confirmed by distinct documents, including
	// unlabelled notes in closed modes. A failed refresh must retract the sample.
	const header =
		"Школа искусств на набережной\nВернуть экземпляр в канцелярию\n";
	const source = note(
		[
			"101",
			header +
				"На круге из глины слепили чашу. Глазурь нанесём перед обжигом в печи.",
			"Школа/круг",
		],
		true,
	);
	const template = (other) => {
		const rank = new api.PropertyRanker(encoder, {
			language: "ru",
			tags: { mode: "existing", values: [] },
			limit: api.defaultTagLimit,
		});
		for (const entry of [
			source,
			{ ...source, doc: { ...source.doc, path: "102.md" } },
			note(["103", header + "Сводка с перевала и маршрут домой."]),
			other,
		]) {
			rank.add(entry);
		}
		return rank;
	};
	if (
		template(
			note([
				"104",
				"Школа искусств на набережной\n".repeat(3) +
					"Одна общая строка",
			]),
		).prepare().length
	) {
		throw new Error(
			"Copied notes or a repeated line counted as independent templates",
		);
	}
	for (const stale of [false, true]) {
		const rank = template(
			note(["105", header + "Срок сдачи годового отчёта."]),
		);
		const paths = rank.prepare();
		if (paths.length !== 1 || paths[0] !== source.doc.path) {
			throw new Error("Unexpected refresh set");
		}
		if (!stale) {
			rank.refresh(source);
		}
		const hit = rank.suggest(
			note([
				"106",
				header +
					"Из глины на круге слепили новую чашу. Глазурь нанесём перед обжигом в печи.",
			]),
		);
		if (hit.tags.includes("Школа/круг") === stale) {
			throw new Error("Incorrect refresh of template example");
		}
	}
	const one = note([
		"201",
		"Корни орхидеи видны через прозрачный горшок. После полива корни стали зелёными.",
	]);
	const copy = note([
		"202",
		"Корни орхидеи видны через прозрачный горшок. После полива корни стали зелёными.",
	]);
	const other = note([
		"203",
		"После полива корни орхидеи стали серебристыми. Видно сквозь прозрачный горшок.",
	]);
	for (const group of [[], [one], [one, copy], [one, copy, other]]) {
		const finder = new api.TopicFinder(encoder);
		group.forEach((n) => finder.observe(n));
		group.forEach((n) => finder.add(n));
		const drafts = finder.drafts();
		if (
			group.length < 3
				? drafts.length
				: drafts.length !== 1 ||
					drafts[0].members.length !== 2 ||
					!drafts[0].members.every((m) =>
						m.offsets.some(Number.isInteger),
					) ||
					drafts[0].names.length < 1 ||
					drafts[0].names.length > 3
		) {
			throw new Error("Topic discovery lost support or counted a copy");
		}
	}
	// With 48 distinct words we have 95 terms. The pair fills the last
	// slot, so the common word alone must not create a topic.
	for (const length of [47, 48]) {
		const finder = new api.TopicFinder({
			encode: () => Float32Array.of(1),
		});
		for (const prefix of ["alpha", "beta"]) {
			const words = Array.from(
				{ length },
				(_, i) =>
					prefix +
					String.fromCharCode(97 + (i % 24)) +
					(i < 24 ? "x" : "y"),
			);
			finder.add(note([prefix, [...words, "volcano"].join(" ")]));
		}
		const names = finder.drafts().flatMap((draft) => draft.names);
		if (names.join() !== (length === 47 ? "volcano" : "")) {
			throw new Error("Topic discovery crossed the term limit");
		}
	}
	const sports = new api.PropertyRanker(encoder, {
		language: "ru",
		tags: { mode: "only", values: ["плавание", "бег"] },
		limit: api.defaultTagLimit,
	});
	for (const row of [
		[
			"Занятия в бассейне",
			"Результаты тренировок по плаванию и выводы после месячного цикла. Время на стометровке улучшилось.",
			"спорт плавание",
		],
		[
			"Разминка пловца",
			"Тренировка в бассейне. Разминка перед заплывом, отработка гребка и поворота у бортика.",
			"спорт плавание",
		],
		[
			"Плавание вольным стилем",
			"Итоги соревнований по плаванию. Результаты команды на дистанции двести метров, выводы тренера.",
			"спорт плавание",
		],
	]) {
		sports.add(note(row, true));
	}
	if (
		sports
			.suggest(
				note([
					"Финиш полумарафона",
					"Итоги забега. Результаты участников соревнований по бегу на длинные дистанции. Выводы тренера после финиша.",
				]),
			)
			.tags.includes("плавание")
	) {
		throw new Error("Unrelated tag from a hidden bundle");
	}
	const keySense = new api.PropertyRanker(encoder, {
		language: "ru",
		tags: { mode: "existing", values: [] },
		limit: api.defaultTagLimit,
	});
	keySense.add(
		note(
			[
				"Ключ скрипичный",
				"Скрипичный ключ указывает положение ноты соль.",
				"ключ",
			],
			true,
		),
	);
	if (
		keySense.suggest(note(["Ключ", "Ключ от дома. Ключ от квартиры."])).tags
			.length
	) {
		throw new Error("Repeated word overrode an unrelated example");
	}
	const keyPair = new api.PropertyRanker(encoder, {
		language: "ru",
		tags: { mode: "existing", values: [] },
		limit: api.defaultTagLimit,
	});
	keyPair.add(
		note(
			[
				"Ключ скрипичный",
				"Скрипичный ключ указывает положение ноты соль.",
				"ключ",
			],
			true,
		),
	);
	keyPair.add(
		note(
			[
				"Скрипичный ключ",
				"Скрипичный ключ определяет высоту ноты на нотном стане.",
				"ключ",
			],
			true,
		),
	);
	if (
		keyPair.suggest(note(["Ключ", "Ключ от дома. Ключ от квартиры."])).tags
			.length
	) {
		throw new Error("Repeated word overrode two unrelated examples");
	}
	const duplicate = new api.PropertyRanker(encoder, {
		language: "ru",
		tags: { mode: "existing", values: [] },
		limit: api.defaultTagLimit,
	});
	const body = "Макросъёмка жуков на лугу после дождя.";
	duplicate.add(note(["Макросъёмка", body, "макросъёмка"], true));
	if (duplicate.suggest(note(["Макросъёмка 2", body])).tags.length) {
		throw new Error("Copy voted for itself");
	}
	// A single category should not spread to other documents on the same subject.
	for (const value of ["plan", "report", "guide"]) {
		const restricted = new api.PropertyRanker(encoder, {
			language: "auto",
			limit: api.defaultTagLimit,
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
		limit: api.defaultTagLimit,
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
	const refresh = new Set(ranker.prepare());
	if (refresh.size) {
		for (let i = 0; i < count; i++) {
			const item = fixture(i);
			if (refresh.has(item.doc.path)) {
				ranker.refresh(item);
			}
		}
	}
	const middle = performance.now();
	const rows = [];
	for (let i = 0; i < count; i++) {
		const result = ranker.suggest(fixture(i));
		if (result.type || result.tags.length) {
			rows.push(result);
		}
	}
	api.finalizeTagReview(rows, api.propertyProfile("blink").review);
	console.log("scale", {
		count,
		offered: rows.filter((row) => row.type || row.tags.length).length,
		refreshed: refresh.size,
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
			console.log("mixed", mode, evaluateMixed(mixed, mode));
			console.log("holdout", mode, evaluateMixed(holdout, mode));
			console.log("blind", mode, evaluateMixed(blind, mode));
		}
	}
}
for (const mode of ["existing", "auto"]) {
	checkConfusions(mode);
}
const tuning = process.argv.includes("--tune");
const dataset = tuning ? tune : check;
for (const mode of ["existing", "only", "auto"]) {
	console.log(
		"raw",
		tuning ? "tune" : "check",
		mode,
		evaluateRaw(dataset, mode),
	);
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
