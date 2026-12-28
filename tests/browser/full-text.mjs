import { SearchCache } from "../../src/search/cache.ts";
import { SearchClient } from "../../src/search/client.ts";
import { extractFields } from "../../src/search/extract.ts";
import { PreviewSearchSource } from "../../src/search/preview-source.ts";
import {
	assert,
	note,
	pressKey,
	setSearchInput,
	withGraph,
} from "./fixture.mjs";

async function until(condition) {
	const start = performance.now();
	while (!condition()) {
		if (performance.now() - start > 5000) {
			throw new Error("search did not settle: " + condition);
		}
		await new Promise(requestAnimationFrame);
	}
}

function documentFor(path, text, frontmatter) {
	return {
		kind: "file",
		path,
		fields: extractFields(path, text, { contentStart: 0, frontmatter }),
	};
}

/** Republish a single synthetic query without racing the input debounce. */
async function withRepublishedResults(run, count = 2) {
	const paths = Array.from({ length: count }, (_, i) => "File " + i + ".md");
	const snapshot = { folders: [], notes: paths.map(note), links: [] };
	let notify;
	let order = paths;
	const reads = new Map();
	const fragment = (offset, text) => ({
		kind: "text",
		text: "needle " + text,
		offset,
		ranges: [[0, 6]],
	});
	const first = fragment(10, "first");
	const second = fragment(100, "second");
	let details = [first, second];
	const source = {
		pending: false,
		error: false,
		subscribe(listener) {
			notify = listener;
			return () => {};
		},
		async search() {
			return order.map((path) => ({
				kind: "file",
				path,
				score: 1,
				partial: false,
			}));
		},
		async details(query, { path }) {
			reads.set(path, (reads.get(path) ?? 0) + 1);
			return details;
		},
	};
	await withGraph(
		async ({ host, graph, opened }) => {
			const input = host.querySelector(".gg-search");
			const grid = host.querySelector(".gg-search-results");
			const select = () => grid.querySelector('[aria-selected="true"]');
			const press = (key, options) => pressKey(input, key, options);
			const type = (value) =>
				setSearchInput(input, value, { focus: true });
			const update = async (
				hits,
				matches = details,
				pending = false,
				error = false,
			) => {
				const previous = grid.querySelector(".gg-search-result");
				order = hits;
				details = matches;
				source.pending = pending;
				source.error = error;
				notify();
				await until(
					() =>
						!previous.isConnected &&
						grid.getAttribute("aria-busy") === String(pending),
				);
			};
			type("needle");
			await until(() => grid.querySelector(".gg-search-more"));
			await run({
				host,
				graph,
				opened,
				snapshot,
				paths,
				input,
				grid,
				select,
				press,
				update,
				first,
				second,
				reads,
			});
		},
		snapshot,
		{ searchSource: source },
	);
}

