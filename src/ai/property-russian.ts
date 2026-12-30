import { fold, inflectionKey } from "../search/engine-query";
import { topics } from "./property-dictionary";

// Use search stems only as lookup keys. A stem itself is not a Russian word.
const nouns = new Map<string, string>();
// Related vocabulary can support a subject that appears in a heading
// while only more specific terms occur in the body.
const context = (
	[
		["ипотека кредит автокредит", "взнос платёж погашение процент"],
		["компьютер", "процессор видеокарта монитор"],
		["сеть", "роутер сервер"],
		["электрика", "розетка кабель проводка выключатель"],
		["путешествия поездка", "отель билет маршрут"],
		["программирование", "алгоритм код"],
		["садоводство", "растение полив грунт рассада удобрение"],
		[
			"финансы",
			"кредит ипотека погашение долг вклад заём инвестиции облигации акция дивиденд",
		],
		[
			"кулинария",
			"ингредиенты рецепт смешать тесто духовка готовить варить выпекать",
		],
		[
			"ремонт",
			"отделка покраска монтаж обои краска штукатурка шпаклёвка стяжка",
		],
		[
			"путешествия",
			"прибытие отправление рейс пересадка бронирование гостиница",
		],
		["музыка", "концерт прослушивание альбом оркестр гитара мелодия"],
		["тестирование", "тест проверка сценарий регрессия дефект"],
		["здоровье", "здоровье врач клиника анализ лечение диагноз"],
	] as const
).map(([topics, related]) => ({
	topics: topics.split(" "),
	related: related.split(" "),
	stems: related.split(" ").map((w) => inflectionKey(fold(w))),
}));

export function supportedTopics(body: Set<string>) {
	return new Set(
		context
			.filter(({ related }) => related.some((word) => body.has(word)))
			.flatMap((group) => group.topics),
	);
}

/** At least two distinct related words must attest a broader dictionary concept. */
export function relatedTopics(roots: Set<string>) {
	return new Set(
		context
			.filter(
				({ stems }) =>
					stems.filter((stem) => roots.has(stem)).length >= 2,
			)
			.flatMap((group) => group.topics),
	);
}

const vocabulary = [
	"ипотека кредит автокредит платёж взнос процент банк вклад долг заём налог страховка инвестиции облигации акции дивиденды аренда недвижимость погашение",
	"квартира дом строительство проводка розетка выключатель электрощит кабель автомат инструмент отделка покраска вентиляция отопление водоснабжение",
	"компьютер процессор видеокарта монитор роутер сеть сервер база алгоритм плагин архив прошивка браузер интерфейс код приложение",
	"грунт рассада удобрение сад огород оркестр гитара мелодия альбом сценарий регрессия дефект диагноз лечение клиника врач",
	"маршрут пересадка гостиница бронирование остановка рейс самолёт поезд отпуск билет отель транспорт топливо бензин пробег",
	"отделка монтаж обои краска штукатурка шпаклёвка стяжка ингредиент духовка тесто руководство инструкция",
	"проект разработка разработчик инфраструктура релиз тест задача документация проверка пользователь пароль настройка подключение копирование",
	"срок договор счёт договорённость заказ покупка стоимость",
	"фильм сериал театр концерт прогулка велосипед поездка автомобиль растение полив тренировка питание сон",
];
for (const noun of [
	...topics.map((t) => t.labels.ru),
	...vocabulary.flatMap((line) => line.split(" ")),
]) {
	nouns.set(inflectionKey(fold(noun)), noun);
}
nouns.set("ипотечн", "ипотека");
nouns.set("кредитн", "кредит");
nouns.set("займ", "заём");

/** Return a displayable noun only for known stems or predictable noun paradigms. */
export function russianTopic(form: string) {
	const known = nouns.get(inflectionKey(fold(form)));
	if (known) {
		return known;
	}
	const noun =
		/^(.{2,}ировани|.{2,}изаци)(?:е|я|ю|и|й|ем|ей|ям|ями|ях)$/u.exec(
			form,
		)?.[1];
	if (noun) {
		return noun + (noun.endsWith("ци") ? "я" : "е");
	}
	const abstract = /^(.{3,}ност)(?:ь|и|ью|ей|ям|ями|ях)$/u.exec(form)?.[1];
	return abstract ? abstract + "ь" : undefined;
}
