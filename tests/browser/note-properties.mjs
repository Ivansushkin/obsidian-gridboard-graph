import { assert, note, pressKey, sceneChanges, settle } from "./fixture.mjs";

const path = "A/Plan.md";
const title =
	"Проверка размеров кухонной ниши перед заказом столешницы и техники и согласование чертежей с проектировщиком";
const compact = { status: "Готово", type: "Проект", tags: ["#дом"] };
const crowded = {
	status: "Ожидает согласования с руководителем группы",
	type: "Техническая документация",
	deadline: "2026-12-31T23:30:52.12560-08:00",
	tags: [
		...Array.from({ length: 47 }, (_, i) => "#ремонт/кухня-" + i),
		"#" + "длинный".repeat(12),
	],
};
const data = {
	folders: ["A", "A/B"],
	notes: [
		{ ...note(path), label: title, hasNoteProperties: true },
		{ ...note("A/Blank.md"), label: title },
		{ ...note("A/B/Child.md"), label: title },
		note("A/Manual.pdf"),
		note("A/Image.png"),
		note("root.md"),
	],
	links: [{ source: path, target: "A/Blank.md" }],
};
const map = (value) => new Map([[path, value]]);
const prefs = { layoutBalance: 0, blockSpacing: 112 };
const change = (graph, enabled, options = {}) =>
	graph.applyLayoutState(prefs, prefs, "idle", {
		grid: { enabled, rootCollapsed: false, exceptions: [] },
		...options,
	});
const file = (host, id = path) => host.querySelector(`[data-note="${id}"]`);
const width = (card) => card.querySelector(".gg-note-card").width.baseVal.value;
const height = (card) =>
	card.querySelector(".gg-note-card").height.baseVal.value;
function checkTitleLines(card, lines) {
	const heading = card.querySelector(".gg-property-title");
	const lineHeight = parseFloat(getComputedStyle(heading).lineHeight);
	assert(
		heading.clientHeight === lines * lineHeight &&
			heading.scrollHeight > heading.clientHeight &&
			heading.getBoundingClientRect().bottom <=
				card.querySelector(".gg-note-card").getBoundingClientRect()
					.bottom,
		`${card.dataset.note}: expected ${lines} visible title lines inside the card`,
	);
}

function titleInsets(card) {
	const heading = card.querySelector(".gg-property-title");
	const range = heading.ownerDocument.createRange();
	range.selectNodeContents(heading);
	const [first, second] = range.getClientRects();
	assert(
		first && second && Math.abs(first.left - second.left) < 0.5,
		"first line of a square title is indented",
	);
	const frame = card.querySelector(".gg-note-card").getBoundingClientRect();
	const scale = frame.width / width(card);
	return [(first.left - frame.left) / scale, (first.top - frame.top) / scale];
}

function checkTags(card, tags) {
	const group = card.querySelector(".gg-note-properties-tags");
	const children = Array.from(group.children);
	assert(
		children.length === tags.length &&
			children.every((node, i) => node.textContent === tags[i]),
		"tags were lost, reordered or counted",
	);
	const frame = card.querySelector(".gg-note-card").getBoundingClientRect();
	const last = children.at(-1).getBoundingClientRect();
	assert(
		last.width > 0 &&
			last.right <= frame.right + 0.5 &&
			last.bottom <= frame.bottom + 0.5 &&
			group.scrollWidth <= group.clientWidth + 1,
		"the last nested tag was clipped",
	);
}

