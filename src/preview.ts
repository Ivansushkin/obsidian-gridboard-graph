import releaseNotes from "./release-notes.json";
import { GraphRenderer } from "./renderer";
import { GraphDom } from "./rendering/dom";
import { localizeReleaseNotes } from "./rendering/release-notes";
import type { GraphData } from "./layout";
import {
	summarizeNoteProperties,
	type NoteProperties,
} from "./note-properties";
import {
	getTranslator,
	resolveLanguage,
	type LanguagePreference,
	type Translate,
} from "./i18n";

const language: LanguagePreference = "system";
const translate = getTranslator(language, navigator.language);
const t: Translate = (key, params) => translate(key, params);
let openedPath: string | undefined;

const folders = [
	"Исследования",
	"Исследования/Источники",
	"Работа",
	"Работа/Встречи",
	"Справочник",
	"Архив",
	"Поездки",
	"Проекты",
	"Проекты/Плагин",
	"Проекты/Плагин/Дизайн",
	"Проекты/Вложения",
	"Личное",
	"Личное/Обучение",
	"Личное/Обучение/Материалы с очень длинным названием папки",
];
const demoImageSpecs = new Map<string, readonly [number, number, string]>([
	["Проекты/Вложения/Схема.png", [180, 100, "#6ea8f4"]],
	["Проекты/Вложения/Фото.jpeg", [100, 150, "#e9a171"]],
	["Проекты/Вложения/Анимация.gif", [48, 48, "#c4a7f1"]],
	["Проекты/Вложения/Рисунок.svg", [110, 110, "#7ac7aa"]],
	["Проекты/Вложения/Панорама.webp", [300, 80, "#e0c479"]],
]);
const demoImages = new Map<string, string>();

/** Generate small, deterministic images for the standalone demo on demand. */
function demoImageResource(
	path: string,
	owner: HTMLElement,
): string | undefined {
	const cached = demoImages.get(path);
	if (cached) {
		return cached;
	}
	const spec = demoImageSpecs.get(path);
	if (!spec) {
		return;
	}
	const [width, height, color] = spec;
	const canvas = GraphDom.canvas(owner);
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext("2d");
	if (!context) {
		return;
	}
	context.fillStyle = "#192233";
	context.fillRect(0, 0, width, height);
	const unit = Math.min(width, height);
	context.fillStyle = color;
	context.beginPath();
	context.arc(width * 0.72, height * 0.28, unit * 0.12, 0, 2 * Math.PI);
	context.fill();
	context.beginPath();
	context.moveTo(0, height * 0.86);
	context.lineTo(width * 0.32, height * 0.42);
	context.lineTo(width * 0.56, height * 0.74);
	context.lineTo(width * 0.7, height * 0.6);
	context.lineTo(width, height * 0.85);
	context.lineTo(width, height);
	context.lineTo(0, height);
	context.fill();
	const resource = canvas.toDataURL();
	demoImages.set(path, resource);
	return resource;
}

const propertiesDemoPath =
	"Проекты/Проверка размеров кухонной ниши перед заказом столешницы и техники.md";
const longTagDemoPath = "Проекты/План ремонта на декабрь.md";
const demoProperties = new Map<string, NoteProperties>([
	[
		propertiesDemoPath,
		{
			title: "Проверка размеров кухонной ниши перед заказом столешницы и техники",
			entries: [
				{ key: "status", value: "Ожидает повторного согласования" },
				{ key: "type", value: "Техническая документация" },
				{
					key: "tags",
					value: [
						"ремонт",
						"кухня",
						"замеры",
						"столешница",
						"техника",
						"материалы",
						"согласование",
						"заказ",
						"проверить-перед-заказом",
					],
				},
				{ key: "deadline", value: "2026-12-05" },
				{ key: "Проверено", value: false },
				{
					key: "Описание",
					value: "Перед заказом сверить глубину ниши у стены и в проходе, положение розеток и зазоры для встраиваемой техники.",
				},
			],
		},
	],
	[
		longTagDemoPath,
		{
			title: "План ремонта на декабрь",
			entries: [
				{ key: "status", value: "В работе" },
				{ key: "type", value: "Список задач" },
				{
					key: "tags",
					value: [
						"ремонт/кухня/согласование-столешницы-после-повторных-замеров",
						"ремонт",
						"кухня",
						"план",
						"декабрь",
					],
				},
			],
		},
	],
]);
const demoSummaries = new Map(
	[...demoProperties].map(([path, note]) => [
		path,
		summarizeNoteProperties(note.entries),
	]),
);

