import { defaultAiSearch } from "../../src/settings/ai-search.ts";
import { deepIntent } from "../../src/search/deep.ts";
import {
	assert,
	note,
	pressKey,
	readyModels,
	setSearchInput,
	withGraph,
} from "./fixture.mjs";

const question = "Как делали дождь на сцене?";
const quote = "Звук капель давала коробка с горохом.";
const text = { kind: "file", path: "Show.md", partial: true, score: 1 };
const result = { path: "Rain.md", stamp: "1", similarity: 0.8 };
const excerpt = {
	kind: "text",
	text: quote,
	semantic: true,
	offset: 10,
	ranges: [[0, quote.length]],
};
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(test) {
	const start = performance.now();
	while (!test()) {
		if (performance.now() - start > 4500) {
			throw new Error("did not settle: " + test);
		}
		await new Promise(requestAnimationFrame);
	}
}

async function scenario(changes, run, options = defaultAiSearch) {
	let notify;
	const calls = { blink: 0, bge: 0 };
	const source = {
		pending: false,
		error: false,
		subscribe(fn) {
			notify = fn;
			return () => {};
		},
		search: async () => [text],
		details: async () => [{ kind: "text", text: "Сцена", ranges: [] }],
		modelState: readyModels("blink", "bge"),
		semantic: async () => {
			calls.blink++;
			return [];
		},
		deep: async () => {
			calls.bge++;
			return [result];
		},
		deepDetails: async () => [excerpt],
		...changes,
	};
	await withGraph(
		async ({ host, graph, opened }) => {
			graph.setSearchOptions(true, [], options);
			const input = host.querySelector(".gg-search");
			const card = host.querySelector(".gg-deep");
			const button = card.querySelector("button");
			const grid = host.querySelector(".gg-search-results");
			const row = () => grid.querySelector(".gg-search-result");
			const query = (q = question) =>
				setSearchInput(input, q, { focus: true });
			await run({
				host,
				graph,
				opened,
				input,
				card,
				button,
				grid,
				row,
				query,
				calls,
				source,
				update: (kind, fields) => notify({ kind, ...fields }),
			});
		},
		{
			folders: [],
			notes: ["Show.md", "Rain.md", "Props.md", "Spare.md"].map(note),
			links: [],
		},
		{ searchSource: source },
	);
}

/** Obsidian dims disabled buttons, including the status shown over the graph. */
function assertOpaqueStatus(host, button) {
	const style = host.appendChild(document.createElement("style"));
	style.textContent = "button[aria-disabled=true] { opacity: 0.7; }";
	const opacity = getComputedStyle(button).opacity;
	style.remove();
	assert(
		button.getAttribute("aria-disabled") === "true" && opacity === "1",
		`deep search status should be inactive and opaque, got opacity ${opacity}`,
	);
}