export async function runFullText({ check }) {
	const docs = [
		documentFor(
			"A/Plan.md",
			"# Раздел\nЗелёный маяк\nВторой маяк\nпроектами working 日本語 QA-128",
			{ aliases: ["Фонарь"], project: { owner: "Dana" } },
		),
		documentFor("Archive/Plan.md", "Зелёный высокий маяк"),
		documentFor(
			"Archive2/Map.canvas",
			JSON.stringify({
				nodes: [
					{ id: "a", type: "text", text: "маяк" },
					{ type: "group", label: "Лагуна" },
				],
				edges: [{ label: "Маршрут" }],
			}),
		),
		documentFor("log.txt", "Строка справочника"),
		documentFor("table.csv", "hello,columns"),
		documentFor("data.json", '{"flag":"active"}'),
		documentFor("photo.pdf", "ignored"),
	];
	await check(
		"Bundled search worker restores gzip from IndexedDB, updates and isolates vaults",
		async () => {
			const key = "synthetic-" + crypto.randomUUID();
			const cache = new SearchCache(key);
			const second = new SearchCache(key + "-two");
			const client = new SearchClient();
			try {
				await client.upsert(docs);
				for (const [query, index] of [
					["зелёный", 0],
					["проекты", 0],
					["worked", 0],
					["vfzr", 0],
					["проектамй", 0],
					["фонарь", 0],
					["dana", 0],
					["日本", 0],
					["qa-128", 0],
					["лагуна", 2],
					["маршрут", 2],
					["справоч", 3],
					["columns", 4],
					["active", 5],
					["pdf", 6],
				]) {
					const hits = await client.search(query);
					assert(
						hits.some((hit) => hit.path === docs[index].path),
						"missed " + query,
					);
					assert(
						(await client.details(query, docs[index])).length,
						"no snippet for " + query,
					);
				}
				assert(
					!(await client.search("ignored")).length,
					"read an unsupported file",
				);
				assert(
					(await client.details("маяк", docs[2]))[0].canvas?.id ===
						"a",
					"lost Canvas location",
				);
				const before = await client.search("зелёный маяк");
				assert(
					before.length === 3 &&
						before[2].partial &&
						!before[1].partial,
					"partial matches displaced complete hits",
				);
				const index = await client.save();
				assert(
					new Uint8Array(index)[0] === 31,
					"snapshot was not compressed",
				);
				await cache.configure("a", true);
				await cache.save("a", {
					index,
					stamps: new Map([[docs[0].path, "1"]]),
				});
				await cache.mark("a", [docs[1].path]);
				await second.configure("a", false);
				assert(
					!(await second.load("a")),
					"snapshot leaked across vaults",
				);
				const saved = await cache.load("a");
				assert(
					saved.dirty.includes(docs[1].path) &&
						saved.stamps.get(docs[0].path) === "1",
					"lost pending update",
				);
				await client.remove(docs.map((doc) => doc.path));
				assert(
					!(await client.search("маяк")).length,
					"retained deleted files",
				);
				await client.load(saved.index);
				assert(
					JSON.stringify(before) ===
						JSON.stringify(await client.search("зелёный маяк")),
					"changed ranking on restore",
				);
				await client.upsert([documentFor(docs[0].path, "изменение")]);
				assert(
					!(await client.search("фонарь")).length &&
						(await client.search("изменение")).length === 1,
					"stale replaced document",
				);
				await cache.configure("b", false);
				assert(
					!(await cache.load("a")) && !(await cache.load("b")),
					"policy change retained stale snapshot",
				);
			} finally {
				client.dispose();
				cache.dispose();
				second.dispose();
				for (const name of [key, key + "-two"]) {
					indexedDB.deleteDatabase("gridboard-search:" + name);
				}
			}
		},
	);
	await check(
		"Markdown excerpts preserve source offsets and distinguish code from tags",
		async () => {
			const yaml =
				"---\nchild:\n  deadline: 2026-03-04\ndeadline: 2027-01-02T03:04:05+03:00\n---\n";
			const text = yaml + "😀 #topic unrelated\n~~~\n#topic\n~~~\n";
			const doc = {
				path: "Dates.md",
				kind: "file",
				fields: extractFields("Dates.md", text, {
					contentStart: yaml.length,
					frontmatter: {
						child: { deadline: new Date("2026-03-04") },
						deadline: new Date("2027-01-02T03:04:05+03:00"),
					},
				}),
			};
			const client = new SearchClient();
			try {
				await client.upsert([doc]);
				const [deadline] = await client.details("2027-01-02", doc);
				assert(
					deadline.text.includes("T03:04:05+03:00") &&
						text.startsWith(deadline.text, deadline.offset),
					"root timestamp lost its offset or timezone",
				);
				const [tag, code] = await client.details("topic", doc);
				assert(
					tag.kind === "tag" &&
						tag.offset === text.indexOf("#topic") &&
						code.kind === "text",
					"incorrect inline offsets or code classified as a tag",
				);
				assert(
					(await client.details("unrelated", doc))[0].kind === "text",
					"tag weight leaked into surrounding prose",
				);
			} finally {
				client.dispose();
			}
		},
	);
	await check(
		"Literal verification corrects coverage and reuses the visible excerpts",
		async () => {
			const files = [
				documentFor("Z/Plan.md", "план a b 测 示例 试"),
				documentFor("A/Plan.md", "план a.b 测试"),
				documentFor("Third.md", "план"),
				documentFor("Fourth.md", "a b"),
				documentFor("план.md", "a.b"),
			];
			const source = new PreviewSearchSource(files);
			let reads = 0;
			const details = source.details.bind(source);
			source.details = (...args) => {
				reads++;
				return details(...args);
			};
			try {
				await withGraph(
					async ({ host }) => {
						const input = host.querySelector(".gg-search");
						const grid = host.querySelector(".gg-search-results");
						const query = async (value) => {
							setSearchInput(input, value, { focus: true });
							await until(
								() =>
									grid.getAttribute("aria-busy") ===
										"false" && grid.querySelector("mark"),
							);
							return [
								...grid.querySelectorAll(".gg-search-result"),
							].map(
								(row) =>
									row.dataset.path +
									(row.querySelector(".gg-search-partial")
										? "?"
										: ""),
							);
						};
						const mixed = await query("план a.b");
						assert(
							mixed.length === 4 &&
								mixed.slice(0, 2).includes("A/Plan.md") &&
								mixed.slice(0, 2).includes("план.md") &&
								mixed.includes("Z/Plan.md?") &&
								mixed.includes("Third.md?"),
							"a punctuation gap counted as an exact match",
						);
						reads = 0;
						const phrase = await query('план "a.b"');
						assert(
							phrase.length === 2 &&
								phrase.includes("A/Plan.md") &&
								phrase.includes("план.md"),
							"required literal missing or lost a filename match",
						);
						assert(reads === 0, "reread a verified excerpt");
						const cjk = await query("план 测试");
						assert(
							cjk[0] === "A/Plan.md" &&
								cjk.includes("Z/Plan.md?"),
							"disjoint CJK tokens counted as a phrase",
						);
						assert(
							(await query("Plan")).join("|") ===
								"A/Plan.md|Z/Plan.md",
							"index insertion order broke a tie",
						);
					},
					{
						folders: ["A", "Z"],
						notes: files.map((file) => note(file.path)),
						links: [],
					},
					{ searchSource: source },
				);
			} finally {
				source.dispose();
			}
		},
	);
	await check(
		"Path hits with more matches reserve no empty excerpt and one-line snippets shrink",
		async () => {
			const folder = "Ремонт";
			const files = [
				documentFor(
					folder + "/Чеклист.md",
					"Ремонт кухни\nРемонт ванной",
				),
				documentFor(
					"Смета.md",
					"# Бюджет на ремонт\nРасходы на ремонт",
				),
				documentFor("Список.md", "Ремонт стен\nРемонт окон"),
			];
			const source = new PreviewSearchSource(files);
			try {
				await withGraph(
					async ({ host }) => {
						const input = host.querySelector(".gg-search");
						const grid = host.querySelector(".gg-search-results");
						setSearchInput(input, "ремонт", { focus: true });
						await until(
							() =>
								grid.querySelectorAll(".gg-search-more")
									.length === 3,
						);
						const checkSpacing = () => {
							const rows = Array.from(
								grid.querySelectorAll(".gg-search-result"),
							);
							assert(rows.length === 3, "missing results");
							for (const [i, row] of rows.entries()) {
								const snippet =
									row.querySelector(".gg-search-snippet");
								const path =
									row.querySelector(".gg-search-path");
								const last =
									snippet ??
									row.querySelector(".gg-search-heading");
								const gap =
									path.getBoundingClientRect().top -
									last.getBoundingClientRect().bottom;
								assert(
									gap >= 4 && gap <= 9,
									"empty line above path: " + gap,
								);
								if (row.dataset.path === files[0].path) {
									assert(
										!snippet && path.querySelector("mark"),
										"path match replaced by a body excerpt",
									);
								}
								if (i) {
									assert(
										Math.abs(
											row.getBoundingClientRect().top -
												rows[
													i - 1
												].getBoundingClientRect()
													.bottom,
										) < 1,
										"gap between virtual rows",
									);
								}
							}
						};
						checkSpacing();
						grid.querySelector(
							'[data-path="Ремонт/Чеклист.md"] .gg-search-more',
						).click();
						await until(() =>
							grid.querySelector(".gg-search-fragment"),
						);
						pressKey(input, "Escape");
						await until(
							() =>
								grid.querySelectorAll(".gg-search-more")
									.length === 3,
						);
						checkSpacing();
					},
					{
						folders: [folder],
						notes: files.map((doc) => note(doc.path)),
						links: [],
					},
					{ searchSource: source },
				);
			} finally {
				source.dispose();
			}
		},
	);
	await check(
		"Search excerpts keep both lines above the path and More across mixed row heights",
		async () => {
			const folder = "Projects/Archive/" + "Long folder name ".repeat(5);
			const excerpt =
				"Needle at the start of a long paragraph with enough context to fill the second line of the search result.";
			const files = Array.from({ length: 14 }, (_, i) =>
				documentFor(
					folder + "/" + (i % 2 ? "Entry " : "Needle ") + i + ".md",
					excerpt + "\nSecond needle",
				),
			);
			const source = new PreviewSearchSource(files);
			try {
				await withGraph(
					async ({ host, opened }) => {
						const input = host.querySelector(".gg-search");
						const grid = host.querySelector(".gg-search-results");
						setSearchInput(input, "needle", { focus: true });
						const selected = () =>
							grid.querySelector('[aria-selected="true"]');
						await until(() =>
							grid.querySelector(".gg-search-more"),
						);
						const heights = new Set();
						for (let i = 0; i < files.length; i++) {
							pressKey(input, "ArrowDown");
							const row = selected().getBoundingClientRect();
							const bounds = grid.getBoundingClientRect();
							heights.add(row.height);
							assert(
								row.top >= bounds.top - 1 &&
									row.bottom <= bounds.bottom + 1,
								"keyboard selection left the visible results",
							);
						}
						assert(
							heights.size === 2,
							"name and excerpt rows used the same space",
						);
						await until(() =>
							selected().querySelector(".gg-search-more"),
						);
						assert(
							selected().querySelector(".gg-search-excerpt")
								.textContent === excerpt,
							"the excerpt stopped in the middle of the second line",
						);
						const checkFooter = () => {
							const box = (selector) =>
								selected()
									.querySelector(selector)
									.getBoundingClientRect();
							const snippet = box(".gg-search-snippet");
							const more = box(".gg-search-more");
							const path = box(".gg-search-path");
							assert(
								snippet.height > 25 &&
									snippet.right >= more.right - 1 &&
									more.top - snippet.bottom >= 7 &&
									more.left - path.right >= 15,
								"More crowded the excerpt or path",
							);
						};
						checkFooter();
						host.style.width = "320px";
						checkFooter();
						const before = selected().getBoundingClientRect().top;
						selected()
							.querySelector(".gg-search-more svg")
							.dispatchEvent(
								new MouseEvent("click", { bubbles: true }),
							);
						await until(() =>
							selected()?.querySelector(
								'.gg-search-more[aria-expanded="true"]',
							),
						);
						checkFooter();
						assert(
							!opened.count &&
								Math.abs(
									selected().getBoundingClientRect().top -
										before,
								) < 1,
							"expansion moved the result or opened a note",
						);
						pressKey(input, "ArrowDown");
						assert(
							selected().classList.contains("gg-search-fragment"),
							"navigation skipped the new fragment",
						);
						pressKey(input, "Escape");
						assert(
							!grid.querySelector(".gg-search-fragment") &&
								selected()?.classList.contains(
									"gg-search-result",
								),
							"collapse lost the parent result",
						);
					},
					{
						folders: [folder],
						notes: files.map((doc) => note(doc.path)),
						links: [],
					},
					{ searchSource: source },
				);
			} finally {
				source.dispose();
			}
		},
	);
	await check(
		"Full text verifies quoted phrases, groups fragments and opens the highlighted file",
		async () => {
			const source = new PreviewSearchSource(docs);
			try {
				await withGraph(
					async ({ host, opened, graph }) => {
						const field = host.querySelector(".gg-search");
						const grid = host.querySelector(".gg-search-results");
						const rows = () => [
							...grid.querySelectorAll(".gg-search-result"),
						];
						const type = (query) =>
							setSearchInput(field, query, {
								focus: true,
								bubbles: true,
							});
						type('"зеленый маяк"');
						await until(() => grid.querySelector("mark"));
						assert(
							rows().length === 1 &&
								rows()[0].dataset.path === docs[0].path,
							"phrase matched across a gap",
						);
						type("маяк");
						await until(() =>
							grid.querySelector(".gg-search-more"),
						);
						assert(
							rows().length === 3 &&
								grid.querySelectorAll("mark").length >= 1,
							"missing body hits",
						);
						const first = grid.querySelector(
							'[data-path="A/Plan.md"]',
						);
						const stage = host.querySelector(".gg-stage");
						const camera = stage.getAttribute("transform");
						const focused = () =>
							stage.querySelectorAll(".is-search-focused");
						const preview = (row) =>
							row.dispatchEvent(
								new PointerEvent("pointermove", {
									bubbles: true,
									pointerType: "mouse",
								}),
							);
						assert(
							focused().length === 0,
							"the first result was highlighted without user focus",
						);
						preview(first);
						assert(
							focused().length === 1 &&
								focused()[0].dataset.note === docs[0].path,
							"hover did not preview the matching file",
						);
						preview(
							grid.querySelector('[data-path="Archive/Plan.md"]'),
						);
						assert(
							focused().length === 1 &&
								focused()[0].dataset.note === docs[1].path &&
								camera === stage.getAttribute("transform") &&
								!opened.path,
							"hover moved the camera, opened a file or left the old preview",
						);
						grid.dispatchEvent(new PointerEvent("pointerleave"));
						assert(
							!focused().length,
							"mouse exit kept the green preview",
						);
						pressKey(field, "ArrowDown");
						assert(
							focused().length === 1 &&
								focused()[0].dataset.note ===
									rows()[0].dataset.path,
							"keyboard preview missing",
						);
						pressKey(field, "Escape");
						assert(
							!focused().length && grid.hidden,
							"closing results kept the preview",
						);
						field.click();
						await until(() =>
							grid.querySelector(".gg-search-more"),
						);
						grid.querySelector(
							'[data-path="A/Plan.md"] .gg-search-more',
						).click();
						assert(
							!opened.path && rows().length === 3,
							"expansion opened a file or duplicated a row",
						);
						grid.querySelector(
							".gg-search-fragment button",
						).dispatchEvent(
							new MouseEvent("click", {
								bubbles: true,
								ctrlKey: true,
							}),
						);
						assert(
							opened.path === docs[0].path &&
								opened.match?.text.includes("маяк") &&
								opened.newLeaf,
							"wrong fragment or modifier",
						);
						assert(
							focused().length === 0 &&
								grid.hidden &&
								host.querySelector(
									'[data-note="A/Plan.md"].is-match',
								),
							"opening a fragment kept the green preview or lost the match",
						);
						graph.setSearchOptions(true, ["Archive"]);
						type("маяк");
						await until(
							() =>
								rows().length === 2 &&
								grid.querySelector("mark"),
						);
						assert(
							rows().some(
								(row) => row.dataset.path === docs[2].path,
							) &&
								!rows().some(
									(row) => row.dataset.path === docs[1].path,
								),
							"incorrect subtree exclusion",
						);
						graph.setSearchOptions(false, ["Archive"]);
						type("Plan");
						assert(
							rows().length === 1 &&
								rows()[0].dataset.path === docs[0].path,
							"exclusion lost on disable",
						);
					},
					{
						folders: ["A", "Archive", "Archive2"],
						notes: docs.map((doc) => note(doc.path)),
						links: [],
					},
					{ searchSource: source },
				);
			} finally {
				source.dispose();
			}
		},
	);
	await check(
		"Late progress stays in the counter without shifting results or announcing quick searches",
		async () => {
			let resolve;
			const source = {
				pending: false,
				error: false,
				subscribe: () => () => {},
				search: () =>
					new Promise((done) => {
						resolve = done;
					}),
				details: async () => [],
			};
			await withGraph(
				async ({ host }) => {
					const input = host.querySelector(".gg-search");
					const grid = host.querySelector(".gg-search-results");
					const message = host.querySelector(".gg-search-message");
					const count = host.querySelector(".gg-search-count");
					const type = (value) => setSearchInput(input, value);
					type("nothing");
					assert(
						!message.textContent &&
							!count.textContent &&
							!grid.getClientRects().length,
						"flashed an empty dropdown or loading label",
					);
					await until(() => !!resolve);
					resolve([]);
					await until(
						() => grid.getAttribute("aria-busy") === "false",
					);
					assert(
						count.textContent === "0" && message.textContent,
						"missing definitive no-results state",
					);
					type("one");
					const top = grid.getBoundingClientRect().top;
					assert(
						count.textContent === "1" && !message.textContent,
						"flashed progress before delay",
					);
					await until(() => count.textContent === "1…");
					assert(
						grid.getBoundingClientRect().top === top &&
							!message.textContent,
						"progress moved a row",
					);
					type("two");
					assert(
						count.textContent === "1…",
						"indicator flickered on continuing input",
					);
					type("");
					resolve([]);
					await new Promise((done) => setTimeout(done, 280));
					assert(
						!count.textContent && grid.hidden,
						"late indicator survived a cleared query",
					);
				},
				undefined,
				{ searchSource: source },
			);
		},
	);
	await check(
		"A late provider preserves selection, merges reasons and ignores superseded queries",
		async () => {
			let stale;
			const hit = (path) => ({
				kind: "file",
				path,
				score: 1,
				partial: false,
			});
			const one = hit("A/one.md");
			const two = hit("A/B/two.md");
			const source = {
				pending: false,
				error: false,
				subscribe: () => () => {},
				search(query) {
					if (query === "old") {
						return new Promise((done) => {
							stale = done;
						});
					}
					return Promise.resolve([two, one, one]);
				},
				details: async (query, item) => [
					...(item.path === one.path
						? [{ kind: "name", text: "one", ranges: [[0, 3]] }]
						: []),
					{
						kind: "text",
						text: "The first chapter",
						reason: "Related passage",
						ranges: [],
					},
				],
			};
			await withGraph(
				async ({ host, opened }) => {
					const input = host.querySelector(".gg-search");
					const grid = host.querySelector(".gg-search-results");
					const type = (value) => setSearchInput(input, value);
					type("old");
					await until(() => !!stale);
					type("one");
					pressKey(input, "ArrowDown");
					stale([two]);
					await until(() => grid.querySelector(".gg-search-more"));
					assert(
						grid.getAttribute("aria-rowcount") === "2" &&
							grid.textContent.includes("Related passage") &&
							grid.querySelector("mark")?.textContent === "one",
						"duplicate result or lost reasons",
					);
					pressKey(input, "Enter");
					assert(
						opened.path === one.path,
						"late results replaced the active item",
					);
				},
				undefined,
				{ searchSource: source },
			);
		},
	);

	await check(
		"A temporary name-only snapshot preserves the picked file without auto-opening it",
		() =>
			withRepublishedResults(
				async ({
					graph,
					snapshot,
					press,
					paths,
					grid,
					select,
					opened,
				}) => {
					press("ArrowDown");
					press("ArrowDown");
					const updated = graph.setData({
						...snapshot,
						notes: [...snapshot.notes, note("Extra.md")],
					});
					assert(
						grid.getAttribute("aria-busy") === "true" && !select(),
						"expected an empty interim result",
					);
					press("Enter");
					await updated;
					await until(() => select()?.dataset.path === paths[1]);
					assert(
						!opened.count,
						"Enter was queued across an absent result",
					);
					press("Enter");
					assert(
						opened.count === 1 && opened.path === paths[1],
						"the first file replaced the selected file",
					);
				},
			),
	);
	await check(
		"A missing selection never defaults to a different file, including after Escape",
		() =>
			withRepublishedResults(
				async ({
					host,
					press,
					update,
					paths,
					input,
					select,
					opened,
				}) => {
					press("ArrowUp");
					await update([paths[0]], undefined, true);
					press("Enter");
					assert(
						!select() &&
							!opened.count &&
							!input.hasAttribute("aria-activedescendant"),
						"pending opened another result",
					);
					await update([paths[0]]);
					press("Enter");
					press("Escape");
					press("Enter", { ctrlKey: true });
					assert(
						!opened.count &&
							!host.querySelector(".is-search-focused") &&
							document.activeElement === input,
						"lost result silently selected the first file",
					);
					press("ArrowDown");
					press("Enter");
					assert(
						opened.path === paths[0] && opened.count === 1,
						"could not choose the remaining result",
					);
				},
			),
	);
	await check(
		"a failed index query preserves a missing result until a new explicit choice",
		() =>
			withRepublishedResults(
				async ({ press, paths, opened, update, select }) => {
					press("ArrowUp");
					await update([paths[0]], undefined, false, true);
					press("Enter");
					assert(
						!opened.count && !select(),
						"the error silently switched to the first file",
					);
					press("ArrowDown");
					await update([paths[1], paths[0]]);
					press("Enter");
					assert(
						opened.path === paths[0] && opened.count === 1,
						"late recovery replaced the new choice",
					);
				},
			),
	);
	await check(
		"Escape keeps the selected path for a modified Enter on a closed list",
		() =>
			withRepublishedResults(async ({ press, paths, opened }) => {
				press("ArrowUp");
				press("Escape");
				press("Enter", { ctrlKey: true });
				assert(
					opened.count === 1 &&
						opened.newLeaf &&
						opened.path === paths[1],
					"Escape replaced the selected file with the first file",
				);
			}),
	);
	await check(
		"only an explicit Enter changes the open file during three-result traversal",
		() =>
			withRepublishedResults(async ({ press, paths, opened }) => {
				press("Enter");
				const initial = opened.search;
				for (const path of paths.slice(1)) {
					pressKey(document.activeElement, "ArrowDown");
					assert(
						document.activeElement.closest("[data-note]")?.dataset
							.note === path &&
							opened.count === 1 &&
							opened.path === paths[0] &&
							!initial.isCurrent(),
						"an arrow changed the open file or retained a stale request",
					);
				}
				pressKey(document.activeElement, "Enter");
				pressKey(document.activeElement, "Enter", { repeat: true });
				assert(
					opened.count === 2 &&
						opened.path === paths[2] &&
						opened.search.isCurrent(),
					"the final card did not open exactly once",
				);
			}, 3),
	);
	await check(
		"An interim empty index preserves graph traversal until the final matches arrive",
		() =>
			withRepublishedResults(
				async ({
					press,
					graph,
					snapshot,
					grid,
					input,
					paths,
					opened,
				}) => {
					press("Enter");
					const focused = () =>
						document.activeElement.closest("[data-note]")?.dataset
							.note;
					assert(
						focused() === paths[0],
						"the first file did not receive focus",
					);
					const updated = graph.setData({
						...snapshot,
						notes: [...snapshot.notes, note("Z.md")],
					});
					assert(
						grid.getAttribute("aria-busy") === "true",
						"expected an interim response",
					);
					pressKey(document.activeElement, "End");
					assert(
						focused() === paths[0],
						"interim results sent focus to a non-match",
					);
					await updated;
					await until(
						() => grid.getAttribute("aria-busy") === "false",
					);
					pressKey(document.activeElement, "End");
					assert(
						focused() === paths[1] && opened.count === 1,
						"the final list did not restore traversal or opened a file",
					);
					pressKey(document.activeElement, "Escape");
					assert(
						document.activeElement === input &&
							input.value === "needle",
						"lost the search session",
					);
				},
			),
	);
	await check(
		"A closed list passes the new tab modifier for a fresh query",
		() =>
			withRepublishedResults(async ({ press, paths, opened }) => {
				press("Escape");
				press("Enter", { metaKey: true });
				assert(
					opened.newLeaf && opened.path === paths[0],
					"closed search lost the new tab modifier",
				);
			}),
	);
	await check(
		"Reordered fragments follow the same text and offset without reading a hit twice",
		() =>
			withRepublishedResults(
				async ({
					grid,
					press,
					update,
					first,
					second,
					paths,
					reads,
					opened,
				}) => {
					grid.querySelector(".gg-search-more").click();
					press("ArrowDown");
					const before = reads.get(paths[0]);
					await update([...paths].reverse(), [
						first,
						{ ...second, offset: 125 },
					]);
					await until(() =>
						grid.querySelector(
							'.gg-search-fragment[aria-selected="true"]',
						),
					);
					assert(
						reads.get(paths[0]) === before + 1,
						"expanded file was read more than once",
					);
					await update(paths, [{ ...second, offset: 140 }, first]);
					await until(() =>
						grid.querySelector(
							'.gg-search-result[aria-selected="true"]',
						),
					);
					press("Enter");
					assert(
						opened.path === paths[0] &&
							opened.match?.offset === 140,
						"moved fragment lost its identity",
					);
				},
			),
	);
	await check(
		"Losing only the picked excerpt keeps its file without selecting another passage",
		() =>
			withRepublishedResults(
				async ({
					grid,
					press,
					update,
					first,
					paths,
					select,
					opened,
				}) => {
					grid.querySelector(".gg-search-more").click();
					press("ArrowDown");
					await update(paths, [first]);
					await until(() => select()?.dataset.path === paths[0]);
					press("Enter");
					assert(
						opened.path === paths[0] && !opened.match,
						"a missing excerpt opened the first passage",
					);
				},
			),
	);
	await check("Ambiguous moved excerpts preserve only the note", () =>
		withRepublishedResults(
			async ({ grid, press, update, second, paths, select, opened }) => {
				grid.querySelector(".gg-search-more").click();
				press("ArrowDown");
				await update(paths, [
					{ ...second, offset: 115 },
					{ ...second, offset: 125 },
				]);
				await until(() => select()?.dataset.path === paths[0]);
				press("Enter");
				assert(
					opened.path === paths[0] && !opened.match,
					"an ambiguous excerpt opened another passage",
				);
			},
		),
	);
	await check(
		"More retains keyboard focus on refresh and returns it to search on virtual removal",
		() =>
			withRepublishedResults(
				async ({ grid, input, paths, update, opened }) => {
					grid.querySelector(".gg-search-more").focus();
					await update(paths);
					await until(() =>
						document.activeElement?.matches(".gg-search-more"),
					);
					document.activeElement.click();
					assert(
						!opened.count &&
							grid.querySelector(".gg-search-fragment"),
						"More opened a file instead of expanding",
					);
					await until(() => grid.querySelector(".gg-search-more"));
					grid.querySelector(".gg-search-more").focus();
					grid.scrollTop = grid.scrollHeight;
					await until(() => !grid.querySelector('[data-index="0"]'));
					assert(
						document.activeElement === input && !grid.hidden,
						"virtual removal dropped focus outside search",
					);
				},
				32,
			),
	);
	await check(
		"A late ranking keeps the keyboard preview visible and announced",
		() =>
			withRepublishedResults(
				async ({
					grid,
					host,
					input,
					press,
					select,
					paths,
					update,
					opened,
				}) => {
					press("ArrowDown");
					await update([...paths].reverse());
					const row = select();
					const bounds = grid.getBoundingClientRect();
					assert(
						row?.dataset.path === paths[0] &&
							input.getAttribute("aria-activedescendant") ===
								row.id &&
							row.getBoundingClientRect().top >= bounds.top &&
							row.getBoundingClientRect().bottom <=
								bounds.bottom + 1 &&
							host.querySelector(".is-search-focused")?.dataset
								.note === paths[0],
						"the chosen file moved out of the visible window",
					);
					press("Enter");
					assert(
						opened.path === paths[0],
						"Enter disagreed with the active row",
					);
				},
				32,
			),
	);
}