const paths = [
	propertiesDemoPath,
	longTagDemoPath,
	"Исследования/Обзор.md",
	...Array.from({ length: 9 }, (_, index) => `Архив/Запись ${index + 1}.md`),
	"Поездки/Маршрут.md",
	"Исследования/Источники/Статья.md",
	"Работа/Задачи.md",
	"Работа/Встречи/План.md",
	"Справочник/Команды.md",
	"Личное/Заметки.md",
	"Начало.md",
	"Проекты/План.md",
	"Проекты/Идеи.md",
	"Проекты/Плагин/План.md",
	"Проекты/Плагин/Исследование.md",
	"Проекты/Плагин/Приёмка.md",
	"Проекты/Плагин/Дизайн/Карточки.md",
	"Проекты/Плагин/Дизайн/Папки.md",
	...demoImageSpecs.keys(),
	"Проекты/Вложения/Описание.pdf",
	"Проекты/Вложения/Настройки.json",
	"Проекты/Плагин/Длинное имя заметки с переносом на две строки.md",
	"Проекты/Плагин/ОченьДлинноеИмяЗаметкиБезПробеловДляПроверкиПереносаИОбрезки.md",
	"Личное/Обучение/Доска.canvas",
];
const demoDate = Date.UTC(2026, 0, 1);
const notes: GraphData["notes"] = paths.map((id, index) => {
	const separator = id.lastIndexOf("/");
	return {
		id,
		hasNoteProperties: demoProperties.has(id),
		label: /\.md$/i.test(id)
			? id.slice(separator + 1, -3)
			: id.slice(separator + 1),
		folder: separator < 0 ? "" : id.slice(0, separator),
		ctime: demoDate + index * 60_000,
		mtime:
			demoDate + (paths.length + ((index * 7) % paths.length)) * 60_000,
	};
});
const links: GraphData["links"] = [
	{ source: "Исследования/Обзор.md", target: "Проекты/План.md" },
	{ source: "Работа/Задачи.md", target: "Справочник/Команды.md" },
	{
		source: "Проекты/Плагин/План.md",
		target: "Проекты/Вложения/Схема.png",
	},
	{ source: "Начало.md", target: "Проекты/План.md" },
	{ source: "Проекты/План.md", target: "Проекты/Плагин/План.md" },
	{ source: "Проекты/Плагин/План.md", target: "Проекты/План.md" },
	{
		source: "Проекты/Плагин/План.md",
		target: "Проекты/Плагин/Дизайн/Папки.md",
	},
	{
		source: "Проекты/Плагин/Исследование.md",
		target: "Проекты/Плагин/Приёмка.md",
	},
	{
		source: "Проекты/Плагин/Дизайн/Папки.md",
		target: "Проекты/Плагин/Приёмка.md",
	},
	{
		source: "Проекты/Плагин/Приёмка.md",
		target: "Проекты/Идеи.md",
	},
];
const container = document.getElementById("graph");
if (!container) {
	throw new Error("Missing preview container");
}
const graph = new GraphRenderer(
	container,
	{
		imageResource: (path) => demoImageResource(path, container),
		getNoteProperties: (path) => demoProperties.get(path),
		open: (id) => {
			openedPath = id;
			updateStatus();
		},
	},
	t,
);
/** Reformat the current preview status without changing the selected note. */
function updateStatus(): void {
	const status = document.getElementById("preview-status");
	if (status) {
		status.textContent =
			openedPath === undefined
				? t("previewDescription")
				: t("previewOpen", { path: openedPath });
	}
}

/** Keep the demo shell and shared renderer on the same non-persisted language. */
function localize(): void {
	document.documentElement.lang = resolveLanguage(
		language,
		navigator.language,
	);
	document.title = t("previewTitle");
	updateStatus();
	graph.localize();
	graph.setReleaseNotes(
		localizeReleaseNotes(releaseNotes, document.documentElement.lang),
		false,
	);
}

localize();
void graph.setData({ folders, notes, links }, demoSummaries);
const observer = new ResizeObserver(() => graph.resize());
observer.observe(container);
window.addEventListener(
	"pagehide",
	() => {
		observer.disconnect();
		graph.dispose();
	},
	{ once: true },
);
