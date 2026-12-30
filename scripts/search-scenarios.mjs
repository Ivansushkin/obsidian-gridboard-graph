/** Development corpus. Each relevant path and excerpt is fixed before scoring. */
export function searchScenarios() {
	const docs = [],
		cases = [];
	function add(title, text) {
		const path = title + ".md";
		docs.push({ kind: "file", path, fields: [{ kind: "text", text }] });
		return path;
	}
	function ask(group, query, target, excerpt) {
		cases.push({ group, query, targets: target ? [target] : [], excerpt });
	}
	const contexts = [
		[
			"Переезд",
			"Договор аренды осмотр квартиры документы залог передача ключей.",
			"Подключение сети",
			"Для настройки беспроводного интернета откройте параметры роутера и смените пароль Wi-Fi.",
			"настройка Wi-Fi",
			"роутера",
		],
		[
			"Ремонт",
			"Штукатурка стен покраска потолка замеры дверных проёмов закупка материалов.",
			"Учёт затрат",
			"Проценты по ипотеке и сумма ежемесячного платежа банку зависят от ставки.",
			"mortgage interest rate",
			"ипотеке",
		],
		[
			"Экспедиция",
			"Палатка спальник рюкзак маршрут лагерь на берегу озера.",
			"Электроника",
			"Battery charging requires a solar panel and a compatible power adapter.",
			"solar battery charger",
			"solar",
		],
		[
			"Выставка",
			"Каталог картин художников, аренда зала, оформление стендов.",
			"Документы",
			"Travel insurance covers emergency medical treatment abroad.",
			"медицинская страховка за границей",
			"insurance",
		],
		[
			"Закупки",
			"Офисные принадлежности бумага блокноты карандаши скрепки маркеры.",
			"Обед",
			"Тесто для пиццы замешивают из муки, воды, дрожжей и соли.",
			"рецепт теста пиццы",
			"муки",
		],
		[
			"Программа",
			"Вводное занятие конспект курса семинар обсуждение докладов.",
			"Практикум",
			"Configure database backups and restore PostgreSQL tables from an archive.",
			"database recovery",
			"PostgreSQL",
		],
	];
	for (const [
		i,
		[title, filler, heading, text, query, excerpt],
	] of contexts.entries()) {
		const fields = Array.from({ length: 10 }, (_, j) => ({
			kind: "text",
			text: (filler + " ").repeat(12) + j,
		}));
		fields.splice(
			[0, 5, 10][i % 3],
			0,
			{ kind: "heading", text: heading },
			{ kind: "text", text },
			{ kind: "heading", text: "Заметки" },
		);
		docs.push({ path: title + ".md", kind: "file", fields });
		ask("passage", query, title + ".md", excerpt);
	}
	ask(
		"semantic",
		"оплата автомобиля в рассрочку",
		add(
			"Расчёт",
			"Автокредит на покупку машины с первоначальным взносом и графиком погашения долга.",
		),
	);
	ask(
		"semantic",
		"как вырастить томаты",
		add(
			"Дача",
			"Посадка рассады помидоров в теплицу. Полив и подкормка растений.",
		),
	);
	ask(
		"semantic",
		"buy plane tickets",
		add(
			"Trip",
			"Book a flight to Berlin and choose seats on the airplane.",
		),
	);
	ask(
		"semantic",
		"кофейные зёрна",
		add("Напитки", "Coffee roasting, grinding and brewing techniques."),
	);
	ask("text", "платежи", "Ремонт.md");
	ask("text", "настройик", "Переезд.md");
	ask("text", "ghbynth", add("В офисе", "Принтер подключён по кабелю."));
	ask(
		"text",
		'"начальный взнос"',
		add("Лизинг", "Размер платы и начальный взнос указаны в договоре."),
	);
	ask("text", "ZX-421", add("Лот", "Артикул ZX-421 в наличии."));
	add("Дубликат", "Артикул ZX-4210 отсутствует.");
	add("Профиль", "Настройка учётной записи в приложении и удаление профиля.");
	add("График", "Календарь занятий по средам и пятницам.");
	add("Insurance", "Dental insurance policies for local residents.");
	add("Solar", "A solar eclipse will be visible from the coast.");
	add("Объявление", "Машина для стирки белья. Доставка и ремонт на дому.");
	for (const query of [
		"квантовая запутанность",
		"dinosaur fossils",
		"извержение вулкана",
		"чемпионат по хоккею",
	]) {
		ask("negative", query);
	}
	// A second setup instruction also matches the misspelled plural.
	const typo = cases.find((c) => c.query === "настройик");
	typo.targets.push("Профиль.md");
	const contrasts = [
		["настройка Wi-Fi", "Профиль.md"],
		["solar battery charger", "Solar.md"],
		["медицинская страховка за границей", "Insurance.md"],
		["оплата автомобиля в рассрочку", "Объявление.md"],
		["ZX-421", "Дубликат.md"],
	];
	for (const [query, path] of contrasts) {
		cases.find((c) => c.query === query).forbidden = [path];
	}
	return { docs, cases };
}

