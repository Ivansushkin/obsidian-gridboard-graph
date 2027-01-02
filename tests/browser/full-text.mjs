import { parseQuery, requiredNumbers } from "../../src/search/engine-query.ts";
import { mergeHits } from "../../src/search/hybrid.ts";
import { defaultAiSearch } from "../../src/settings/ai-search.ts";
import { SearchCache } from "../../src/search/cache.ts";
import { SearchClient } from "../../src/search/client.ts";
import { extractFields } from "../../src/search/extract.ts";
import { PreviewSearchSource } from "../../src/search/preview-source.ts";
import {
	assert,
	note,
	pressKey,
	readyModels,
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
				const previous = grid.querySelector(".gg-search-open");
				order = hits;
				details = matches;
				source.pending = pending;
				source.error = error;
				notify();
				await until(
					() =>
						!previous?.isConnected &&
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
	await check(
		"Pending input locks old rows and rejects the first reply after A to B to A",
		async () => {
			const path = "Answer.md";
			const replies = [];
			const calls = [];
			const source = {
				pending: false,
				error: false,
				subscribe: () => () => {},
				search: async (query) => {
					calls.push(query);
					if (query === "answer one") {
						await new Promise((resolve) => {
							replies.push(resolve);
						});
					}
					return query === "real zero"
						? []
						: [{ kind: "file", path, score: 1, partial: false }];
				},
				details: async (query) =>
					[query, "extra"].map((text) => ({
						kind: "text",
						text,
						offset: 12,
						ranges: [],
					})),
				modelState: readyModels("blink"),
				semantic: async () => [],
			};
			await withGraph(
				async ({ host, opened }) => {
					const input = host.querySelector(".gg-search");
					const grid = host.querySelector(".gg-search-results");
					const count = host.querySelector(".gg-search-count");
					const type = (q) =>
						setSearchInput(input, q, { focus: true });
					type("warm start");
					await until(() => grid.querySelector(".gg-search-more"));
					const row = grid.querySelector(".gg-search-result");
					input.dispatchEvent(
						new CompositionEvent("compositionstart"),
					);
					input.value = "draft";
					input.dispatchEvent(
						new InputEvent("input", { isComposing: true }),
					);
					pressKey(input, "Enter", { isComposing: true });
					await new Promise((resolve) => setTimeout(resolve, 80));
					assert(
						calls.length === 1 && !opened.count,
						"queried or opened during composition",
					);
					input.value = "answer one";
					input.dispatchEvent(new CompositionEvent("compositionend"));
					await until(() => replies.length === 1);
					assert(
						row.isConnected &&
							count.textContent === "1" &&
							grid.getAttribute("aria-busy") === "true",
						"discarded the visible previous result",
					);
					row.querySelector(".gg-search-more").click();
					pressKey(input, "Enter");
					row.querySelector(".gg-search-open").click();
					assert(
						!opened.count &&
							!grid.querySelector(".gg-search-fragment"),
						"accepted a previous click or keyboard action",
					);
					type("answer two");
					type("answer one");
					await until(() => replies.length === 2);
					replies[0]();
					await until(() => count.textContent === "1…");
					assert(
						grid.textContent.includes("warm start"),
						"stale answer replaced the list",
					);
					pressKey(input, "Escape");
					replies[1]();
					await until(
						() => grid.getAttribute("aria-busy") === "false",
					);
					assert(
						grid.hidden && !opened.count,
						"reply reopened a dismissed list",
					);
					type("real zero");
					await until(() =>
						host
							.querySelector(".gg-search-message")
							.textContent.includes("Совпадений нет"),
					);
					type("");
					assert(
						!count.textContent &&
							!host.querySelector(".is-match,.is-dim"),
						"clear left a highlight or count",
					);
				},
				{ folders: [], notes: [note(path)], links: [] },
				{ searchSource: source },
			);
		},
	);

	for (const first of ["graph", "index"]) {
		await check(
			"Search follows creation, rename and removal with " +
				first +
				" first",
			async () => {
				for (const semantic of [false, true]) {
					let notify,
						reads = 0;
					let files = [];
					const source = {
						pending: false,
						error: false,
						subscribe(fn) {
							notify = fn;
							return () => {};
						},
						search: async () => {
							reads++;
							return files.map((path) => ({
								kind: "file",
								path,
								score: 1,
								partial: false,
							}));
						},
						isCurrent: ({ path }) => files.includes(path),
						details: async () => [],
						modelState: semantic
							? readyModels("blink")
							: readyModels(),
						semantic: async () =>
							files.map((path) => ({
								path,
								stamp: "1",
								similarity: 0.6,
							})),
						deep: async () => [],
					};
					const data = (paths) => ({
						folders: ["A"],
						notes: paths.map(note),
						links: [],
					});
					await withGraph(
						async ({ host, graph, opened }) => {
							const input = host.querySelector(".gg-search");
							const grid =
								host.querySelector(".gg-search-results");
							const count =
								host.querySelector(".gg-search-count");
							const options = {
								...defaultAiSearch,
								aiSearchMode: semantic ? "semantic" : "hybrid",
							};
							graph.setSearchOptions(true, [], options);
							setSearchInput(input, "lighthouse", {
								focus: true,
							});
							await until(
								() =>
									reads &&
									grid.getAttribute("aria-busy") === "false",
							);
							const change = async (paths) => {
								const index = async () => {
									const old = reads;
									files = paths;
									notify();
									await until(() => reads > old);
								};
								if (first === "index") {
									await index();
								}
								await graph.setData(data(paths));
								if (first === "graph") {
									await index();
								}
								await until(
									() =>
										count.textContent ===
											String(paths.length) &&
										grid.getAttribute("aria-busy") ===
											"false",
								);
								const actual = [
									...grid.querySelectorAll(
										".gg-search-result",
									),
								].map((el) => el.dataset.path);
								assert(
									actual.join() === paths.join(),
									"wrong paths " + actual,
								);
							};
							await change(["A/one.md"]);
							await change(["A/one.md", "A/two.md"]);
							pressKey(input, "ArrowUp");
							const previous = grid.querySelector(
								'[aria-selected="true"]',
							);
							const scroll = grid.scrollTop;
							const before = reads;
							await graph.setData({
								...data(files),
								links: [{ source: files[0], target: files[1] }],
							});
							assert(
								reads === before &&
									previous?.isConnected &&
									grid.scrollTop === scroll,
								"link-only snapshot reset selection",
							);
							await change(["A/one.md", "A/renamed.md"]);
							pressKey(input, "Enter");
							assert(
								!opened.count,
								"rename redirected selection",
							);
							await change(["A/one.md"]);
							graph.setSearchOptions(true, ["A"], options);
							await until(() => count.textContent === "0");
							graph.setSearchOptions(true, [], options);
							await until(() => count.textContent === "1");
							await change([]);
							pressKey(input, "Enter");
							assert(!opened.count, "opened a deleted result");
						},
						data([]),
						{ searchSource: source },
					);
				}
			},
		);
	}
	await check(
		"Exact metadata survives indexing and pins a single hybrid result",
		async () => {
			const client = new SearchClient();
			try {
				const alias = "Запасной, вход";
				const decomposed = "е\u0308лка";
				const owner = documentFor("A.md", "", {
					aliases: [alias, alias, "Где вход?", "TODO", "AB-012"],
					tags: decomposed,
				});
				const other = documentFor("B.md", "См. #ёлка");
				const link = documentFor("C.md", "Пример `#ёлка`", {
					aliases: ["Запасной", "вход"],
				});
				const fence = documentFor("D.md", "~~~\n#ёлка\n~~~");
				await client.upsert([owner, other, link, fence]);
				await client.load(await client.save());
				const paths = async (q) =>
					(await client.search(q))
						.filter((h) => h.exactField)
						.map((h) => h.path);
				const q = "#Ёлка";
				const text = await client.search(q);
				const items = [fence, link, owner, other].map(({ path }) => ({
					path,
					stamp: "1",
					similarity: 0.9,
				}));
				const merge = (overrides) =>
					mergeHits(q, text, items, {
						...defaultAiSearch,
						...overrides,
					});
				const { hits, reasons } = merge();
				assert(
					hits.map((h) => h.path).join() === "B.md,D.md,A.md,C.md" &&
						hits.every(
							(h) =>
								text.includes(h) &&
								reasons.get(h)?.path === h.path,
						) &&
						hits.filter((h) => h.exactField === "tag").length === 2,
					"move only the first real tag, retaining its original hit and explanation",
				);
				assert(
					merge({ aiSearchPreferExact: false }).hits[0].path ===
						fence.path &&
						merge({ aiSearchMode: "semantic" }).hits[0].path ===
							fence.path &&
						merge({ aiSearchMode: "textOnly" }).hits === text,
					"exact metadata only changes the enabled hybrid order",
				);
				const [match] = await client.details(q, owner);
				assert(
					match.text.slice(...match.ranges[0]) === decomposed,
					"the highlighted range must cover the original combining mark",
				);
				for (const plain of [
					"ёлка",
					"#елка",
					"#ёл",
					"#ёлка #сад",
					"Где вход?",
					"TODO",
					"AB-012",
					'"Запасной, вход"',
				]) {
					assert(
						!(await paths(plain)).length,
						"unexpected pin for " + plain,
					);
				}
				assert(
					(await paths("ЗАПАСНОЙ,   ВХОД")).join() === owner.path,
					"one alias containing a comma",
				);
				const duplicate = documentFor("Z.md", "", { alias });
				await client.upsert([
					...Array.from({ length: 22 }, (_, i) =>
						documentFor("Запасной вход " + i + ".md", ""),
					),
					duplicate,
				]);
				const all = await client.search(alias);
				assert(
					all.findIndex((h) => h.path === duplicate.path) >= 20 &&
						!all.some((h) => h.exactField),
					"alias uniqueness includes owners outside the scoring window",
				);
				await client.remove([duplicate.path]);
				assert(
					(await paths(alias)).join() === owner.path,
					"deleting a duplicate restores uniqueness",
				);
				const title = documentFor(alias + ".md", "");
				await client.upsert([title]);
				const pinned = mergeHits(
					alias,
					await client.search(alias),
					items,
					defaultAiSearch,
				);
				assert(
					pinned.hits[0].path === title.path,
					"a matching title precedes an alias",
				);
				await client.upsert([documentFor(owner.path, "plain")]);
				assert(
					!(await paths(alias)).length &&
						(await paths(q)).join() === other.path,
					"replacement drops obsolete metadata",
				);
			} finally {
				client.dispose();
			}
		},
	);
	await check("Blink question weights follow the semantic margin", () => {
		const text = [{ kind: "file", path: "A.md", score: 1, partial: false }];
		const leader = (
			query,
			second,
			order = "CBA",
			aiSearchPreferExact = true,
		) => {
			const semantic = [...order].map((name, i) => ({
				path: name + ".md",
				stamp: "1",
				similarity: [0.5, second, 0.4][i],
			}));
			return mergeHits(query, text, semantic, {
				...defaultAiSearch,
				aiSearchPreferExact,
			}).hits[0].path;
		};
		assert(
			leader("Как вернуть билет", 0.42) === "C.md",
			"question with a clear semantic winner",
		);
		assert(
			leader("ticket refund?", 0.421) === "A.md",
			"small semantic margin",
		);
		assert(
			leader("ticket refund?", 0.42, "CAB") === "A.md",
			"shared leader protection",
		);
		assert(leader("ticket refund", 0.42) === "A.md", "plain query");
		assert(
			leader("where are tickets", 0.42, "ACB") === "A.md",
			"same leader",
		);
		assert(
			leader("ticket refund?", 0.42, "CBA", false) === "C.md",
			"exact title preference must not disable question weighting",
		);
	});
	await check(
		"Text-only candidates in hybrid results keep literal highlighting and the visible opening range",
		async () => {
			const path = "File.md";
			const prefix =
				"The volunteers carried two little sacks of sand across the entire courtyard. ";
			const focus = "Screen stopped moving.";
			let calls = 0;
			const source = {
				pending: false,
				error: false,
				subscribe: () => () => {},
				search: async () => [
					{ kind: "file", path, score: 1, partial: false },
				],
				details: async () => [],
				modelState: readyModels("blink"),
				semantic: async () => [],
				hybridDetails: async (_query, hit, item, hasText) => {
					assert(
						hit.path === path && !item && hasText,
						"unexpected semantic attribution",
					);
					calls++;
					return [
						{
							kind: "text",
							text: prefix + focus,
							offset: 8,
							focusOffset: 8 + prefix.length,
							ranges: [[prefix.length, prefix.length + 6]],
						},
					];
				},
			};
			await withGraph(
				async ({ host, graph, opened }) => {
					graph.setSearchOptions(true, [], defaultAiSearch);
					const grid = host.querySelector(".gg-search-results");
					grid.style.width = "175px";
					setSearchInput(
						host.querySelector(".gg-search"),
						"screen moved",
						{ focus: true },
					);
					const excerpt = () =>
						grid.querySelector(".gg-search-excerpt");
					await until(() => excerpt()?.textContent === focus);
					assert(
						grid.querySelector("mark")?.textContent === "Screen",
						"lost highlight",
					);
					const initial = calls;
					grid.style.width = "850px";
					await until(
						() => excerpt()?.textContent === prefix + focus,
					);
					grid.style.width = "175px";
					await until(() => excerpt()?.textContent === focus);
					assert(calls === initial, "resize reran the model");
					grid.querySelector(".gg-search-open").click();
					await until(() => opened.count > 0);
					assert(
						opened.match.offset === 8 + prefix.length &&
							opened.match.ranges[0][0] === 0 &&
							!opened.match.semantic,
						"opened a different excerpt",
					);
				},
				{ folders: [], notes: [note(path)], links: [] },
				{ searchSource: source },
			);
		},
	);
	await check(
		"A semantic pair includes the caption when measuring two lines and reopens at the visible sentence",
		async () => {
			const path = "Чтения.md";
			const prefix = "Ведущий поднимает ладонь за минуту до конца. ";
			const focus =
				"После последнего утреннего чтения слушателей зовут на чай на веранду.";
			const source = {
				pending: false,
				error: false,
				subscribe: () => () => {},
				search: async () => [],
				details: async () => [],
				modelState: readyModels("blink"),
				semantic: async () => [{ path, stamp: "1", similarity: 0.6 }],
				hybridDetails: async () => [
					{
						kind: "text",
						semantic: true,
						text: prefix + focus,
						offset: 71,
						focusOffset: 116,
						ranges: [],
					},
				],
			};
			await withGraph(
				async ({ host, graph, opened }) => {
					graph.setSearchOptions(true, [], defaultAiSearch);
					const input = host.querySelector(".gg-search");
					const grid = host.querySelector(".gg-search-results");
					const button = () => grid.querySelector(".gg-search-open");
					const text = () =>
						button()?.querySelector(".gg-search-excerpt")
							?.textContent;
					grid.style.width = "350px";
					setSearchInput(
						input,
						"Where is tea served after the morning readings?",
						{ focus: true },
					);
					await until(() => text() === focus);
					const snippet =
						button().querySelector(".gg-search-snippet");
					assert(
						snippet.scrollHeight <= snippet.clientHeight &&
							!button().querySelector("mark") &&
							button().title.includes(focus) &&
							!button().title.includes(prefix),
						"hidden answer, incorrect highlight or stale tooltip",
					);
					grid.style.width = "850px";
					await until(() => text() === prefix + focus);
					grid.style.width = "350px";
					await until(() => text() === focus);
					pressKey(input, "ArrowDown");
					pressKey(input, "Enter");
					await until(() => opened.count > 0);
					assert(
						opened.match?.offset === 116 &&
							opened.match.semantic &&
							!opened.match.ranges.length,
						"semantic selection moved",
					);
				},
				{ folders: [], notes: [note(path)], links: [] },
				{ searchSource: source },
			);
		},
	);
	await check(
		"A shared quote uses the unshortened match and follows additional fragments when expanded",
		async () => {
			const path = "Расписание.md";
			const prefix = "Ведущий поднимает ладонь за минуту до конца. ";
			const text =
				"После последнего утреннего чтения слушателей зовут на чай на веранду.";
			const answer = {
				kind: "text",
				text,
				offset: 12 + prefix.length,
				semantic: true,
				ranges: [[0, text.length]],
			};
			const source = {
				pending: false,
				error: false,
				subscribe: () => () => {},
				search: async () => [],
				details: async () => [],
				modelState: readyModels("blink", "bge"),
				semantic: async () => [{ path, stamp: "1", similarity: 0.7 }],
				hybridDetails: async () => [
					{
						...answer,
						offset: 12,
						text: prefix + text,
						focusOffset: answer.offset,
						ranges: [],
					},
					{ ...answer, offset: 234, ranges: [] },
				],
				deep: async () => [{ path, stamp: "1", similarity: 0.7 }],
			};
			for (const expanded of [false, true]) {
				source.deepDetails = async () => [
					expanded
						? { ...answer, offset: 234 }
						: {
								...answer,
								focusOffset: answer.offset + 6,
								text: text + " Все собираются там же.",
							},
				];
				await withGraph(
					async ({ host, opened }) => {
						const input = host.querySelector(".gg-search");
						const grid = host.querySelector(".gg-search-results");
						grid.style.width = "350px";
						const row = () =>
							grid.querySelector(".gg-search-result");
						setSearchInput(
							input,
							"Where is tea served after the morning readings?",
							{ focus: true },
						);
						await until(
							() =>
								row()?.querySelector(".gg-search-excerpt")
									?.textContent === text,
						);
						if (expanded) {
							row().querySelector(".gg-search-more").click();
						}
						pressKey(input, "ArrowDown");
						const chosen = () =>
							grid.querySelector('[aria-selected="true"]');
						await until(() =>
							chosen()?.querySelector(".gg-search-quote-link"),
						);
						assert(
							!chosen().textContent.includes(text) &&
								row().querySelector(".gg-search-more") &&
								(!expanded || row().textContent.includes(text)),
							"lost unshared text or the More action",
						);
						pressKey(input, "Enter");
						await until(() => opened.count);
						assert(
							opened.path === path &&
								opened.match?.offset ===
									(expanded ? 234 : answer.offset) &&
								opened.match?.ranges.length,
							"failed to reveal the precise shared occurrence",
						);
					},
					{ folders: [], notes: [note(path)], links: [] },
					{ searchSource: source },
				);
			}
		},
	);
	await check(
		"Hybrid details follow the final numbered list and discard late excerpts",
		async () => {
			const paths = ["Both.md", "Semantic.md", "Wrong.md"];
			let release, allowNumbers, notify;
			const calls = [];
			const source = {
				pending: false,
				error: false,
				subscribe(listener) {
					notify = listener;
					return () => {};
				},
				search: async () => [
					{ kind: "file", path: paths[0], score: 1, partial: false },
				],
				details: async () => [],
				numberedPaths: async (tokens) => {
					if (tokens[0] !== "af-217") {
						throw new Error("stale index");
					}
					await new Promise((resolve) => {
						allowNumbers = resolve;
					});
					return paths.slice(0, 2);
				},
				modelState: readyModels("blink"),
				semantic: async () =>
					paths
						.map((path, i) => ({
							path,
							stamp: "1",
							similarity: 0.6 + i / 10,
						}))
						.reverse(),
				async hybridDetails(query, hit, item, hasText, signal) {
					calls.push([hit.path, item?.path, hasText]);
					if (!hasText) {
						await new Promise((resolve) => {
							release = () => {
								resolve();
								return signal.aborted;
							};
						});
					}
					return [
						{
							kind: "text",
							text: hasText ? "Combined" : "Obsolete",
							semantic: true,
							ranges: [],
						},
					];
				},
			};
			await withGraph(
				async ({ host, graph }) => {
					graph.setSearchOptions(true, [], defaultAiSearch);
					const input = host.querySelector(".gg-search");
					const grid = host.querySelector(".gg-search-results");
					setSearchInput(input, "Where AF-217?", { focus: true });
					await until(() => !!allowNumbers);
					notify({ kind: "semantic" });
					await new Promise(requestAnimationFrame);
					assert(
						!grid.querySelector('[data-path="Wrong.md"]'),
						"unverified code appeared while the text worker was busy",
					);
					allowNumbers();
					await until(
						() => release && grid.textContent.includes("Combined"),
					);
					assert(
						grid.getAttribute("aria-rowcount") === "2" &&
							!grid.querySelector('[data-path="Wrong.md"]'),
						"numeric mismatch",
					);
					assert(
						calls.length === 2 &&
							paths
								.slice(0, 2)
								.every((p, i) =>
									calls.some(
										([path, item, hasText]) =>
											p === path &&
											p === item &&
											hasText === (i === 0),
									),
								),
						"source attribution",
					);
					setSearchInput(input, "Where ZX-421?", { focus: true });
					assert(release(), "old request still active");
					await until(
						() =>
							grid.getAttribute("aria-rowcount") === "1" &&
							grid.getAttribute("aria-busy") === "false",
					);
					assert(
						!grid.textContent.includes("Obsolete") &&
							grid.querySelector('[data-path="Both.md"]'),
						"stale details or unverified neighbors",
					);
				},
				{ folders: [], notes: paths.map(note), links: [] },
				{ searchSource: source },
			);
		},
	);
	await check(
		"Clear search resets the list, count and focus in one click",
		() =>
			withGraph(({ host, opened }) => {
				const input = host.querySelector(".gg-search");
				const clear = host.querySelector(".gg-search-clear");
				const count = host.querySelector(".gg-search-count");
				const visible = () => clear.getClientRects().length > 0;
				assert(
					clear && !visible(),
					"missing clear button or visible for empty search",
				);
				setSearchInput(input, "one", { focus: true });
				pressKey(input, "ArrowDown");
				const field = input.getBoundingClientRect();
				const button = clear.getBoundingClientRect();
				assert(
					visible() &&
						button.right <= field.right &&
						count.getBoundingClientRect().right <= button.left,
					"clear action overlaps the count or escapes the input",
				);
				clear.focus();
				clear.click();
				assert(
					!input.value &&
						!visible() &&
						!count.textContent &&
						input.getAttribute("aria-expanded") === "false" &&
						!input.hasAttribute("aria-activedescendant") &&
						document.activeElement === input &&
						!opened.count,
					"clearing search left an active result or lost input focus",
				);
				setSearchInput(input, "   ");
				assert(visible(), "spaces cannot be cleared");
				setSearchInput(input, "");
				assert(
					!visible(),
					"clear button remained after deleting the last character",
				);
			}),
	);

	await check(
		"a final reply dropping the focused result requires a new selection",
		() =>
			withRepublishedResults(
				async ({ input, opened, paths, press, update }) => {
					press("Enter");
					const link = document.activeElement;
					assert(
						link.closest("[data-note]")?.dataset.note === paths[0],
						"missing focus",
					);
					await update([paths[1]], undefined, true);
					assert(
						document.activeElement === link,
						"interim response moved focus",
					);
					await update([paths[1]]);
					assert(
						document.activeElement === input,
						"lost result kept focus",
					);
					press("Enter");
					assert(
						opened.count === 1,
						"the removed choice defaulted to another file",
					);
					press("ArrowDown");
					press("Enter");
					assert(
						opened.path === paths[1] && opened.count === 2,
						"explicit choice did not open",
					);
				},
			),
	);

	await check(
		"a search error preserves traversal and a later reply respects editor focus",
		() =>
			withRepublishedResults(
				async ({ host, paths, press, update, opened }) => {
					press("Enter");
					const link = document.activeElement;
					await update([paths[1]], undefined, true);
					await update([paths[1]], undefined, false, true);
					assert(
						document.activeElement === link &&
							link.matches(".gg-note-link"),
						"an error stole focus",
					);
					const editor = host.appendChild(
						document.createElement("textarea"),
					);
					editor.focus();
					await update(paths, undefined, true);
					await update([paths[1]]);
					assert(
						document.activeElement === editor && opened.count === 1,
						"a late reply reclaimed editor focus",
					);
				},
			),
	);
	await check(
		"Index updates retain healthy results and discard only superseded revisions before merging",
		async () => {
			let notify, release;
			let reads = 0;
			let revision = 1;
			const path = "A/B/two.md";
			const source = {
				pending: true,
				error: false,
				subscribe(listener) {
					notify = listener;
					return () => {};
				},
				search: async () => [
					{
						kind: "file",
						path: "A/one.md",
						score: 1,
						partial: false,
					},
				],
				isCurrent: (item) =>
					item.path !== path || item.stamp === revision,
				details: async () => [],
				modelState: readyModels("blink"),
				semantic: async (_query, signal) => {
					const item = { path, stamp: revision, similarity: 0.6 };
					reads++;
					if (reads === 2) {
						await new Promise((resolve) => {
							release = () => {
								assert(
									!signal.aborted,
									"an index update aborted the active query",
								);
								resolve();
							};
						});
					}
					return [item];
				},
			};
			await withGraph(
				async ({ host, opened }) => {
					const input = host.querySelector(".gg-search");
					const grid = host.querySelector(".gg-search-results");
					const count = () => grid.getAttribute("aria-rowcount");
					setSearchInput(input, "needle", { focus: true });
					await until(() => count() === "2");
					pressKey(input, "ArrowUp");
					notify();
					await until(() => !!release);
					revision++;
					notify({ kind: "invalidate", removed: new Set() });
					pressKey(input, "Enter");
					assert(
						count() === "1" &&
							!opened.count &&
							grid.getAttribute("aria-busy") === "true" &&
							grid.querySelector('[data-path="A/one.md"]'),
						"dirty selection opened its neighbor or hid a valid match",
					);
					release();
					await new Promise(requestAnimationFrame);
					assert(
						count() === "1",
						"delayed reply restored an edited match",
					);
					source.pending = false;
					notify();
					await until(
						() =>
							count() === "2" &&
							grid.getAttribute("aria-busy") === "false",
					);
					pressKey(input, "Enter");
					assert(
						opened.path === path && opened.count === 1,
						"the fresh revision did not regain the original selection",
					);
				},
				undefined,
				{ searchSource: source },
			);
		},
	);
	await check(
		"Hybrid search respects the Blink cutoff, text-only mode, quotes and stale replies",
		async () => {
			let stale;
			let calls = 0;
			const source = {
				pending: false,
				error: false,
				subscribe: () => () => {},
				search: async (q) => {
					const one = {
						kind: "file",
						path: "A/one.md",
						score: 1,
						partial: false,
					};
					if (q === "one") {
						return [
							one,
							{ ...one, path: "A/B/two.md", score: 0.5 },
						];
					}
					return q === "word" ? [one] : [];
				},
				details: async () => [],
				modelState: readyModels("blink"),
				semantic: async (q) => {
					calls++;
					if (q === "old") {
						return new Promise((done) => {
							stale = done;
						});
					}
					return [
						{ path: "A/B/two.md", stamp: "1", similarity: 0.25 },
						{ path: "A/one.md", stamp: "1", similarity: 0.21 },
					];
				},
				semanticDetails: async () => ({
					kind: "text",
					text: "A remote village",
					ranges: [],
					reason: "By meaning",
				}),
			};
			await withGraph(
				async ({ host, graph }) => {
					const input = host.querySelector(".gg-search");
					const grid = host.querySelector(".gg-search-results");
					const type = (q) => setSearchInput(input, q);
					const prefs = defaultAiSearch;
					graph.setSearchOptions(true, [], prefs);
					type("old");
					await until(() => !!stale);
					type("village");
					await until(() => grid.textContent.includes("By meaning"));
					stale([]);
					await new Promise(requestAnimationFrame);
					assert(
						grid.getAttribute("aria-rowcount") === "2" &&
							grid.querySelector(".gg-search-result").dataset
								.path === "A/B/two.md" &&
							calls === 2,
						"strong and weak matches must arrive together, strongest first",
					);
					type('"village"');
					await until(
						() => grid.getAttribute("aria-busy") === "false",
					);
					assert(
						!grid.textContent.includes("By meaning") && calls === 2,
						"literal bypass",
					);
					graph.setSearchOptions(true, [], {
						...prefs,
						aiSearchMode: "textOnly",
					});
					type("word");
					await until(
						() => grid.getAttribute("aria-busy") === "false",
					);
					assert(
						calls === 2 &&
							grid.getAttribute("aria-rowcount") === "1",
						"text-only mode changed text results",
					);
					type("empty");
					await until(
						() => grid.getAttribute("aria-busy") === "false",
					);
					assert(
						calls === 2 && !grid.querySelector(".gg-search-result"),
						"empty text-only results triggered AI",
					);
					source.error = true;
					graph.setSearchOptions(true, [], {
						...prefs,
						aiSearchMode: "semantic",
					});
					type("one");
					assert(
						!grid.querySelector(".gg-search-result"),
						"intermediate text in semantic-only mode",
					);
					await until(() => grid.textContent.includes("By meaning"));
					assert(
						calls === 3,
						"partial file error blocked healthy notes",
					);
					const first = () =>
						grid.querySelector(".gg-search-result")?.dataset.path;
					assert(
						first() === "A/B/two.md" &&
							grid.getAttribute("aria-rowcount") === "2",
						"semantic mode lost the weaker match or promoted the exact title",
					);
					source.error = false;
					graph.setSearchOptions(true, [], prefs);
					const settled = (n) =>
						calls === n &&
						grid.getAttribute("aria-busy") === "false";
					await until(() => settled(4));
					assert(
						first() === "A/one.md" &&
							grid.getAttribute("aria-rowcount") === "2",
						"pinning an exact title removed semantic matches",
					);
					graph.setSearchOptions(true, [], {
						...prefs,
						aiSearchPreferExact: false,
					});
					await until(() => settled(5));
					assert(
						first() === "A/B/two.md",
						"exact title stayed pinned after switching priority off",
					);
				},
				undefined,
				{ searchSource: source },
			);
		},
	);
	await check(
		"A shared Blink failure retains each view's choice until retry or a new selection",
		async () => {
			const listeners = new Set();
			let failed = false;
			const notify = () => listeners.forEach((listener) => listener());
			const source = {
				pending: false,
				error: false,
				subscribe(listener) {
					listeners.add(listener);
					return () => listeners.delete(listener);
				},
				search: async () => [
					{ kind: "file", path: "B.md", score: 1, partial: false },
				],
				details: async () => [],
				modelState: (key) =>
					key === "bge" ? "off" : failed ? "failed" : "ready",
				semantic: async () =>
					["A.md", "C.md"].map((path) => ({
						path,
						stamp: "1",
						similarity: 0.6,
					})),
			};
			const data = {
				notes: ["A.md", "B.md", "C.md"].map(note),
				folders: [],
				links: [],
			};
			const view = (run) =>
				withGraph(run, data, { searchSource: source });
			await view((first) =>
				view(async (second) => {
					const inputs = [first, second].map(({ host }) =>
						host.querySelector(".gg-search"),
					);
					const grids = [first, second].map(({ host }) =>
						host.querySelector(".gg-search-results"),
					);
					const selection = (grid) =>
						grid.querySelector('[aria-selected="true"]')?.dataset
							.path;
					for (const input of inputs) {
						setSearchInput(input, "needle");
					}
					await until(() =>
						grids.every(
							(grid) =>
								grid.getAttribute("aria-rowcount") === "3",
						),
					);
					const [input] = inputs;
					pressKey(input, "ArrowDown");
					pressKey(input, "ArrowDown");
					grids[1].querySelector('[data-path="C.md"]').dispatchEvent(
						new PointerEvent("pointermove", {
							bubbles: true,
							pointerType: "mouse",
						}),
					);
					assert(
						selection(grids[0]) === "A.md" &&
							selection(grids[1]) === "C.md",
						"initial choices",
					);
					failed = true;
					notify();
					await until(() =>
						grids.every(
							(grid) =>
								grid.getAttribute("aria-rowcount") === "1" &&
								grid.getAttribute("aria-busy") === "false",
						),
					);
					pressKey(input, "Enter");
					pressKey(input, "ArrowDown");
					failed = false;
					notify();
					await until(() =>
						grids.every(
							(grid) =>
								grid.getAttribute("aria-rowcount") === "3",
						),
					);
					assert(
						selection(grids[0]) === "B.md" &&
							selection(grids[1]) === "C.md" &&
							!first.opened.count &&
							!second.opened.count &&
							document.activeElement === input,
						"retry lost the untouched choice, replaced a fresh one or replayed Enter",
					);
				}),
			);
		},
	);
	await check(
		"Reopening retries missing excerpts and ignores reads from the closed popup",
		async () => {
			let reads = 0,
				release;
			const passage = (text) => [{ kind: "text", text, ranges: [] }];
			const source = {
				pending: false,
				error: false,
				subscribe: () => () => {},
				search: async () => [
					{
						kind: "file",
						path: "A/one.md",
						score: 1,
						partial: false,
					},
				],
				async details() {
					reads++;
					if (reads === 1) {
						return [];
					}
					if (reads === 2) {
						return [
							{ kind: "name", text: "one", ranges: [[0, 3]] },
						];
					}
					if (reads === 3) {
						return new Promise((resolve) => {
							release = resolve;
						});
					}
					return passage("recovered passage");
				},
			};
			await withGraph(
				async ({ host }) => {
					const input = host.querySelector(".gg-search");
					const grid = host.querySelector(".gg-search-results");
					const reopen = () => {
						pressKey(input, "Escape");
						input.click();
					};
					setSearchInput(input, "one", { focus: true });
					await until(
						() =>
							reads === 1 &&
							grid.querySelector(".gg-search-mark"),
					);
					reopen();
					await until(
						() =>
							reads === 2 &&
							grid.querySelector(".gg-search-mark"),
					);
					reopen();
					await until(() => release);
					reopen();
					await until(() =>
						grid.textContent.includes("recovered passage"),
					);
					release(passage("stale passage"));
					await new Promise(requestAnimationFrame);
					assert(
						reads === 4 &&
							grid.textContent.includes("recovered passage"),
						"old read replaced the new excerpt",
					);
				},
				undefined,
				{ searchSource: source },
			);
		},
	);
	await check(
		"An empty Blink reply reuses text details and late failures cannot replace newer results",
		async () => {
			let reads = 0,
				finish,
				fail;
			const source = {
				pending: false,
				error: false,
				subscribe: () => () => {},
				search: async () => [
					{
						kind: "file",
						path: "A/one.md",
						score: 1,
						partial: false,
					},
				],
				details: async () => {
					reads++;
					return [
						{
							kind: "text",
							text: "word passage",
							ranges: [[0, 4]],
						},
					];
				},
				modelState: readyModels("blink"),
				semantic: async () =>
					new Promise((resolve, reject) => {
						finish = resolve;
						fail = reject;
					}),
			};
			await withGraph(
				async ({ host, graph }) => {
					const input = host.querySelector(".gg-search");
					const grid = host.querySelector(".gg-search-results");
					setSearchInput(input, "word");
					await until(
						() =>
							finish && grid.textContent.includes("word passage"),
					);
					finish([]);
					await until(
						() => grid.getAttribute("aria-busy") === "false",
					);
					assert(
						reads === 1 &&
							grid.textContent.includes("word passage"),
						"second text read for the same row",
					);
					finish = undefined;
					setSearchInput(input, "another");
					await until(() => finish);
					const rejectPrevious = fail;
					graph.setSearchOptions(true, [], {
						...defaultAiSearch,
						aiSearchMode: "semantic",
						aiSearchPreferExact: false,
					});
					await until(() => fail !== rejectPrevious);
					finish([
						{ path: "A/B/two.md", stamp: "1", similarity: 0.31 },
					]);
					await until(() =>
						grid.querySelector('[data-path="A/B/two.md"]'),
					);
					rejectPrevious(new Error("late failure"));
					await new Promise(requestAnimationFrame);
					assert(
						grid.querySelector('[data-path="A/B/two.md"]'),
						"a superseded failure restored the previous text",
					);
					finish = undefined;
					setSearchInput(input, "third");
					await until(() => finish);
					setSearchInput(input, "");
					finish([
						{ path: "A/one.md", stamp: "1", similarity: 0.31 },
					]);
					await new Promise(requestAnimationFrame);
					assert(grid.hidden, "cleared search reopened");
				},
				undefined,
				{ searchSource: source },
			);
		},
	);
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
				await client.upsert([
					documentFor("FR-38/a.md", "42"),
					documentFor("b.md", "FR-38 42"),
					documentFor("c.md", "FR-381 42"),
					documentFor("d.md", "FR-38 421"),
				]);
				const paths = await client.numberedPaths(["fr-38", "42"]);
				assert(
					paths.sort().join(",") === "FR-38/a.md,b.md",
					"codes must match exactly across path and text",
				);
				for (const [query, expected] of [
					["FR-38", "fr-38"],
					["38", "38"],
					["AF-217 место", "af-217"],
					["ZX-421 72", "zx-421,72"],
					["AF-0217", ""],
					["ZX-", ""],
					["цена 72", ""],
				]) {
					assert(
						requiredNumbers(parseQuery(query)).join(",") ===
							expected,
						"number guard: " + query,
					);
				}
				assert(
					!(await client.numberedPaths(["38"])).length,
					"partial code leaked",
				);
				await client.remove(["FR-38/a.md", "b.md", "c.md", "d.md"]);
				assert(
					!(await client.numberedPaths(["fr-38"])).length,
					"removed code remained",
				);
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
				const payment = documentFor(
					"Z.md",
					"Проверка\nПроверка платежей\nЖурнал инвестирования",
				);
				await client.upsert([
					documentFor("A.md", "Проверка\nПлатежей\nQA-1287"),
					payment,
				]);
				for (const query of [";ehyfk", "инвестированием", "проврека"]) {
					assert(
						(await client.search(query)).some(
							(hit) => hit.path === payment.path,
						) && (await client.details(query, payment)).length,
						"missing recovered word or excerpt for " + query,
					);
				}
				assert(
					(await client.search("qa-128")).length === 1,
					"extended issue number changed the match",
				);
				const nearby = "проверка платежей";
				assert(
					(await client.search(nearby))[0]?.path === payment.path &&
						(await client.details(nearby, payment))[0]?.offset ===
							"Проверка\n".length,
					"related words in one passage lost to scattered occurrences",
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
				const firstPolicy = await cache.configure("a", true);
				assert(
					firstPolicy === (await cache.configure("a", false)),
					"cache policy changed on reopen",
				);
				await cache.expireVectors("a");
				const expired = await cache.configure("a", false);
				assert(
					expired !== firstPolicy &&
						(await cache.configure("a", true)) !== expired,
					"failed invalidation or rebuild reused old vectors",
				);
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
					(await client.search(nearby))[0]?.path === payment.path,
					"index restoration lost term positions",
				);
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
				"---\nTags: [outdoors]\nchild:\n  deadline: 2026-03-04\ndeadline: 2027-01-02T03:04:05+03:00\n---\n";
			const text = yaml + "😀 #topic unrelated\n~~~\n#topic\n~~~\n";
			const doc = {
				path: "Dates.md",
				kind: "file",
				fields: extractFields("Dates.md", text, {
					contentStart: yaml.length,
					frontmatter: {
						Tags: ["outdoors"],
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
				const [property] = await client.details("outdoors", doc);
				const [tag, code] = await client.details("topic", doc);
				assert(
					property.propertyKey === "Tags" && !tag.propertyKey,
					"YAML and inline tags lost their distinct sources",
				);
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
							// Newly mounted rows have only their estimated height until details arrive.
							await until(() =>
								selected()?.querySelector(".gg-search-more"),
							);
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
							"unexpected row heights " + [...heights].join(", "),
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
		"An empty semantic search shows index progress until a confirmed match appears",
		async () => {
			let notify;
			let done = 3,
				calls = 0;
			const path = "A/one.md";
			const source = {
				pending: false,
				error: false,
				subscribe(listener) {
					notify = listener;
					return () => {};
				},
				search: async () => [
					{ path, kind: "file", score: 1, partial: false },
				],
				details: async () => [],
				modelState: (key) =>
					key === "bge" ? "off" : done < 19 ? "preparing" : "ready",
				semanticProgress: () => ({ done, total: 19 }),
				semantic: async () => {
					calls++;
					return [{ path, stamp: "s", similarity: 0.6 }];
				},
			};
			await withGraph(
				async ({ host, graph }) => {
					graph.setSearchOptions(true, [], {
						...defaultAiSearch,
						aiSearchMode: "semantic",
					});
					const input = host.querySelector(".gg-search");
					const grid = host.querySelector(".gg-search-results");
					const message = host.querySelector(".gg-search-message");
					setSearchInput(input, "needle", { focus: true });
					await until(() =>
						host
							.querySelector(".gg-search-count")
							.textContent.includes("…"),
					);
					assert(
						!grid.querySelector(".gg-search-result") &&
							message.offsetHeight &&
							message.textContent.includes("3") &&
							message.textContent.includes("19"),
						"empty semantic dropdown hid the active index pass or leaked text hits",
					);
					done = 7;
					notify({ kind: "semantic" });
					await until(() => message.textContent.includes("7"));
					assert(
						!calls && !grid.querySelector(".gg-search-result"),
						"progress ran an incomplete index",
					);
					done = 19;
					notify({ kind: "semantic" });
					await until(
						() => grid.getAttribute("aria-busy") === "false",
					);
					assert(
						calls === 1 &&
							grid.querySelector('[data-path="A/one.md"]') &&
							!message.textContent,
						"completed search still shows indexing",
					);
				},
				undefined,
				{ searchSource: source },
			);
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
		"An empty interim list keeps the visible row and fragment at the same offset",
		() =>
			withRepublishedResults(
				async ({ grid, press, update, paths, select }) => {
					grid.style.maxHeight = "250px";
					for (let i = 0; i < 14; i++) {
						press("ArrowDown");
					}
					const frame = () => new Promise(requestAnimationFrame);
					const y = () =>
						select().getBoundingClientRect().top -
						grid.getBoundingClientRect().top;
					for (const fragment of [false, true]) {
						await frame();
						if (fragment) {
							select().querySelector(".gg-search-more").click();
							press("ArrowDown");
							await frame();
						}
						grid.scrollTop += y() - 70;
						await frame();
						const before = y();
						await update([], undefined, true);
						await frame();
						assert(
							!select() && !grid.scrollTop,
							"the interim list did not collapse",
						);
						await update(fragment ? paths : paths.slice(2));
						await until(() => select()?.dataset.path === paths[13]);
						await frame();
						assert(
							select().classList.contains(
								"gg-search-fragment",
							) === fragment && Math.abs(y() - before) <= 1,
							"selected row moved after temporary empty results",
						);
					}
				},
				20,
			),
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
	for (const method of ["pointer", "keyboard", "fragment"]) {
		await check(
			"Late ranking keeps the visible row in place for " + method,
			() =>
				withRepublishedResults(
					async ({
						grid,
						host,
						input,
						paths,
						press,
						update,
						select,
						opened,
					}) => {
						const settle = async () => {
							for (let i = 0; i < 4; i++) {
								await new Promise(requestAnimationFrame);
							}
						};
						await settle();
						const third = grid.querySelector('[data-index="2"]');
						if (method === "pointer") {
							third.dispatchEvent(
								new PointerEvent("pointermove", {
									bubbles: true,
									pointerType: "mouse",
									clientY:
										third.getBoundingClientRect().top + 5,
								}),
							);
						} else if (method === "fragment") {
							third.querySelector(".gg-search-more").click();
							press("ArrowDown");
						} else {
							for (let i = 0; i < 3; i++) {
								press("ArrowDown");
							}
						}
						await settle();
						const before = select().getBoundingClientRect().top;
						assert(
							select().dataset.path === paths[2],
							"wrong initial row",
						);
						await update([
							...paths.slice(0, 2),
							...paths.slice(3, 14),
							paths[2],
							...paths.slice(14),
						]);
						await settle();
						const row = select();
						assert(
							row?.dataset.path === paths[2] &&
								Math.abs(
									row.getBoundingClientRect().top - before,
								) <= 1 &&
								input.getAttribute("aria-activedescendant") ===
									row.id &&
								host.querySelector(".is-search-focused")
									?.dataset.note === paths[2] &&
								document.activeElement === input &&
								!opened.count,
							"selected row shifted or lost focus after ranking",
						);
						press("Enter");
						assert(
							opened.count === 1 &&
								opened.path === paths[2] &&
								(method !== "fragment" ||
									opened.match?.offset === 100),
							"unexpected open after ranking",
						);
					},
					24,
				),
		);
	}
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