export async function runNoteProperties({ checkGraph }) {
	await checkGraph(
		"local properties work against either default without changing descendants or folding",
		async ({ host, graph }) => {
			await graph.setData(data, map(compact));
			const folder = host.querySelector('[data-folder="A"]');
			const local = folder.querySelector(".gg-folder-properties-toggle");
			const global = host.querySelector(".gg-properties-button");
			const settings = host.querySelector(".gg-note-properties-toggle");
			const click = async (button) => {
				button.click();
				await settle(host);
			};
			const mode = (key) =>
				folder.querySelector('[data-display-mode="' + key + '"]');
			const child = () => file(host, "A/B/Child.md");
			await click(global);
			local.click();
			local.click();
			await settle(host);
			assert(
				local.getAttribute("aria-pressed") === "false" &&
					width(file(host)) === 204,
				"second toggle lost during layout",
			);
			local.focus();
			await click(local);
			assert(
				document.activeElement === local &&
					local.tabIndex === 0 &&
					local.getAttribute("aria-pressed") === "true" &&
					global.getAttribute("aria-pressed") === "false" &&
					settings.getAttribute("aria-checked") === "false",
				"local button did not stay independent",
			);
			assert(
				width(file(host)) === 260 && global.title.includes("сбросятся"),
				"missing local fields or reset hint",
			);
			checkTitleLines(child(), 2);
			await click(mode("folded"));
			local.focus();
			const stage = host.querySelector(".gg-stage");
			const camera = stage.getAttribute("transform");
			const changes = await sceneChanges(host, async () => {
				await click(local);
				await graph.setData(data, map(crowded));
				await click(local);
			});
			assert(
				!file(host) &&
					stage.getAttribute("transform") === camera &&
					mode("folded").getAttribute("aria-pressed") === "true" &&
					document.activeElement === local &&
					!changes.some((r) =>
						Array.from(r.addedNodes).some((el) =>
							el.classList?.contains("gg-property-measure"),
						),
					),
				"changing folded properties expanded or measured hidden notes",
			);
			await click(mode("compact"));
			assert(
				!file(host).querySelector(".gg-note-properties-summary") &&
					local.getAttribute("aria-pressed") === "true",
				"compact lost the stored setting",
			);
			await click(mode("full"));
			checkTags(file(host), crowded.tags);
			await click(settings);
			await click(local);
			assert(
				width(file(host)) === 204 &&
					global.getAttribute("aria-pressed") === "true",
				"global on overrode local off",
			);
			checkTitleLines(file(host), 2);
			checkTitleLines(child(), 3);
			await click(global);
			assert(
				local.getAttribute("aria-pressed") === "false" &&
					!global.title.includes("сбросятся"),
				"bulk action did not clear overrides",
			);
		},
		null,
	);

	await checkGraph(
		"full list shows only card fields, keeps focus and restores the original folder width",
		async ({ host, graph, opened }) => {
			await graph.setData(data, map(compact));
			const card = file(host);
			const link = card.querySelector(".gg-note-link");
			const blank = file(host, "A/Blank.md");
			const child = file(host, "A/B/Child.md");
			const image = file(host, "A/Image.png");
			const toggle = host.querySelector(".gg-note-properties-toggle");
			const quick = host.querySelector(".gg-properties-button");
			const heading = card.querySelector(".gg-property-title");
			assert(
				width(card) === 260 &&
					width(blank) === 260 &&
					width(image) === 260 &&
					width(file(host, "A/B/Child.md")) === 204,
				"folder width leaked to its children or skipped a sibling",
			);
			assert(heading.title === title, "title lost its tooltip");
			checkTitleLines(card, 3);
			checkTitleLines(child, 3);
			assert(
				!blank.querySelector(
					".gg-note-properties-facts,.gg-note-properties-tags",
				) && height(blank) < height(card),
				"empty sibling kept a blank row",
			);
			assert(
				card.querySelector(".gg-note-property-status.is-done") &&
					!card.querySelector("button"),
				"unexpected controls or status",
			);
			link.focus();
			assert(
				pressKey(link, "Enter") && opened.path === path,
				"Enter did not open the note",
			);
			const initialHeight = height(card);
			await graph.setData(data, map(crowded));
			assert(
				height(card) > initialHeight && document.activeElement === link,
				"a larger card lost focus or failed to grow",
			);
			checkTags(card, crowded.tags);
			assert(
				card.querySelector(".gg-note-properties-tags").title ===
					"tags" &&
					link.getAttribute("aria-description").includes("status · "),
				"card translated a property name",
			);
			const deadline = card.querySelector(".gg-note-property-deadline");
			assert(
				deadline.textContent.includes("23:30") &&
					deadline.title.includes("23:30:52.12560 UTC-08:00") &&
					deadline.title.includes("2026") &&
					link.getAttribute("aria-description").includes("UTC-08:00"),
				"deadline changed time, precision or offset",
			);
			opened.path = "";
			const item = card.querySelector(".gg-note-property-status");
			assert(
				item.classList.contains("is-neutral") &&
					item.textContent === crowded.status,
				"custom status inherited a built-in tone or lost its label",
			);
			item.click();
			assert(
				opened.path === path && !host.querySelector("dialog[open]"),
				"card content intercepted opening",
			);
			quick.focus();
			graph.setSettingsState(true, true);
			quick.click();
			assert(
				quick.getAttribute("aria-disabled") === "true" &&
					quick.getAttribute("aria-pressed") === "true" &&
					toggle.getAttribute("aria-checked") === "true",
				"busy toolbar changed the properties preference",
			);
			graph.setSettingsState(true, false);
			quick.click();
			await settle(host);
			assert(
				document.activeElement === quick &&
					quick.getAttribute("aria-pressed") === "false" &&
					quick.title === "Показать свойства" &&
					toggle.getAttribute("aria-checked") === "false",
				"toolbar lost focus or did not switch off the settings control",
			);
			checkTitleLines(card, 2);
			checkTitleLines(child, 2);
			assert(
				width(card) === 204 &&
					height(card) === 48 &&
					width(image) === 204 &&
					!card.querySelector(".gg-note-properties-summary") &&
					!link.hasAttribute("aria-description"),
				"ordinary cards did not return",
			);
			toggle.click();
			await settle(host);
			assert(
				quick.getAttribute("aria-pressed") === "true" &&
					quick.title === "Скрыть свойства" &&
					toggle.getAttribute("aria-checked") === "true",
				"settings did not restore the toolbar action",
			);
			checkTitleLines(card, 3);
			checkTitleLines(child, 3);
			checkTags(card, crowded.tags);
			assert(
				width(image) === 260 &&
					image.querySelector("foreignObject.gg-note-pin-box"),
				"file did not return to expanded width",
			);
		},
		null,
	);

	await checkGraph(
		"the largest direct note sets one square size across file types and can shrink",
		async ({ host, graph }) => {
			await graph.setData(data, map(compact));
			await change(graph, true);
			const card = file(host);
			const side = width(card);
			const pdf = file(host, "A/Manual.pdf");
			const heading = card.querySelector(".gg-property-title");
			const insets = titleInsets(card);
			checkTitleLines(card, 3);
			checkTitleLines(file(host, "A/Blank.md"), 5);
			assert(
				heading.title === title &&
					side === 152 &&
					height(card) === side,
				"hidden title lines enlarged the grid or lost the full title",
			);
			checkTags(card, compact.tags);
			assert(
				width(pdf) === side &&
					width(file(host, "root.md")) === 120 &&
					width(file(host, "A/B/Child.md")) === 120,
				"unexpected initial square size",
			);
			await graph.setData(data, map(crowded));
			const large = width(card);
			assert(
				large > side &&
					[
						card,
						pdf,
						file(host, "A/Blank.md"),
						file(host, "A/Image.png"),
					].every(
						(el) => width(el) === large && height(el) === large,
					),
				"nonuniform squares after edit",
			);
			checkTags(card, crowded.tags);
			assert(
				getComputedStyle(card.querySelector(".gg-note-icon"))
					.display === "none" &&
					getComputedStyle(pdf.querySelector(".gg-note-icon"))
						.display !== "none",
				"file type icons are wrong",
			);
			await change(graph, true, { collapsedFolders: ["A"] });
			assert(
				width(card) === 63 &&
					!card.querySelector(".gg-note-properties-summary"),
				"compact grid retained properties",
			);
			await graph.setData(data, map(compact));
			await change(graph, true, { collapsedFolders: [] });
			assert(
				width(card) === side && width(pdf) === side,
				"stale folder maximum survived expanding",
			);
			await graph.setData({
				...data,
				notes: data.notes.map((item) => ({
					...item,
					hasNoteProperties: false,
				})),
			});
			const plainInsets = titleInsets(card);
			checkTitleLines(card, 5);
			assert(
				width(card) === 120 &&
					!card.querySelector(".gg-note-properties-summary") &&
					getComputedStyle(card.querySelector(".gg-note-icon"))
						.display === "none" &&
					plainInsets.every(
						(value, i) => Math.abs(value - insets[i]) < 0.5,
					),
				"removing the final property changed the heading or left the grid expanded",
			);
			const toggle = host.querySelector(".gg-properties-button");
			toggle.click();
			await settle(host);
			checkTitleLines(card, 3);
			assert(
				width(card) === 88 && width(pdf) === 88,
				"disabling properties did not restore the standard grid",
			);
			toggle.click();
			await settle(host);
			checkTitleLines(card, 5);
			assert(
				width(card) === 120 && width(pdf) === 120,
				"enabling properties did not resize the title-only grid",
			);
		},
		null,
	);

	await checkGraph(
		"a list-only height edit waits for the folder to leave grid view",
		async ({ host, graph }) => {
			const files = {
				folders: ["A"],
				notes: [{ ...note(path), hasNoteProperties: true }],
				links: [],
			};
			const status = { status: "Done", tags: [] };
			await graph.setData(files, map(status));
			const card = file(host);
			const initial = height(card);
			await change(graph, false, {
				grid: {
					enabled: false,
					rootCollapsed: false,
					exceptions: ["A"],
				},
			});
			const side = height(card);
			const update = graph.setData(
				files,
				map({ ...status, tags: ["#trip"] }),
			);
			assert(
				host.querySelector(".gg-canvas").getAttribute("aria-busy") ===
					"false",
				"an unused list height triggered a new grid layout",
			);
			await update;
			checkTags(card, ["#trip"]);
			assert(height(card) === side, "a short tag changed the square");
			await change(graph, false);
			assert(height(card) > initial, "the list reused the old height");
			checkTags(card, ["#trip"]);
		},
		null,
	);

	async function showHiddenGraph(host, graph) {
		host.style.display = "none";
		await graph.setData(data, map(crowded));
		host.style.display = "";
		graph.resize();
		graph.resize();
	}

	await checkGraph(
		"manual zoom cancels the first fit while a hidden view is being measured",
		async ({ host, graph }) => {
			await showHiddenGraph(host, graph);
			const camera = () =>
				host.querySelector(".gg-stage").getAttribute("transform");
			const before = camera();
			pressKey(host.querySelector(".gg-canvas"), "+");
			const manual = camera();
			await settle(host);
			assert(
				manual !== before && camera() === manual,
				"the pending first fit reset manual zoom",
			);
		},
		null,
	);

	await checkGraph(
		"hidden views remeasure, same-size edits preserve geometry, latest metadata wins",
		async ({ host, graph }) => {
			await showHiddenGraph(host, graph);
			await settle(host);
			const card = file(host);
			checkTags(card, crowded.tags);
			const canvas = host.querySelector(".gg-canvas");
			const camera = () =>
				host.querySelector(".gg-stage").getAttribute("transform");
			const first = camera();
			assert(
				pressKey(canvas, "0") && camera() === first,
				"first fit used provisional card sizes",
			);
			await graph.setData(
				data,
				map({ status: "Не готово", deadline: "2027-02-30", tags: [] }),
			);
			assert(
				card.querySelector(".is-neutral") &&
					card.querySelector(".gg-note-property-deadline")
						.textContent === "2027-02-30" &&
					!card.querySelector(".gg-note-properties-tags"),
				"invalid date was normalized or unknown status classified",
			);
			const changes = await sceneChanges(card, () =>
				graph.setData(
					data,
					map({
						status: "Не готово",
						deadline: "2027-02-31",
						tags: [],
					}),
				),
			);
			assert(
				card.querySelector(".gg-note-property-deadline").textContent ===
					"2027-02-31" &&
					!changes.some(
						({ attributeName }) =>
							attributeName === "transform" ||
							attributeName === "height",
					),
				"same-size edit changed the frame or lost the deadline",
			);
			await Promise.all([
				graph.setData(data, map(crowded)),
				graph.setData(data, map(compact)),
			]);
			checkTags(card, compact.tags);
			assert(
				card.querySelector(".is-done") &&
					!card.querySelector(".gg-note-property-deadline"),
				"late worker result replaced newer contents",
			);
		},
		null,
	);

	await checkGraph(
		"folded folders defer measurements until the edited note becomes visible",
		async ({ host, graph }) => {
			const nested = "A/B/Child.md";
			const files = {
				...data,
				notes: data.notes.map((item) => ({
					...item,
					hasNoteProperties: item.id === nested,
				})),
			};
			await change(graph, true, { foldedFolders: ["A"] });
			const mutations = await sceneChanges(host, async () => {
				await graph.setData(files, new Map([[nested, compact]]));
				await graph.setData(files, new Map([[nested, crowded]]));
			});
			assert(
				!file(host, nested) &&
					!mutations.some((change) =>
						Array.from(change.addedNodes).some((el) =>
							el.classList?.contains("gg-property-measure"),
						),
					),
				"a hidden branch built property cards",
			);
			await change(graph, true, { foldedFolders: [] });
			const card = file(host, nested);
			checkTags(card, crowded.tags);
			assert(
				width(card) > width(file(host)) && width(file(host)) === 120,
				"expanded child changed its parent grid",
			);
			const before = width(card);
			const style = host.ownerDocument.createElement("style");
			style.textContent =
				".gg-note-properties-tags .gg-note-property-tag {font-size: 19px; line-height: 24px}";
			host.append(style);
			graph.refreshPalette();
			await settle(host);
			assert(
				width(card) > before,
				"a larger theme font reused stale measurements",
			);
			checkTags(card, crowded.tags);
		},
		null,
	);

	await checkGraph(
		"each combination of visible fields fits both modes without empty rows",
		async ({ host, graph }) => {
			const entries = Object.entries({
				...compact,
				deadline: "2028-02-29T00:00:00Z",
			});
			const notes = Array.from({ length: 16 }, (_, mask) => ({
				...note("Mix/" + mask + ".md"),
				hasNoteProperties: mask !== 0,
			}));
			const sums = new Map(
				notes.slice(1).map(({ id }, index) => [
					id,
					{
						tags: [],
						...Object.fromEntries(
							entries.filter(
								(_, bit) => ((index + 1) & (1 << bit)) !== 0,
							),
						),
					},
				]),
			);
			await graph.setData({ folders: ["Mix"], notes, links: [] }, sums);
			for (const grid of [false, true]) {
				await change(graph, grid);
				for (const { id } of notes) {
					const card = file(host, id);
					const summary = sums.get(id);
					const body = card.querySelector(
						".gg-note-properties-summary",
					);
					assert(
						body.scrollHeight <= body.clientHeight + 1 &&
							body.scrollWidth <= body.clientWidth + 1,
						"property card overflows " + id,
					);
					for (const [key] of entries) {
						const selector =
							key === "tags"
								? ".gg-note-properties-tags"
								: ".gg-note-property-" + key;
						assert(
							Boolean(body.querySelector(selector)) ===
								Boolean(
									key === "tags"
										? summary?.tags.length
										: summary?.[key],
								),
							"unexpected " + key + " in " + id,
						);
					}
				}
			}
		},
		null,
	);

	await checkGraph(
		"image in a property folder resizes without needing a change in height",
		async ({ host, graph }) => {
			const bare = {
				...data,
				notes: data.notes.map((item) => ({
					...item,
					hasNoteProperties: false,
				})),
			};
			await graph.setData(bare);
			await change(graph, false, { imagePreviews: true });
			const image = file(host, "A/Image.png");
			const previewWidth = () =>
				image
					.querySelector(".gg-image-preview")
					.closest("foreignObject").width.baseVal.value;
			const initial = previewWidth();
			const originalHeight = height(image);
			await graph.setData(data, map(compact));
			assert(
				previewWidth() === initial + 56 &&
					height(image) === originalHeight,
				"preview did not follow width-only change",
			);
			await change(graph, true);
			assert(
				previewWidth() === width(image),
				"square crop has stale bounds",
			);
			await change(graph, false);
			await graph.setData(bare);
			assert(
				previewWidth() === initial,
				"list preview retained the expanded width",
			);
		},
		null,
		{
			imageResource: () =>
				"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='8' height='8'/%3E",
		},
	);
}