/** Independent topics and wording. Keep the gold set frozen when tuning ranking. */
export function controlScenarios() {
	const docs = [],
		cases = [];
	const note = (title, ...lines) => {
		const path = title + ".md";
		docs.push({
			kind: "file",
			path,
			fields: lines.map((text) =>
				typeof text === "string" ? { kind: "text", text } : text,
			),
		});
		return path;
	};
	const ask = (
		id,
		group,
		query,
		target,
		excerpt,
		forbidden = [],
		related = [],
	) => {
		cases.push({
			id,
			group,
			query,
			targets: target ? [target] : [],
			excerpt,
			forbidden,
			related,
		});
	};
	const screen = note(
		"В мастерской",
		"Как заменить разбитый дисплей смартфона. Снять защитное стекло и отсоединить шлейф.",
	);
	const film = note(
		"Кинозал",
		"Большой экран для показа короткометражных фильмов. Сеанс начинается в семь.",
	);
	const battery = note(
		"Аккумулятор",
		"Ремонт телефона при быстрой разрядке. Установка новой батареи.",
	);
	ask("glass", "semantic", "ремонт экрана телефона", screen, "дисплей", [
		film,
		battery,
	]);
	ask("power", "semantic", "телефон быстро садится", battery, "разрядке", [
		screen,
	]);
	const cast = note(
		"Фотокружок",
		"Съёмка ночного неба. Чтобы сфотографировать звёзды, установите штатив и увеличьте выдержку.",
	);
	const stars = note(
		"Афиша",
		"Звёзды эстрады выступили на концерте. Фотографии знаменитостей в журнале.",
	);
	ask("night", "semantic", "как снимать звёзды ночью", cast, "штатив", [
		stars,
	]);
	const bakery = note(
		"Выпечка",
		"Пекарские дрожжи поднимают тесто. Закваска для ржаного хлеба хранится в банке.",
	);
	const finance = note(
		"Вклад",
		"Как открыть счёт в банке и получить проценты по вкладу.",
	);
	ask(
		"bread",
		"semantic",
		"хранение хлебной закваски в банке",
		bakery,
		"ржаного",
		[finance],
	);
	const tyres = note(
		"Весна",
		"Смена зимней резины на летние шины и балансировка колёс.",
	);
	const season = note(
		"Весенний календарь",
		"Смена времён года и летние каникулы.",
	);
	ask("tyres", "semantic", "когда переобувать машину", tyres, "шины", [
		season,
	]);
	const apples = note(
		"Погреб",
		"Keep harvested apples in a cool room. Discard rotten fruit before storing the crop.",
	);
	const apple = note(
		"Техника",
		"Обновление операционной системы Apple. Облачное хранение документов.",
	);
	ask("apples", "cross", "условия хранения яблок", apples, "apples", [apple]);
	const cats = note(
		"Уход",
		"Ветеринар объяснил, как привить котёнка от бешенства и когда повторить вакцинацию.",
	);
	const scratch = note(
		"Когтеточка",
		"Игрушки для кошек. Новая лежанка для котёнка.",
	);
	ask("cat", "cross", "kitten rabies vaccine", cats, "бешенства", [scratch]);
	const art = note(
		"Museum",
		"The permanent collection contains Renaissance portraits and marble statues.",
	);
	const archive = note(
		"Архив",
		"Марки, монеты и старинные открытки в домашней коллекции.",
	);
	ask("marble", "cross", "мраморные скульптуры в музее", art, "marble", [
		archive,
	]);
	const records = note(
		"Медиатека",
		"Оцифровка виниловых пластинок и устранение треска в записи.",
	);
	const records2 = note(
		"Проигрыватель",
		"Установка иглы на проигрыватель виниловых пластинок.",
	);
	const records3 = note(
		"Пол",
		"Виниловые покрытия для кухни. Монтаж напольной плитки.",
	);
	ask("vinyl", "ranking", "виниловые пластинки", records, "виниловых", [
		records3,
	]);
	cases.at(-1).targets.push(records2);
	ask(
		"needle",
		"ranking",
		"игла для виниловых пластинок",
		records2,
		"иглы",
		[records3],
		[records],
	);
	const rail = note(
		"Расписание",
		"Время отправления пассажирского поезда и номер платформы.",
		"Билеты можно обменять в кассе.",
	);
	const goods = note(
		"Склад",
		"Отправление заказа получателю.",
		"Погрузка груза на товарные поезда.",
	);
	ask(
		"train",
		"ranking",
		"отправление пассажирского поезда",
		rail,
		"платформы",
		[goods],
	);
	const law = note(
		"Почта",
		"Перед отправкой письма запросите уведомление о вручении.",
	);
	const law2 = note("Справка", "Вручение наград победителям конкурса.");
	ask("delivery", "morphology", "уведомлением", law, "уведомление", [law2]);
	ask("cast", "morphology", "пластинками", records, "пластинок", [records3]);
	cases.at(-1).targets.push(records2);
	const city = note(
		"Roadmap",
		"Small cities are growing. Local authorities approved new bus routes.",
	);
	ask("cities", "morphology", "city", city, "cities");
	const dance = note(
		"Расписание секции",
		"Хореография и гимнастика. Занятия проходят по субботам.",
	);
	ask("typo", "typo", "гимнасткиа", dance, "гимнастика");
	ask("delete", "typo", "фотокржок", cast, "Фотокружок");
	ask("layout", "layout", "ubvyfcnbrf", dance, "гимнастика");
	const camera = note(
		"Склад техники",
		"Камера Orion с объективом AF-217 и выдержкой 125.",
	);
	const lens = note("Ремкомплект", "Объектив AF-2179, серийный номер 1250.");
	ask("serial", "literal", "AF-217", camera, "AF-217", [lens]);
	ask("number", "literal", "125", camera, "125", [lens]);
	const scale = note(
		"Весы",
		"Поверка весов и ремонт датчиков. Точность до грамма.",
	);
	const room = note(
		"Приёмная",
		"Поверка завершена. Закупка напольных весов.",
	);
	ask("quoted", "literal", '"поверка весов"', scale, "Поверка весов", [room]);
	ask(
		"path",
		"literal",
		"Проекты/Эскиз.md",
		note("Проекты/Эскиз", "Сделать набросок фасада."),
		"Проекты/Эскиз.md",
	);
	ask(
		"alias",
		"metadata",
		"Белая башня",
		note(
			"Маршрут",
			{ kind: "alias", text: "Белая башня" },
			"Пешком от станции до смотровой площадки.",
		),
		"Белая башня",
	);
	ask(
		"tag",
		"metadata",
		"#дизайн",
		note(
			"Макеты",
			{ kind: "tag", text: "#дизайн" },
			"Цветовая палитра и отступы кнопок.",
		),
		"дизайн",
	);
	ask("title", "metadata", "Расписание", rail, "Расписание", [], [dance]);
	const filler = [
		"Список участников, аренда площадки, стоимость билетов, закупки для события.",
		"Обсудить с организаторами экскурсию и время перерыва, согласовать программу.",
		"Приглашения подготовлены, подготовить рассылку для интересующихся гостей.",
	];
	for (const [i, title, line, query, excerpt] of [
		[
			0,
			"Съезд",
			"Для удаления пятен красного вина промокните ткань чистой салфеткой.",
			"как вывести вино с одежды",
			"салфеткой",
		],
		[
			5,
			"Чемпионат",
			"Emergency exits are marked in green. In case of fire use the stairs.",
			"эвакуация при пожаре",
			"fire",
		],
		[
			10,
			"Фестиваль",
			"Настройка микрофона. Для подавления эха уменьшите громкость колонок и отодвиньте их от сцены.",
			"устранение эха микрофона",
			"колонок",
		],
	]) {
		const lines = Array.from({ length: 10 }, (_, n) =>
			filler[(n + i) % 3].repeat(16),
		);
		lines.splice(i, 0, { kind: "heading", text: "Памятка" }, line, {
			kind: "heading",
			text: "Подготовка",
		});
		ask("section-" + i, "passage", query, note(title, ...lines), excerpt);
	}
	const policy = note(
		"Инструкция для абонентов",
		{ kind: "heading", text: "Приостановка договора" },
		"Для временной приостановки доступа к интернету подайте заявление через личный кабинет. Стоимость 50 рублей.",
		{ kind: "heading", text: "Полное расторжение" },
		"Чтобы расторгнуть договор на интернет навсегда, верните оборудование и оплатите последний счёт.",
	);
	ask(
		"cancel",
		"passage",
		"как расторгнуть договор на интернет",
		policy,
		"верните оборудование",
	);
	ask(
		"pause",
		"passage",
		"временная приостановка интернета",
		policy,
		"личный кабинет",
	);
	const ticket = note(
		"Условия поездки",
		{ kind: "heading", text: "Возврат билета" },
		"Возврат железнодорожного билета возможен за восемь часов до отправления поезда.",
		{ kind: "heading", text: "Обмен билета" },
		"Обмен железнодорожного билета на другую дату выполняется в кассе по паспорту.",
	);
	ask(
		"return",
		"passage",
		"срок возврата железнодорожного билета",
		ticket,
		"восемь часов",
	);
	ask(
		"swap",
		"passage",
		"обмен железнодорожного билета",
		ticket,
		"другую дату",
	);
	for (const [id, query] of [
		["insects", "виды тропических бабочек"],
		["ice", "толщина арктического льда"],
		["soil", "soil salinity"],
		["geometry", "площадь треугольника"],
		["pilot", "pilot licensing requirements"],
		["absent-phrase", '"пассажирского самолёта"'],
	]) {
		ask(id, "negative", query);
	}
	return { docs, cases };
}
