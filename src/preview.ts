import { previewProperties } from "./preview-properties";
import {
	defaultAiSearch,
	type AiSearchPreferences,
} from "./settings/ai-search";
import type { AiActions, AiState } from "./ai/manager";
import { MODEL_SIZE } from "./ai/manifest";
import { displayTitle } from "./file-types";
import { PreviewSearchSource } from "./search/preview-source";
import { extractFields } from "./search/extract";
import releaseNotes from "./release-notes.json";
import { GraphRenderer } from "./renderer";
import { GraphDom } from "./rendering/dom";
import { localizeReleaseNotes } from "./rendering/release-notes";
import type { GraphData } from "./layout";
import { summarizeNoteProperties } from "./note-properties";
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
const demoProperties = new Map<string, Record<string, unknown>>([
	[
		propertiesDemoPath,
		{
			status: "Ожидает согласования с руководителем группы",
			type: "Техническая документация",
			deadline: "2026-12-05T14:30:52.125+03:00",
			tags: [
				"ремонт",
				"кухня",
				"замеры",
				"столешница",
				"техника",
				"материалы",
				"согласование",
				"заказ",
			],
		},
	],
	[
		longTagDemoPath,
		{
			status: "В работе",
			type: "Список задач",
			tags: [
				"ремонт/кухня/согласование-столешницы-после-повторных-замеров",
				"план",
				"декабрь",
			],
		},
	],
	["Проекты/Плагин/Приёмка.md", { status: "Готово", tags: ["проверка"] }],
]);

const demoSummaries = new Map(
	Array.from(demoProperties, ([path, fields]) => [
		path,
		summarizeNoteProperties(fields),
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
		hasNoteProperties: demoSummaries.has(id),
		label: displayTitle({ kind: "file", path: id }),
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
const demoText = new Map([
	[
		"Проекты/План.md",
		"# Подготовка\nСверить замеры кухни.\nСогласовать план работ и смету.",
	],
	["Работа/Задачи.md", "Согласовать план поставки материалов."],
	[
		"Личное/Обучение/Доска.canvas",
		JSON.stringify({
			nodes: [
				{
					id: "plan",
					type: "text",
					text: "План изучения английского языка",
				},
			],
			edges: [],
		}),
	],
	["Проекты/Вложения/Настройки.json", '{"layout":"grid"}'],
]);
const demoSource = new PreviewSearchSource([
	...folders.map((path) => ({ kind: "folder" as const, path, fields: [] })),
	...notes.map(({ id: path, label }) => ({
		kind: "file" as const,
		path,
		label,
		fields: extractFields(path, demoText.get(path) ?? "", {
			contentStart: 0,
			frontmatter: demoProperties.get(path),
		}),
	})),
]);
// A standalone demo never opens the profile database or downloads model files.
let options: AiSearchPreferences = defaultAiSearch;
let active = false;
const listeners = new Set<() => void>();
const searchSource = {
	pending: false,
	error: false,
	subscribe(fn: () => void) {
		listeners.add(fn);
		return () => listeners.delete(fn);
	},
	search: demoSource.search.bind(demoSource),
	verify: demoSource.verify.bind(demoSource),
	details: demoSource.details.bind(demoSource),
	semanticAvailable: () => active,
	semantic: (query: string) =>
		Promise.resolve(
			/budget|ремонт|kitchen|renovation|расходы|кухн/iu.test(query)
				? [{ path: "Проекты/План.md", stamp: "demo", similarity: 0.28 }]
				: [],
		),
	semanticDetails: () =>
		Promise.resolve({
			kind: "text" as const,
			semantic: true,
			text: "Сверить замеры кухни.",
			ranges: [] as [number, number][],
		}),
	dispose() {
		demoSource.dispose();
	},
};
function setActive(enabled: boolean) {
	active = enabled;
	graph.setSearchOptions(true, [], options);
	for (const listener of listeners) {
		listener();
	}
}
let previewTimer: number | undefined;
let showAi: (state: AiState) => void = () => {};
const previewAi: AiActions = {
	generateProperties: previewProperties,
	preview: true,
	subscribe(listener) {
		showAi = listener;
		listener({ phase: "initial" });
		return () => {
			window.clearInterval(previewTimer);
			showAi = () => {};
		};
	},
	refresh() {},
	install() {
		let percent = 0;
		showAi({ phase: "installing", received: 0 });
		previewTimer = window.setInterval(() => {
			percent += 2;
			if (percent === 100) {
				window.clearInterval(previewTimer);
				this.setEnabled(true);
			} else {
				showAi({
					phase: "installing",
					received: Math.ceil((percent * MODEL_SIZE) / 100),
				});
			}
		}, 100);
	},
	cancel() {
		setActive(false);
		window.clearInterval(previewTimer);
		showAi({ phase: "initial" });
	},
	setEnabled(enabled) {
		setActive(enabled);
		showAi({ phase: enabled ? "enabled" : "disabled", id: "demo" });
	},
	remove() {
		this.cancel();
	},
};
const graph = new GraphRenderer(
	container,
	{
		searchSource,
		ai: previewAi,
		changeAiSearch: (patch) => {
			options = { ...options, ...patch };
			graph.setSearchOptions(true, [], options);
		},
		imageResource: (path) => demoImageResource(path, container),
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
		searchSource.dispose();
	},
	{ once: true },
);