export async function runDeepSearch({ check }) {
	const only = { ...defaultAiSearch, aiSearchMode: "semantic" };
	await check(
		"manual BGE stays active as coverage grows, until input or installation changes",
		async () => {
			let state = "preparing";
			await scenario(
				{
					modelState: (key) => (key === "bge" ? state : "off"),
					modelCoverage: () => ({ done: 1, total: 2, missing: 1 }),
				},
				async ({ query, card, button, row, calls, update }) => {
					query();
					await until(() => row() && !card.hidden);
					const first = row().firstElementChild;
					button.click();
					await until(() => calls.bge === 1);
					state = "partial";
					update("deepIncomplete");
					await until(() => button.textContent.includes(quote));
					state = "ready";
					update("deepReady");
					await until(
						() =>
							calls.bge === 3 &&
							button.textContent.includes(quote),
					);
					assert(
						row().firstElementChild === first,
						"BGE refreshed the text list",
					);
					state = "off";
					update("deep");
					state = "ready";
					update("deep");
					await delay(400);
					assert(
						!card.hidden &&
							!button.textContent.includes(quote) &&
							calls.bge === 3,
						"a new installation reused a click",
					);
				},
				{ ...defaultAiSearch, aiCardMode: "manual" },
			);
		},
	);
	await check(
		"automatic Blink recovery preserves a published hybrid text list until the next input",
		async () => {
			let state = "preparing";
			await scenario(
				{
					modelState: (key) => (key === "blink" ? state : "off"),
					semantic: async () => [result],
				},
				async ({ query, row, grid, host, update }) => {
					query();
					await until(
						() =>
							row() && grid.getAttribute("aria-busy") === "false",
					);
					state = "partial";
					update("semantic");
					const retry = () =>
						host.querySelector(".gg-search-message button");
					await until(retry);
					state = "ready";
					update("semantic");
					await until(
						() =>
							!retry() &&
							grid.getAttribute("aria-busy") === "false",
					);
					assert(
						row()?.dataset.path === text.path &&
							grid.getAttribute("aria-rowcount") === "1",
						"recovery reordered the list",
					);
					query("как создавали дождь");
					await until(() => row()?.dataset.path === result.path);
				},
			);
		},
	);
	await check(
		"manual BGE waits for a click beside a text-only list and resets for new input",
		async () => {
			const options = {
				...defaultAiSearch,
				aiSearchMode: "textOnly",
				aiCardMode: "manual",
			};
			await scenario(
				{},
				async ({
					query,
					input,
					card,
					button,
					row,
					calls,
					graph,
					update,
				}) => {
					query();
					await until(() => row() && !card.hidden);
					update("deepReady");
					await delay(400);
					assert(
						!calls.blink && !calls.bge,
						"manual search ran before activation",
					);
					pressKey(input, "Tab");
					assert(
						document.activeElement === button,
						"manual action is unreachable",
					);
					const first = row();
					button.click();
					await until(() => button.textContent.includes(quote));
					assert(
						calls.bge === 1 && row() === first,
						"manual quote replaced the list",
					);
					query("Кто озвучивал дождь?");
					await until(
						() =>
							!card.hidden && !button.textContent.includes(quote),
					);
					await delay(400);
					assert(
						calls.bge === 1,
						"manual permission leaked to a different query",
					);
					graph.setSearchOptions(true, [], {
						...options,
						aiCardMode: "off",
					});
					await until(() => card.hidden);
					graph.setSearchOptions(true, [], {
						...options,
						aiCardMode: "auto",
					});
					await until(() => button.textContent.includes(quote));
					assert(
						calls.bge === 2 && !calls.blink,
						"card mode was coupled to the main list",
					);
				},
				options,
			);
		},
	);
	await check(
		"Blink appends lower scores and BGE shows its quote in a single pass",
		async () => {
			let blink = 0,
				bge = 0,
				reads = 0;
			await scenario(
				{
					semantic: async () => {
						blink++;
						return [
							{ ...result, path: text.path, similarity: 0.24 },
							{ ...result, path: "Props.md", similarity: 0.2 },
						];
					},
					deep: async () => {
						bge++;
						return [
							{ ...result, similarity: 0.48 },
							{ ...result, path: text.path, similarity: 0.47 },
						];
					},
					deepDetails: async () => {
						reads++;
						return [excerpt];
					},
				},
				async ({ host, grid, input, button, query }) => {
					const count = () => grid.getAttribute("aria-rowcount");
					query();
					await until(
						() =>
							button.textContent.includes(quote) &&
							count() === "2",
					);
					assert(
						!host.querySelector(".gg-search-weaker") &&
							blink === 1 &&
							bge === 1 &&
							reads === 1 &&
							grid.textContent.indexOf("Show") <
								grid.textContent.indexOf("Props"),
						"duplicated a file, changed the leader or reran ranking",
					);
					pressKey(input, "Tab");
					assert(
						document.activeElement === button,
						"Tab skipped the quote",
					);
					pressKey(button, "Tab", { shiftKey: true });
					assert(
						document.activeElement === input,
						"Shift+Tab skipped the input",
					);
					query("Как звучал дождь?");
					await until(
						() => reads === 2 && button.textContent.includes(quote),
					);
					assert(
						count() === "2" && blink === 2 && bge === 2,
						"next query missed a result or repeated a search",
					);
				},
			);
		},
	);
	await check(
		"Blink results appear while BGE is pending or waiting for manual activation",
		async () => {
			for (const aiCardMode of ["manual", "auto"]) {
				let finish;
				let calls = 0;
				await scenario(
					{
						semantic: async () => [
							{ ...result, path: "Props.md", similarity: 0.21 },
						],
						deep: () => {
							calls++;
							return new Promise((resolve) => {
								finish = resolve;
							});
						},
					},
					async ({ query, button, grid }) => {
						query();
						await until(
							() => grid.getAttribute("aria-rowcount") === "2",
						);
						if (aiCardMode === "manual") {
							await delay(380);
							assert(
								!calls && button.tabIndex === 0,
								"Blink started the manual card",
							);
							button.click();
						}
						await until(() => finish);
						finish([{ ...result, similarity: 0.3 }]);
						await until(() => button.textContent.includes(quote));
						assert(
							calls === 1,
							"late quote required a second request",
						);
					},
					{ ...defaultAiSearch, aiCardMode },
				);
			}
		},
	);
	await check(
		"a manual request cannot publish after the card switches off",
		async () => {
			let finish;
			const options = { ...defaultAiSearch, aiCardMode: "manual" };
			await scenario(
				{
					deep: () =>
						new Promise((resolve) => {
							finish = resolve;
						}),
				},
				async ({ graph, query, button, card, row }) => {
					query();
					await until(() => !card.hidden && row());
					button.click();
					await until(() => finish);
					graph.setSearchOptions(true, [], {
						...options,
						aiCardMode: "off",
					});
					finish([result]);
					await delay(60);
					assert(
						card.hidden && row(),
						"a late quote survived disabling BGE",
					);
				},
				options,
			);
		},
	);
	await check(
		"long quotes clamp above the source and keep the original opening range",
		async () => {
			const body = (quote + " ").repeat(6) + "На репетиции";
			const match = {
				...excerpt,
				text: body,
				truncated: true,
				ranges: [[0, body.length]],
			};
			await scenario(
				{ deepDetails: async () => [match] },
				async ({ host, button, query, opened }) => {
					query();
					const snippet = button.querySelector(".gg-deep-excerpt");
					const path = button.querySelector(".gg-deep-source");
					await until(() => snippet.textContent.includes(body));
					for (const height of [600, 420, 311, 210, 600, 280]) {
						host.style.height = height + "px";
						const bounds = button.getBoundingClientRect();
						const footer = path.getBoundingClientRect();
						assert(
							button.scrollHeight === button.clientHeight &&
								footer.height > 0 &&
								footer.bottom < bounds.bottom &&
								snippet.getBoundingClientRect().bottom <=
									footer.top,
							`source clipped or scrollable at ${height}px`,
						);
					}
					button.focus();
					const clamped = () =>
						getComputedStyle(snippet).webkitLineClamp !== "none";
					assert(clamped(), "focus alone removed the ellipsis");
					const footer = path.getBoundingClientRect().top;
					pressKey(button, "PageDown");
					await until(() => !clamped());
					assert(
						snippet.scrollTop > 0 &&
							path.getBoundingClientRect().top === footer,
						"the full quote cannot be read in a low window",
					);
					pressKey(button, "PageUp");
					await until(clamped);
					assert(
						snippet.textContent === body + "…",
						"missing ellipsis at the end of the source slice",
					);
					button.click();
					await until(() => opened.count);
					assert(
						opened.match.text === body &&
							opened.match.ranges[0][1] === body.length,
						"presentation ellipsis changed the opening range",
					);
				},
			);
		},
	);
	await check(
		"verified partial BGE keeps its own retry alongside Blink and coalesces unrelated edits",
		async () => {
			let partial = true;
			await scenario(
				{
					modelState: (key) =>
						key === "bge" && partial ? "partial" : "ready",
					modelCoverage: () => ({
						done: partial ? 64 : 65,
						total: 65,
						missing: partial ? 1 : 0,
					}),
					retryModel: (key) => {
						if (key === "bge") {
							partial = false;
						}
					},
				},
				async ({ query, host, button, row, calls, update }) => {
					query();
					await until(() => button.textContent.includes(quote));
					const retry = () =>
						host.querySelector(".gg-search-message button");
					assert(
						row() && button.textContent.includes("64") && retry(),
						"partial BGE not identified",
					);
					const requests = calls.bge;
					update("deepIncomplete");
					await delay(80);
					assert(
						calls.bge === requests &&
							button.textContent.includes(quote),
						"unchanged partial pass reranked existing quote",
					);
					retry().click();
					await until(
						() =>
							!retry() &&
							button.textContent.includes(quote) &&
							!button.textContent.includes("64"),
					);
					const before = calls.bge;
					for (let i = 0; i < 4; i++) {
						update("invalidate", {
							removed: new Set(),
							affected: new Set(["Spare.md"]),
						});
						update(undefined);
						await delay(185);
						assert(
							button.textContent.includes(quote),
							"unrelated edit cleared answer",
						);
					}
					await delay(450);
					assert(
						calls.bge === before + 1 &&
							button.textContent.includes(quote),
						"did not batch unrelated updates",
					);
				},
			);
		},
	);
	await check(
		"Only meaning awaits a slow Blink, with or without a deep provider",
		async () => {
			for (const deep of [undefined, async () => []]) {
				await scenario(
					{
						deep,
						modelState: readyModels("blink"),
						semantic: async () => {
							await delay(190);
							return [result];
						},
					},
					async ({ query, grid, row }) => {
						query();
						await until(
							() => grid.getAttribute("aria-busy") === "false",
						);
						assert(
							row()?.dataset.path === result.path,
							"slow Blink fell back to text",
						);
					},
					only,
				);
			}
		},
	);
	await check(
		"Only meaning holds the old rows until Blink finishes and cancels the previous card",
		async () => {
			let pending,
				slow = false;
			await scenario(
				{
					semantic: async () =>
						slow
							? new Promise((resolve) => {
									pending = resolve;
								})
							: [result],
					semanticDetails: async () => ({ ...excerpt, offset: 234 }),
				},
				async ({ query, button, card, row, input, opened, grid }) => {
					query();
					await until(() => button.textContent.includes(quote));
					const first = row();
					slow = true;
					query("Новый вопрос про сцену");
					await until(() => pending);
					button.click();
					pressKey(input, "Enter");
					assert(
						card.hidden &&
							row() === first &&
							!opened.count &&
							grid.getAttribute("aria-busy") === "true",
						"stale deep action, premature empty result or lost counter",
					);
					pending([{ ...result, path: text.path }]);
					await until(() => row()?.dataset.path === text.path);
					assert(
						!opened.count,
						"queued an activation while Blink was pending",
					);
				},
				only,
			);
		},
	);
	await check(
		"BGE can answer during Blink preparation and owns the shared quote without reranking",
		async () => {
			let state = "preparing";
			await scenario(
				{
					modelState: (key) => (key === "blink" ? state : "ready"),
					semantic: async () => [result],
					semanticDetails: async () => excerpt,
				},
				async ({
					query,
					card,
					button,
					row,
					input,
					calls,
					update,
					opened,
				}) => {
					query();
					await until(() => button.textContent.includes(quote));
					assert(!row(), "waiting leaked text");
					pressKey(input, "Tab");
					state = "ready";
					update("semantic");
					await until(
						() =>
							row()?.dataset.path === result.path &&
							row()?.querySelector(".gg-search-quote-link"),
					);
					assert(
						calls.bge === 1 &&
							document.activeElement === button &&
							!card.hidden &&
							!row().textContent.includes(quote),
						"lost focus or reranked BGE",
					);
					button.click();
					await until(() => opened.count);
					assert(
						opened.path === result.path &&
							opened.match?.offset === 10 &&
							opened.match.ranges.length,
						"lost deep opening coordinates",
					);
				},
				only,
			);
		},
	);
	await check(
		"Blink first shares only the exact occurrence and keeps the selected row while BGE appears and leaves",
		async () => {
			let finish;
			const main = { ...result, path: text.path };
			const answer = { ...excerpt, offset: 12 };
			let version = true;
			await scenario(
				{
					semantic: async () => [main],
					hybridDetails: async () => [
						{ ...answer, ranges: [] },
						{ ...answer, offset: 234 },
					],
					deep: async () =>
						new Promise((resolve) => {
							finish = resolve;
						}),
					deepDetails: async () => [answer],
					isCurrent: (item) => item !== main || version,
				},
				async ({
					query,
					row,
					grid,
					card,
					input,
					button,
					host,
					opened,
					source,
					update,
				}) => {
					query();
					await until(
						() => finish && row()?.querySelector(".gg-search-more"),
					);
					pressKey(input, "ArrowDown");
					const selected = row();
					const start = selected.getBoundingClientRect();
					const scroll = grid.scrollTop;
					const link = () =>
						row().querySelector(".gg-search-quote-link");
					finish([{ ...main }]);
					await until(link);
					const end = row().getBoundingClientRect();
					assert(
						selected === row() &&
							start.y === end.y &&
							start.height === end.height &&
							scroll === grid.scrollTop &&
							!row().textContent.includes(quote) &&
							host.querySelector(".gg-search-count")
								.textContent === "1" &&
							grid.querySelectorAll(".gg-search-result")
								.length === 1 &&
							button.textContent.includes(quote) &&
							document.activeElement === input,
						"a shared quote moved or duplicated its source",
					);
					link().click();
					assert(
						document.activeElement === button && !opened.count,
						"link opened the note or missed the card",
					);
					pressKey(button, "Tab", { shiftKey: true });
					host.style.height = "210px";
					await until(
						() => !link() && row().textContent.includes(quote),
					);
					host.style.height = "600px";
					await until(link);
					source.modelState = readyModels("blink");
					update("deep");
					assert(
						!link() &&
							card.hidden &&
							row().textContent.includes(quote) &&
							row() === selected &&
							document.activeElement === input,
						"failed to restore a live Blink excerpt",
					);
					version = false;
					pressKey(input, "Enter");
					assert(!opened.count, "opened an outdated Blink ticket");
				},
			);
		},
	);
	await check(
		"Equal words at distinct or unknown offsets remain independent passages",
		async () => {
			for (const offset of [234, undefined]) {
				await scenario(
					{
						semantic: async () => [result],
						semanticDetails: async () => ({ ...excerpt, offset }),
						deepDetails: async () => [{ ...excerpt, offset: 12 }],
					},
					async ({ query, grid, button, calls }) => {
						query();
						await until(() => button.textContent.includes(quote));
						assert(
							grid.textContent.includes(quote) &&
								!grid.querySelector(".gg-search-quote-link") &&
								calls.bge === 1,
							"conflated two sections at " + offset,
						);
					},
					only,
				);
			}
		},
	);
	await check(
		"An incomplete model restores text and retry, without hiding the independent provider",
		async () => {
			for (const key of ["blink", "bge"]) {
				for (const initial of ["partial", "preparing"]) {
					let state = initial;
					await scenario(
						{
							modelState: (k) =>
								k === key
									? state
									: key === "blink"
										? "ready"
										: "off",
							semantic: async () => [],
							retryModel: () => {
								state = "ready";
							},
						},
						async ({
							query,
							host,
							input,
							grid,
							row,
							card,
							button,
							update,
						}) => {
							query();
							if (initial === "preparing") {
								await delay(420);
								assert(!row(), "text before failure");
								state = "partial";
								update(
									key === "blink"
										? "semantic"
										: "deepIncomplete",
								);
							}
							const retry = () =>
								host.querySelector(".gg-search-message button");
							await until(
								() =>
									row()?.dataset.path === text.path &&
									retry(),
							);
							if (key === "blink") {
								pressKey(input, "Tab");
								const action = retry();
								assert(
									document.activeElement === action,
									"Tab skipped retry",
								);
								await until(() =>
									button.textContent.includes(quote),
								);
								assert(
									document.activeElement === action &&
										retry() === action,
									"quote replaced focused retry",
								);
								pressKey(action, "Tab");
								assert(
									document.activeElement === button,
									"retry skipped quote",
								);
								pressKey(button, "Tab", { shiftKey: true });
								assert(
									document.activeElement === action,
									"Shift-Tab skipped retry",
								);
							} else {
								assert(card.hidden, "partial BGE still shown");
							}
							retry().click();
							await until(
								() =>
									!retry() &&
									grid.getAttribute("aria-busy") ===
										"false" &&
									!row(),
							);
							if (key === "bge") {
								await until(() =>
									button.textContent.includes(quote),
								);
							}
						},
						only,
					);
				}
			}
		},
	);
	await check(
		"An incomplete BGE-only hybrid keeps text with a retry action",
		async () => {
			await scenario(
				{ modelState: (key) => (key === "bge" ? "partial" : "off") },
				async ({ query, row, host, card }) => {
					query();
					await until(
						() =>
							row() &&
							host.querySelector(".gg-search-message button"),
					);
					assert(
						row().dataset.path === text.path && card.hidden,
						"partial model hid text",
					);
				},
			);
		},
	);
	await check(
		"A fast new quote is compared with the new list after a data change",
		async () => {
			let changed = false,
				rankings = 0;
			await scenario(
				{
					deep: async () => {
						rankings++;
						return [result];
					},
					semantic: async () => {
						if (changed) {
							await delay(95);
						}
						return [];
					},
					details: async () => [{ ...excerpt, semantic: false }],
					search: async () => [
						changed ? text : { ...text, path: result.path },
					],
				},
				async ({ query, card, update, row, button }) => {
					query();
					await until(() => rankings === 1 && card.hidden);
					changed = true;
					update();
					await until(
						() =>
							row()?.dataset.path === text.path &&
							button.textContent.includes(quote),
					);
					assert(
						rankings === 2,
						"repeated BGE ranking for the same text snapshot",
					);
				},
			);
		},
	);
	await check("A disappearing quote returns its own focus only", async () => {
		await scenario(
			{},
			async ({ query, button, card, input, source, update, host }) => {
				query();
				await until(() => button.textContent.includes(quote));
				pressKey(input, "Tab");
				source.modelState = readyModels("blink");
				update("deep");
				assert(
					card.hidden && document.activeElement === input,
					"lost focus on disable",
				);
				source.modelState = readyModels("blink", "bge");
				update("deep");
				await until(() => button.textContent.includes(quote));
				const outside = host.appendChild(
					document.createElement("textarea"),
				);
				outside.focus();
				source.modelState = readyModels("blink");
				update("deep");
				assert(
					document.activeElement === outside,
					"focus stolen from editor",
				);
			},
		);
	});
	await check(
		"a delayed quotation leaves quick rows, focus, selection, count and scroll intact",
		async () => {
			let reply;
			await scenario(
				{
					deep: () =>
						new Promise((resolve) => {
							reply = resolve;
						}),
				},
				async ({
					host,
					input,
					grid,
					row,
					card,
					button,
					query,
					opened,
				}) => {
					query();
					await until(() => row() && reply);
					assertOpaqueStatus(host, button);
					pressKey(input, "ArrowDown");
					const previous = row(),
						y = previous.getBoundingClientRect().top,
						scroll = grid.scrollTop,
						selection = input.getAttribute("aria-activedescendant"),
						count =
							host.querySelector(".gg-search-count").textContent;
					reply([result]);
					await until(() => button.textContent.includes(quote));
					assert(
						row() === previous &&
							y === row().getBoundingClientRect().top &&
							grid.scrollTop === scroll &&
							document.activeElement === input &&
							selection ===
								input.getAttribute("aria-activedescendant"),
						"deep answer disturbed the list",
					);
					assert(
						count === "1" &&
							count ===
								host.querySelector(".gg-search-count")
									.textContent &&
							!grid.contains(card),
						"quote counted as a normal result",
					);
					pressKey(input, "Tab");
					assert(
						document.activeElement === button,
						"Tab missed the quote",
					);
					pressKey(button, "Tab", { shiftKey: true });
					assert(
						document.activeElement === input,
						"lost input on Shift-Tab",
					);
					pressKey(input, "Enter");
					await until(() => opened.count);
					assert(
						opened.path === text.path,
						"Enter opened the suggestion",
					);
				},
			);
		},
	);
	await check(
		"BGE works without Blink or text matches and opens the actual source",
		async () => {
			let ready = false;
			await scenario(
				{
					modelState: (key) =>
						key === "blink" ? "off" : ready ? "ready" : "preparing",
					search: async () => [],
				},
				async ({ host, calls, button, query, opened, row, update }) => {
					query();
					await until(() => calls.bge === 1);
					assertOpaqueStatus(host, button);
					ready = true;
					update("deepReady");
					await until(() => button.textContent.includes(quote));
					assert(
						!calls.blink && !row(),
						"missing Blink changed basic results",
					);
					button.dispatchEvent(
						new MouseEvent("click", {
							ctrlKey: true,
							bubbles: true,
						}),
					);
					await until(() => opened.count);
					assert(
						opened.path === result.path &&
							opened.match.offset === 10 &&
							opened.match.text === quote &&
							opened.newLeaf,
						"wrong deep target or quote",
					);
				},
			);
		},
	);
	await check(
		"late Blink and deep results cannot replace the frozen order or outlive the query",
		async () => {
			let blink, deep, signal;
			await scenario(
				{
					semantic: () =>
						new Promise((resolve) => {
							blink = resolve;
						}),
					deep: (_, s) => {
						signal = s;
						return new Promise((resolve) => {
							deep = resolve;
						});
					},
				},
				async ({ row, button, query, card, source }) => {
					query();
					await until(() => row() && deep);
					const first = row();
					blink([result]);
					await delay(60);
					assert(
						row() === first,
						"late model replaced text fallback",
					);
					source.semantic = async () => [];
					query("Show");
					deep([result]);
					await delay(420);
					assert(
						signal.aborted &&
							card.hidden &&
							!button.textContent.includes(quote),
						"old answer leaked",
					);
				},
			);
		},
	);
	await check(
		"confident Blink allows automatic quotes and removing BGE preserves fast selection",
		async () => {
			await scenario(
				{ semantic: async () => [{ ...result, path: text.path }] },
				async ({
					input,
					button,
					row,
					card,
					source,
					query,
					update,
					calls,
				}) => {
					query();
					await until(row);
					pressKey(input, "ArrowDown");
					const first = row();
					await until(() => button.textContent.includes(quote));
					assert(
						calls.bge === 1,
						"confident Blink blocked or repeated deep search",
					);
					source.modelState = readyModels("blink");
					update("deep");
					assert(
						card.hidden &&
							row() === first &&
							document.activeElement === input,
						"disabling BGE reset list",
					);
				},
			);
		},
	);
	await check(
		"manual BGE explains a duplicate text hit without opening it twice",
		async () => {
			await scenario(
				{
					deep: async () => [{ ...result, path: text.path }],
					details: async () => [
						{
							...excerpt,
							semantic: false,
							offset: 0,
							text: "Введение. " + quote,
							ranges: [[10, 14]],
						},
					],
				},
				async ({ card, button, query, opened }) => {
					query();
					await until(() => !card.hidden);
					button.click();
					await until(() =>
						button.textContent.includes("Цитата уже есть"),
					);
					button.click();
					assert(
						!opened.count && !card.hidden && button.tabIndex === -1,
						"duplicate feedback opened the note",
					);
				},
				{
					...defaultAiSearch,
					aiSearchMode: "textOnly",
					aiCardMode: "manual",
				},
			);
		},
	);
	await check(
		"BGE alone skips a matching text excerpt and can show another passage in the same file",
		async () => {
			let reads = 0;
			await scenario(
				{
					modelState: readyModels("bge"),
					deep: async () => [{ ...result, path: text.path }, result],
					deepDetails: async () => {
						reads++;
						return [excerpt];
					},
					details: async () => [{ ...excerpt, semantic: false }],
				},
				async ({ card, button, query, source }) => {
					query();
					await until(() => reads && card.hidden);
					assert(
						reads === 1,
						"replaced an already visible answer with a weaker one",
					);
					source.details = async () => [
						{ ...excerpt, text: "Оформление сцены" },
					];
					query("Чем озвучили капли на сцене?");
					await until(() => button.textContent.includes(quote));
					assert(
						!card.hidden,
						"suppressed a different excerpt from the same file",
					);
				},
			);
		},
	);
	await check(
		"one ranking skips missing excerpts and failed reads, stops on a quote or after three sources",
		async () => {
			let calls = 0;
			const reads = [];
			const paths = [text.path, "Props.md", result.path, "Spare.md"];
			await scenario(
				{
					deep: async () => {
						calls++;
						return paths.map((path, i) => ({
							...result,
							path,
							similarity: 0.9 - i * 0.1,
						}));
					},
					details: async () => [{ ...excerpt, semantic: false }],
					deepDetails: async (_, hit) => {
						reads.push(hit.path);
						if (hit.path === text.path) {
							return undefined;
						}
						if (hit.path === "Props.md") {
							throw new Error("unreadable");
						}
						if (hit.path === result.path && calls === 2) {
							return [];
						}
						return [excerpt];
					},
				},
				async ({ card, button, query }) => {
					query();
					await until(() => button.textContent.includes(quote));
					assert(
						calls === 1 &&
							reads.join() === paths.slice(0, 3).join() &&
							button.title.endsWith(result.path),
						"failed to skip an empty excerpt and a broken note",
					);
					reads.length = 0;
					query("Чем озвучили капли на сцене?");
					await until(() => reads.length && card.hidden);
					assert(
						calls === 2 &&
							reads.length === 3 &&
							!reads.includes("Spare.md"),
						"retried beyond the three-source limit",
					);
				},
			);
		},
	);
	await check(
		"BGE checks the next source immediately and stops on query change",
		async () => {
			let resolve,
				rankings = 0,
				reads = 0;
			await scenario(
				{
					deep: async () => {
						rankings++;
						return [
							result,
							{ ...result, path: "Props.md", similarity: 0.49 },
						];
					},
					deepDetails: async (_, hit) => {
						reads++;
						if (hit.path === "Props.md") {
							return [excerpt];
						}
						return reads === 1
							? []
							: new Promise((done) => {
									resolve = done;
								});
					},
				},
				async ({ query, button, card, source }) => {
					query();
					await until(() => button.title.endsWith("Props.md"));
					assert(
						reads === 2 && rankings === 1,
						"fallback repeated the ranking or retried the empty quote",
					);
					source.deep = async () => [
						result,
						{ ...result, path: "Props.md" },
					];
					query("Откуда доносится шум воды?");
					await until(() => resolve);
					query("");
					resolve([]);
					await delay(80);
					assert(
						reads === 3 && card.hidden,
						"kept reading after cancellation",
					);
				},
			);
		},
	);
	await check(
		"exact and literal navigation skips BGE independent of ranking preferences",
		async () => {
			for (const q of [
				'"звук дождя"',
				"#дождь",
				"Декорации/вода",
				"ВК-318",
				"номер 345",
				"дождь",
				"Show",
			]) {
				assert(!deepIntent(q, [text], defaultAiSearch), "routed " + q);
			}
			assert(
				!deepIntent(
					"дождь из коробки",
					[{ ...text, exactField: "alias" }],
					{ ...defaultAiSearch, aiSearchPreferExact: false },
				),
				"alias was routed",
			);
			assert(
				deepIntent(question, [], defaultAiSearch),
				"lost contextual question",
			);
		},
	);
	await check(
		"list and card modes only run the enabled workers",
		async () => {
			for (const [options, changes, want] of [
				[{ aiSearchMode: "textOnly", aiCardMode: "off" }, {}, 0],
				[{ aiCardMode: "off" }, {}, 1],
				[{}, { modelState: readyModels("blink") }, 1],
				[
					{},
					{
						modelState: readyModels(),
					},
					0,
				],
			]) {
				await scenario(
					changes,
					async ({ row, calls, card, query }) => {
						query();
						await until(row);
						await delay(380);
						assert(
							card.hidden && !calls.bge && calls.blink === want,
							"wrong worker " + JSON.stringify(options),
						);
					},
					{ ...defaultAiSearch, ...options },
				);
			}
		},
	);
	await check(
		"BGE keeps its own leader even when the runner-up leads the text list",
		async () => {
			for (const aiSearchPreferExact of [true, false]) {
				await scenario(
					{
						deep: async () => [
							{ ...result, similarity: 0.55 },
							{ ...result, path: text.path, similarity: 0.549 },
						],
					},
					async ({ button, query, row }) => {
						query("шум воды");
						await until(() => button.textContent.includes(quote));
						assert(
							button.title.endsWith(result.path) &&
								row().dataset.path === text.path,
							"text ranking displaced the BGE leader or the card changed the list",
						);
					},
					{ ...defaultAiSearch, aiSearchPreferExact },
				);
			}
		},
	);
	await check(
		"BGE alone shows the best available quote down to its candidate cutoff",
		async () => {
			let calls = 0;
			let reads = 0;
			await scenario(
				{
					modelState: readyModels("bge"),
					search: async () => [{ ...text, partial: false }],
					deep: async () => [
						{ ...result, similarity: [0.299, 0.3][calls++] },
					],
					deepDetails: async () => {
						reads++;
						return [excerpt];
					},
				},
				async ({ card, button, query, input }) => {
					query("звуки ливня");
					await until(() => calls === 1 && card.hidden);
					assert(!reads, "read a source below the cutoff");
					query("шум воды");
					await until(() => button.textContent.includes(quote));
					assert(
						calls === 2 && reads === 1,
						"missed the boundary or reranked",
					);
					pressKey(input, "Tab");
					pressKey(button, "Escape");
					assert(
						card.hidden && document.activeElement === input,
						"Escape lost focus",
					);
				},
			);
		},
	);

	await check(
		"a disabled or failed suggestion restores the empty state without retrying Blink",
		async () => {
			await scenario(
				{ search: async () => [], modelState: readyModels("bge") },
				async ({
					host,
					button,
					card,
					source,
					query,
					update,
					calls,
				}) => {
					query();
					await until(() => button.textContent.includes(quote));
					const message = host.querySelector(".gg-search-message");
					assert(
						!message.textContent,
						"empty text hint next to a quote",
					);
					source.modelState = readyModels();
					update("deep");
					assert(
						card.hidden && message.textContent,
						"empty text hint lost on removal",
					);
					source.modelState = readyModels("bge");
					source.deep = async () => {
						throw new Error("offline");
					};
					update("deep");
					await delay(400);
					assert(
						card.hidden && message.textContent && !calls.blink,
						"failed card hid the default result",
					);
				},
			);
		},
	);
	await check(
		"semantic mode with only BGE reserves the answer for its own block",
		async () => {
			await scenario(
				{ modelState: readyModels("bge") },
				async ({ query, row, button, calls }) => {
					query();
					await until(() => button.textContent.includes(quote));
					assert(
						!row() && calls.bge === 1 && !calls.blink,
						"semantic mode mixed a text match into the answer",
					);
				},
				only,
			);
		},
	);
	await check(
		"a changed file invalidates its quote and clearing input cancels a queued deep search",
		async () => {
			let valid = true;
			await scenario(
				{ isCurrent: (item) => item.path !== result.path || valid },
				async ({ query, card, button, opened, calls }) => {
					query();
					await until(() => button.textContent.includes(quote));
					valid = false;
					button.click();
					assert(!opened.count, "opened an obsolete result");
					query("Откуда доносится шум воды?");
					await delay(120);
					query("");
					await delay(420);
					assert(
						card.hidden && !opened.count && calls.bge === 1,
						"queued work survived clear",
					);
				},
			);
		},
	);
}
