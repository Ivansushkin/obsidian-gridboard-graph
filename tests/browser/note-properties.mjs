import { getTranslator } from "../../src/i18n.ts";
import { GraphRenderer } from "../../src/renderer.ts";
import { assert, note, pressKey, sceneChanges, settle } from "./fixture.mjs";

const path = "Long property example.md";
const tags = [
	"#ремонт",
	"#кухня",
	"#замеры",
	"#столешница",
	"#техника",
	"#материалы",
	"#согласование",
	"#заказ",
	"#проверить-перед-заказом",
];
const summary = {
	status: "Ожидает повторного согласования",
	type: "Техническая документация",
	tags,
};
const details = {
	title: "Проверка размеров кухонной ниши перед заказом столешницы и техники",
	entries: [
		{ key: "status", value: summary.status },
		{ key: "type", value: summary.type },
		{ key: "tags", value: [...tags, 0, false] },
		{ key: "deadline", value: "2026-12-05" },
		{ key: "recorded", value: "2026-12-05T14:30:52.125+03:00" },
		{ key: "reviewed", value: false },
		{ key: "width", value: 0 },
		{ key: "updated", value: null },
		{
			key: "source",
			value: { measurement: "[[Notes/Source|Исходные замеры]]" },
			links: [
				{
					original: "[[Notes/Source|Исходные замеры]]",
					target: "Notes/Source",
					label: "Исходные замеры",
				},
			],
		},
	],
};
const data = {
	folders: [],
	notes: [{ ...note(path), hasNoteProperties: true, label: details.title }],
	links: [],
};

export async function runNoteProperties({ check, checkGraph }) {
	let link;
	await checkGraph(
		"note properties keep geometry when text changes and open a complete accessible dialog",
		async ({ host, graph, opened }) => {
			await graph.setData(data, new Map([[path, summary]]));
			const card = host.querySelector(".gg-note");
			const frame = card.querySelector(".gg-note-card");
			const toggle = host.querySelector(".gg-note-properties-toggle");
			assert(
				toggle.getAttribute("aria-checked") === "true" &&
					frame.getAttribute("height") === "92",
				"properties did not start enabled",
			);
			toggle.click();
			await settle(host);
			assert(
				toggle.getAttribute("aria-checked") === "false" &&
					frame.getAttribute("height") === "48",
				"disabling properties did not restore the ordinary height",
			);
			toggle.click();
			await settle(host);
			await new Promise(requestAnimationFrame);
			assert(
				frame.getAttribute("height") === "92",
				"the note did not expand",
			);
			const button = card.querySelector(".gg-note-properties-button");
			const tagsRow = card.querySelector(".gg-note-properties-tags");
			assert(
				tagsRow.querySelectorAll(".gg-note-property-tag:not([hidden])")
					.length < tags.length,
				"tags were not fitted to one row",
			);
			assert(
				tagsRow
					.querySelector(".gg-note-properties-overflow")
					.textContent.startsWith("+"),
				"hidden tags are not counted",
			);
			const transform = card.getAttribute("transform");
			const changes = await sceneChanges(card, () =>
				graph.setData(
					data,
					new Map([[path, { ...summary, status: "Готово" }]]),
				),
			);
			assert(
				card.querySelector(".gg-note-property-status").textContent ===
					"Готово",
				"updated status is missing",
			);
			assert(
				card.getAttribute("transform") === transform,
				"editing a status moved the note",
			);
			assert(
				!changes.some(
					({ attributeName }) =>
						attributeName === "transform" ||
						attributeName === "height",
				),
				"geometry was rewritten",
			);
			assert(
				button === card.querySelector(".gg-note-properties-button"),
				"the focused action was replaced",
			);

			card.querySelector(".gg-note-link").focus();
			assert(
				button.tabIndex === 0,
				"properties action is not reachable from the active card",
			);
			button.focus();
			button.click();
			const dialog = host.querySelector("dialog[open]");
			assert(
				dialog && opened.path === "",
				"properties action opened the file instead of a dialog",
			);
			assert(
				dialog.textContent.includes(details.title),
				"the complete title is missing",
			);
			assert(
				tags.every((tag) => dialog.textContent.includes(tag)),
				"the dialog does not contain every tag",
			);
			const tagValues = dialog
				.querySelectorAll(".gg-note-property-row")[2]
				.querySelector("dd");
			assert(
				tagValues.textContent.includes("0") &&
					tagValues.textContent.includes("Нет"),
				"mixed tag entries lost non-tag values",
			);
			const recorded = dialog.querySelector(
				'time[datetime="2026-12-05T14:30:52.125+03:00"]',
			);
			assert(
				recorded?.textContent.includes("14:30:52") &&
					recorded.textContent.includes("125 UTC+03:00"),
				"a recorded time lost its precision or offset",
			);

			assert(
				dialog.textContent.includes("Нет") &&
					dialog.textContent.includes("0") &&
					dialog.textContent.includes("—"),
				"false, zero or empty values were lost",
			);
			assert(
				dialog.textContent.includes("5 дек. 2026"),
				"date was not displayed in the graph locale",
			);
			dialog.querySelector(".gg-note-properties-close").click();
			await new Promise(requestAnimationFrame);
			assert(
				!dialog.open && document.activeElement === button,
				"focus did not return to the icon",
			);
			button.click();
			dialog.querySelector(".gg-note-property-link").click();
			assert(
				link?.[0] === "Notes/Source" && link?.[1] === path,
				"a property link used the wrong source path",
			);

			const longTags = [
				"#ремонт/кухня/согласование-столешницы-после-замеров",
				"#кухня",
			];
			await graph.setData(data, new Map([[path, { tags: longTags }]]));
			await new Promise(requestAnimationFrame);
			const first = tagsRow.querySelector(".gg-note-property-tag");
			assert(
				first.textContent === longTags[0] &&
					first.scrollWidth > first.clientWidth,
				"the very long first tag is not visually truncated",
			);
			assert(
				tagsRow.querySelector(".gg-note-properties-overflow")
					.textContent === "+1",
				"a visually shortened tag was counted as hidden",
			);
		},
		data,
		{
			getNoteProperties: () => details,
			openPropertyLink: (...args) => {
				link = args;
			},
		},
	);
	await checkGraph(
		"opening note properties freezes hover, incident links and folder pins until close",
		async ({ host, graph }) => {
			const source = "Folder/With properties.md";
			const neighbor = "Linked.md";
			const other = "Unrelated.md";
			await graph.setData(
				{
					folders: ["Folder"],
					notes: [
						{ ...note(source), hasNoteProperties: true },
						note(neighbor),
						note(other),
					],
					links: [{ source, target: neighbor }],
				},
				new Map([[source, summary]]),
			);
			const card = (id) => host.querySelector(`[data-note="${id}"]`);
			const svg = host.querySelector(".gg-canvas");
			const button = card(source).querySelector(
				".gg-note-properties-button",
			);
			const folder = host.querySelector('[data-folder="Folder"]');
			const edge = host.querySelector(".gg-edge");
			const pointer = (target, type, relatedTarget) => {
				target.dispatchEvent(
					new PointerEvent(type, { bubbles: true, relatedTarget }),
				);
			};
			pointer(button, "pointerover", svg);
			assert(
				card(source).classList.contains("is-active"),
				"the card was not initially hovered",
			);
			assert(
				folder.classList.contains("is-hovered"),
				"the folder was not initially hovered",
			);
			assert(
				card(neighbor).classList.contains("is-related") &&
					edge.classList.contains("is-active"),
				"the linked neighborhood was not highlighted",
			);
			const stage = host.querySelector(".gg-stage");
			const camera = stage.getAttribute("transform");

			button.click();
			const close = host.querySelector(
				"dialog[open] .gg-note-properties-close",
			);
			assert(close, "the dialog did not open");
			pointer(button, "pointerout", close);
			pointer(svg, "pointerleave", close);
			pointer(card(other), "pointerover", close);
			await new Promise(requestAnimationFrame);
			assert(
				card(source).classList.contains("is-active") &&
					!card(other).classList.contains("is-active"),
				"the modal changed which note is highlighted",
			);
			assert(
				card(neighbor).classList.contains("is-related") &&
					edge.classList.contains("is-active"),
				"the modal cleared the linked neighborhood",
			);
			assert(
				card(source).classList.contains("is-hovered") &&
					folder.classList.contains("is-hovered"),
				"hover pin visibility was not preserved",
			);
			assert(
				stage.getAttribute("transform") === camera,
				"the camera moved behind the modal",
			);

			const dialog = close.closest("dialog");
			const bounds = dialog.getBoundingClientRect();
			const inside = bounds.left + 2;
			const outside = bounds.left - 8;
			const clickDialog = (start, end = start) => {
				dialog.dispatchEvent(
					new PointerEvent("pointerdown", {
						bubbles: true,
						button: 0,
						clientX: start,
						clientY: bounds.top + 2,
					}),
				);
				dialog.dispatchEvent(
					new MouseEvent("click", {
						bubbles: true,
						button: 0,
						clientX: end,
						clientY: bounds.top + 2,
					}),
				);
			};
			clickDialog(inside);
			assert(dialog.open, "clicking inside the dialog dismissed it");
			clickDialog(inside, outside);
			assert(dialog.open, "a drag starting inside dismissed the dialog");
			clickDialog(outside);
			assert(
				!dialog.open,
				"clicking the backdrop did not dismiss the dialog",
			);
			assert(
				document.activeElement === button,
				"the backdrop did not restore focus",
			);
			pointer(card(other), "pointerover", svg);
			assert(
				card(other).classList.contains("is-active") &&
					!card(source).classList.contains("is-active"),
				"hover did not resume after close",
			);
		},
		data,
		{ getNoteProperties: () => details },
	);

	await checkGraph(
		"tag fitting batches measurements for changed rows and skips unchanged and empty rows",
		async ({ host, graph }) => {
			const paths = ["First.md", "Second.md", "Empty.md", "Unchanged.md"];
			const files = {
				folders: [],
				notes: paths.map((id) => ({
					...note(id),
					hasNoteProperties: true,
				})),
				links: [],
			};
			const unchanged = { tags: ["#previous"] };
			await graph.setData(files, new Map([[paths[3], unchanged]]));
			const summaries = new Map([
				[paths[0], { tags: ["#a", "#b", "#c"] }],
				[
					paths[1],
					{ tags: [`#${"long".repeat(25)}`, ...tags, "#tenth"] },
				],
				[paths[2], { status: "Ready", tags: [] }],
				[paths[3], { status: "Ready", tags: [...unchanged.tags] }],
			]);
			const rows = paths.map((id) =>
				host.querySelector(
					`[data-note="${id}"] .gg-note-properties-tags`,
				),
			);
			const observer = new MutationObserver(() => {});
			for (const row of rows) {
				observer.observe(row, {
					subtree: true,
					childList: true,
					attributes: true,
					characterData: true,
				});
			}
			const measured = new Set();
			const prepared = new Set();
			let firstRoundBatched = false;
			let writesBetweenReads = false;
			const indexOfRow = (element) =>
				rows.indexOf(element.closest(".gg-note-properties-tags"));
			const record = (element) => {
				const index = indexOfRow(element);
				if (index >= 0) {
					const writes = observer.takeRecords();
					if (writes.length) {
						writesBetweenReads ||= prepared.size > 0;
						for (const { target } of writes) {
							prepared.add(
								indexOfRow(
									target.nodeType === Node.ELEMENT_NODE
										? target
										: target.parentElement,
								),
							);
						}
						if (!measured.size) {
							firstRoundBatched =
								prepared.has(0) && prepared.has(1);
						}
					}
					prepared.delete(index);
					measured.add(index);
				}
			};
			const rect = Element.prototype.getBoundingClientRect;
			const metrics = [
				[Element.prototype, "clientWidth"],
				[Element.prototype, "scrollWidth"],
				[HTMLElement.prototype, "offsetWidth"],
			].map(([prototype, name]) => [
				prototype,
				name,
				Object.getOwnPropertyDescriptor(prototype, name),
			]);
			try {
				Element.prototype.getBoundingClientRect = function () {
					record(this);
					return rect.call(this);
				};
				for (const [prototype, name, descriptor] of metrics) {
					Object.defineProperty(prototype, name, {
						...descriptor,
						get() {
							record(this);
							return descriptor.get.call(this);
						},
					});
				}
				await graph.setData(files, summaries);
			} finally {
				observer.disconnect();
				Element.prototype.getBoundingClientRect = rect;
				for (const [prototype, name, descriptor] of metrics) {
					Object.defineProperty(prototype, name, descriptor);
				}
			}
			assert(
				measured.has(0) && measured.has(1),
				"changed tags were not measured",
			);
			assert(
				firstRoundBatched && !writesBetweenReads && prepared.size === 0,
				"tag updates invalidated layout during measurement",
			);
			assert(
				!measured.has(2) && !measured.has(3),
				"empty or unchanged tags were measured",
			);
			assert(
				rows[0].textContent === "#a#b#c",
				"short leading tags were lost or reordered",
			);
			assert(
				rows[1].lastElementChild.textContent === "+10" &&
					rows[1].firstElementChild.scrollWidth >
						rows[1].firstElementChild.clientWidth,
				"the trimmed first tag or the doubled-digit count was lost",
			);
			const shortened = new Map(summaries);
			shortened.set(paths[1], {
				tags: summaries.get(paths[1]).tags.slice(0, -1),
			});
			await graph.setData(files, shortened);
			assert(
				rows[1].lastElementChild.textContent === "+9" &&
					rows[1].scrollWidth <= rows[1].clientWidth,
				"removing a hidden tag did not update the fit for a shorter counter",
			);
			await graph.setData(
				files,
				new Map([
					[
						paths[0],
						{ tags: ["#a", "#b", `#${"long".repeat(25)}`, "#c"] },
					],
				]),
			);
			assert(
				rows[0].textContent === "#a#b+2" && rows[1].textContent === "",
				"the first tags were skipped or tags survived an empty summary",
			);
		},
	);

	await checkGraph(
		"crowded tag rows measure only candidates that could fit in the card",
		async ({ host, graph }) => {
			const row = host.querySelector(".gg-note-properties-tags");
			const observer = new MutationObserver(() => {});
			observer.observe(row, { childList: true });
			const crowded = Array.from(
				{ length: 10_000 },
				(_, index) => `#tag${index}`,
			);
			try {
				// A same-geometry update applies summaries synchronously.
				const update = graph.setData(
					data,
					new Map([
						[path, { tags: [`#${"long".repeat(25)}`, ...crowded] }],
					]),
				);
				const appended = observer
					.takeRecords()
					.reduce(
						(total, record) => total + record.addedNodes.length,
						0,
					);
				await update;
				assert(
					appended > 0 && appended < 20,
					"the row materialized tags beyond the fitting prefix",
				);
				assert(
					row.lastElementChild.textContent === "+10000",
					"the counter lost unseen tags",
				);
			} finally {
				observer.disconnect();
			}
		},
		data,
	);

	await checkGraph(
		"tag measurements retry when a hidden graph becomes visible and after a theme change",
		async ({ host, graph }) => {
			host.style.display = "none";
			await graph.setData(
				data,
				new Map([[path, { tags: ["#a", "#b", "#c"] }]]),
			);
			const row = host.querySelector(".gg-note-properties-tags");
			assert(
				!row.clientWidth,
				"fixture graph is measurable while hidden",
			);
			host.style.display = "";
			graph.resize();
			assert(
				row.textContent === "#a#b#c",
				"tags did not retry after becoming visible",
			);
			row.style.fontSize = "60px";
			graph.refreshPalette();
			assert(
				row.textContent === "#a+2" &&
					row.scrollWidth <= row.clientWidth,
				"the theme did not trigger an exact tag fit",
			);
		},
	);

	await checkGraph(
		"closing note properties resumes keyboard traversal of search matches",
		async ({ host, graph }) => {
			const source = "Folder/Match 1.md";
			const next = "Folder/Match 3.md";
			const files = {
				folders: ["Folder"],
				notes: [
					{ ...note(source), hasNoteProperties: true },
					note("Folder/Match 2.txt"),
					note(next),
				],
				links: [],
			};
			await graph.setData(files, new Map([[source, summary]]));
			const control = (id, className) =>
				host.querySelector(`[data-note="${id}"] .${className}`);
			const search = host.querySelector(".gg-search");
			const button = control(source, "gg-note-properties-button");
			search.focus();
			search.value = ".md";
			search.dispatchEvent(new Event("input"));
			assert(
				pressKey(search, "Enter") &&
					document.activeElement === control(source, "gg-note-link"),
				"search did not enter the first match",
			);
			button.focus();
			button.click();
			const dialog = host.querySelector("dialog[open]");
			assert(dialog, "properties did not open from a search result");
			await Promise.resolve();
			dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
			assert(
				document.activeElement === button,
				"dismissal did not restore the properties action",
			);
			assert(
				pressKey(button, "ArrowDown") &&
					document.activeElement === control(next, "gg-note-link"),
				"closing the modal lost traversal of the remaining matches",
			);
			assert(
				pressKey(document.activeElement, "Escape") &&
					document.activeElement === search &&
					search.value === ".md",
				"Escape did not return to the existing query",
			);
			pressKey(search, "Enter");
			button.focus();
			button.click();
			const preferences = { layoutBalance: 0, blockSpacing: 112 };
			await graph.applyLayoutState(preferences, preferences, "idle", {
				collapsedFolders: ["Folder"],
			});
			const sourceLink = control(source, "gg-note-link");
			assert(
				!dialog.open &&
					!button.isConnected &&
					document.activeElement === sourceLink,
				"losing the properties button did not focus its note by path",
			);
			assert(
				pressKey(sourceLink, "Escape") &&
					document.activeElement === search,
				"the fallback lost the existing result traversal",
			);
		},
		data,
		{ getNoteProperties: () => details },
	);

	await check(
		"open properties keep focused links and scroll through localization",
		async () => {
			const host = document
				.getElementById("host")
				.appendChild(document.createElement("div"));
			host.style.cssText = "width:100%;height:100%";
			let translate = getTranslator("en", "en");
			const rows = Array.from({ length: 40 }, (_, index) => ({
				key: `field_${index}`,
				value: false,
			}));
			const link = details.entries.at(-1);
			const graph = new GraphRenderer(
				host,
				{
					open() {},
					openPropertyLink() {},
					getNoteProperties: () => ({
						...details,
						entries: [
							...rows.slice(0, 12),
							link,
							...rows.slice(12),
							link,
						],
					}),
				},
				(...args) => translate(...args),
			);
			try {
				await graph.setData(data, new Map([[path, summary]]));
				host.querySelector(".gg-note-properties-button").click();
				const dialog = host.querySelector("dialog[open]");
				const list = dialog.querySelector(".gg-note-properties-list");
				const focused = list.querySelectorAll(
					".gg-note-property-link",
				)[1];
				focused.focus();
				list.scrollTop -= 12;
				const scroll = list.scrollTop;
				assert(
					scroll > 0 && document.activeElement === focused,
					"fixture did not focus a scrolled link",
				);
				graph.localize();
				assert(
					focused.isConnected &&
						document.activeElement === focused &&
						list.scrollTop === scroll,
					"same-locale synchronization rebuilt the open list",
				);
				translate = getTranslator("ru", "en");
				graph.localize();
				assert(
					dialog.textContent.includes("Нет") &&
						document.activeElement ===
							list.querySelectorAll(
								".gg-note-property-link",
							)[1] &&
						list.scrollTop === scroll,
					"switching language lost scroll, a repeated link's focus or translated values",
				);
			} finally {
				graph.dispose();
				host.remove();
			}
		},
	);
}
