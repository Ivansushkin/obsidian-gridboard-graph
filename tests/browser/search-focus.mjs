import { normalizeGraphData } from "../../src/layout.ts";
import { GraphRenderer } from "../../src/renderer.ts";
import { getTranslator } from "../../src/i18n.ts";
import {
	assert,
	fixture,
	note,
	pressKey,
	readyModels,
	setSearchInput,
	sceneChanges,
	settle,
	withGraph,
} from "./fixture.mjs";

export async function runSearchFocus({ check, checkGraph }) {
	for (const bge of [false, true]) {
		await check(
			"Continuous model search keeps matching notes and list visible " +
				(bge ? "with" : "without") +
				" BGE",
			async () => {
				const path = "Bios.md";
				const second = "Setup.md";
				const changes = [];
				let notify;
				const source = {
					pending: false,
					error: false,
					subscribe(fn) {
						notify = fn;
						return () => {};
					},
					search: async () => [],
					details: async () => [],
					semantic: async (query) =>
						(query.trim().length % 2 ? [path, second] : [path]).map(
							(path) => ({ path, stamp: "1", similarity: 0.76 }),
						),
					semanticDetails: async (query) => ({
						kind: "text",
						text: query,
						offset: 12,
						semantic: true,
						ranges: [],
					}),
					modelState: bge
						? readyModels("blink", "bge")
						: readyModels("blink"),
					deep: async () => [],
					deepDetails: async () => [],
				};
				await withGraph(
					async ({ host }) => {
						const input = host.querySelector(".gg-search");
						const popup = host.querySelector(".gg-search-popup");
						const grid = host.querySelector(".gg-search-results");
						const first = host.querySelector(
							'[data-note="Bios.md"]',
						);
						const other = host.querySelector(
							'[data-note="Setup.md"]',
						);
						const sleep = (ms) =>
							new Promise((resolve) => setTimeout(resolve, ms));
						const type = (q) =>
							setSearchInput(input, q, { focus: true });
						for (const interval of [30, 110, 220]) {
							const initial = "как настроить";
							type(initial);
							await sleep(340);
							assert(
								first.matches(".is-match") &&
									grid.textContent.includes(initial),
								"missing warm result",
							);
							const row = grid.querySelector(".gg-search-result");
							const metrics = {
								interval,
								hidden: 0,
								losses: 0,
								changes: 0,
							};
							let wasMatched = true;
							let extra = other.matches(".is-match");
							let frame;
							const measure = () => {
								if (
									!popup.getClientRects().length ||
									!grid.querySelector(".gg-search-result")
								) {
									metrics.hidden++;
								}
								const matched = first.matches(".is-match");
								if (wasMatched && !matched) {
									metrics.losses++;
								}
								wasMatched = matched;
								if (extra !== other.matches(".is-match")) {
									metrics.changes++;
									extra = !extra;
								}
								frame = requestAnimationFrame(measure);
							};
							measure();
							let query = initial + " ";
							let last;
							for (const letter of "биос") {
								query += letter;
								last = performance.now();
								type(query);
								if (bge && interval === 110 && letter === "и") {
									await sleep(15);
									source.pending = true;
									notify({
										kind: "invalidate",
										removed: new Set(),
										affected: new Set(["Spare.md"]),
									});
									assert(
										grid.contains(row) &&
											first.matches(".is-match") &&
											grid.getAttribute(
												"aria-disabled",
											) === "true",
										"unrelated edit cleared the pending list",
									);
									source.pending = false;
									notify();
								}
								if (letter !== "с") {
									await sleep(interval);
								}
							}
							while (
								!grid.textContent.includes(query) &&
								performance.now() - last < 1000
							) {
								await new Promise(requestAnimationFrame);
							}
							metrics.list = Math.round(performance.now() - last);
							await sleep(300);
							cancelAnimationFrame(frame);
							metrics.retained =
								row === grid.querySelector(".gg-search-result");
							changes.push(metrics);
							assert(
								grid.textContent.includes(query) &&
									first.matches(".is-match") &&
									!other.matches(".is-match"),
								"final answer mismatch",
							);
						}
					},
					{ folders: [], notes: [path, second].map(note), links: [] },
					{ searchSource: source },
				);
				assert(
					changes.every(
						(m) =>
							!m.hidden &&
							!m.losses &&
							m.retained &&
							m.changes === 1,
					),
					JSON.stringify(changes),
				);
			},
		);
	}

	await check(
		"Blink reasons follow the interface language and a direct failure preserves graph traversal",
		async () => {
			const container = document.createElement("div");
			container.style.cssText = "width:1000px;height:600px";
			document.body.append(container);
			let t = getTranslator("en", "en");
			let notify,
				calls = 0,
				reads = 0,
				opens = 0;
			const snippet = (text) => ({
				kind: "text",
				text,
				offset: text === "second" ? 12 : 0,
				ranges: [],
			});
			const source = {
				pending: false,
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
				details: async () => [snippet("first"), snippet("second")],
				modelState: readyModels("blink"),
				async semantic() {
					calls++;
					if (calls === 2) {
						throw new Error("temporary failure");
					}
					if (calls === 4) {
						return [];
					}
					return fixture.notes.map(({ id }) => ({
						path: id,
						stamp: "1",
						similarity: 0.6,
					}));
				},
				async semanticDetails(query, { path }) {
					reads++;
					return {
						...snippet(path === "A/one.md" ? "second" : "other"),
						semantic: true,
					};
				},
			};
			const renderer = new GraphRenderer(
				container,
				{
					open() {
						opens++;
					},
					searchSource: source,
				},
				(...args) => t(...args),
			);
			try {
				await renderer.setData(fixture);
				const input = container.querySelector(".gg-search");
				const grid = container.querySelector(".gg-search-results");
				const frame = () => new Promise(requestAnimationFrame);
				const waitForReply = async (count) => {
					const start = performance.now();
					while (
						calls < count ||
						grid.getAttribute("aria-busy") === "true"
					) {
						assert(
							performance.now() - start < 5000,
							"missing semantic response",
						);
						await frame();
					}
				};
				setSearchInput(input, "needle", { focus: true });
				await waitForReply(1);
				grid.querySelector(".gg-search-more").click();
				pressKey(input, "ArrowDown");
				for (const language of ["ru", "en"]) {
					t = getTranslator(language, language);
					renderer.localize();
					await frame();
					const captions = [
						...grid.querySelectorAll(".gg-search-source"),
					];
					assert(
						captions.length === 2 &&
							captions.every(
								(caption) =>
									caption.textContent === t("aiByMeaning") &&
									caption
										.closest("button")
										.title.includes(t("aiByMeaning")),
							) &&
							grid.querySelector(
								'.gg-search-fragment[aria-selected="true"]',
							) &&
							calls === 1 &&
							reads === 2,
						"merged or standalone reason became stale, selection changed or the model ran again",
					);
				}
				pressKey(input, "ArrowDown");
				pressKey(input, "Enter");
				const link = document.activeElement;
				assert(
					link.closest("[data-note]")?.dataset.note === "A/B/two.md",
					"wrong semantic target",
				);
				notify();
				await waitForReply(2);
				assert(
					document.activeElement === link && opens === 1,
					"failed search changed focus",
				);
				notify();
				await waitForReply(3);
				assert(
					document.activeElement === link && opens === 1,
					"retry reopened a result",
				);
				notify();
				await waitForReply(4);
				assert(
					document.activeElement === input && opens === 1,
					"successful empty response retained a missing target",
				);
			} finally {
				renderer.dispose();
				container.remove();
			}
		},
	);
	await checkGraph(
		"a new folder at a reused path loses the old reveal and keyboard target",
		async ({ host, graph, opened }) => {
			const link = host.querySelector(
				'[data-note="A/one.md"] .gg-note-link',
			);
			link.focus({ focusVisible: true });
			graph.capturePanReveal()([
				{ kind: "file", path: "A/one.md" },
				{ kind: "file", path: "A/B/two.md" },
			]);
			await graph.setSnapshot(
				normalizeGraphData({
					...fixture,
					notes: [...fixture.notes, note("extra.md")],
				}),
				undefined,
				[{ target: { kind: "folder", path: "A" } }],
			);
			pressKey(document.activeElement, "Enter");
			assert(
				!opened.count && !host.querySelector(".gg-note.is-active"),
				"the new subtree inherited a reveal or focus",
			);
		},
	);
	await checkGraph(
		"replacing one revealed file preserves its peers",
		async ({ host, graph }) => {
			const snapshot = normalizeGraphData(fixture);
			await graph.setSnapshot(snapshot);
			graph.capturePanReveal()(
				snapshot.notes.map(({ id }) => ({ kind: "file", path: id })),
			);
			assert(
				host.querySelectorAll(".gg-note.is-active").length === 2,
				"expected two highlights",
			);
			await graph.setSnapshot(snapshot, undefined, [
				{ target: { kind: "file", path: "A/one.md" } },
			]);
			assert(
				!host.querySelector('[data-note="A/one.md"].is-active') &&
					host.querySelector('[data-note="A/B/two.md"].is-active'),
				"partial replacement lost the group or kept a stale file",
			);
		},
	);
	await checkGraph(
		"an unchanged snapshot cannot give a replacement file the old focus",
		async ({ host, graph, opened }) => {
			const snapshot = normalizeGraphData(fixture);
			await graph.setSnapshot(snapshot);
			const card = host.querySelector('[data-note="A/one.md"]');
			const link = card.querySelector(".gg-note-link");
			link.focus({ focusVisible: true });
			card.querySelector(".gg-note-pin").click();
			await graph.setSnapshot(snapshot, undefined, [
				{ target: { kind: "file", path: "A/one.md" } },
			]);
			pressKey(document.activeElement, "Enter");
			assert(
				!opened.count &&
					document.activeElement ===
						host.querySelector(".gg-canvas") &&
					!card.matches(".is-active,.is-pinned"),
				"replacement inherited keyboard activation",
			);
		},
	);

	await checkGraph(
		"an unconfirmed search row loses selection when the file is replaced",
		async ({ host, graph, opened }) => {
			const snapshot = normalizeGraphData(fixture);
			await graph.setSnapshot(snapshot);
			const input = host.querySelector(".gg-search");
			setSearchInput(input, "one.md", { focus: true });
			pressKey(input, "ArrowDown");
			assert(
				input.hasAttribute("aria-activedescendant"),
				"no selected row",
			);
			await graph.setSnapshot(snapshot, undefined, [
				{ target: { kind: "file", path: "A/one.md" } },
			]);
			pressKey(input, "Enter");
			assert(
				!opened.count &&
					!input.hasAttribute("aria-activedescendant") &&
					!host.querySelector(".is-search-focused"),
				"reused path inherited selected row",
			);
		},
	);
	await checkGraph(
		"a stale link cannot activate its replacement while layout is still pending",
		async ({ host, graph, opened }) => {
			const link = host.querySelector(
				'[data-note="A/one.md"] .gg-note-link',
			);
			link.focus({ focusVisible: true });
			const updating = graph.setSnapshot(
				normalizeGraphData({
					...fixture,
					notes: [...fixture.notes, note("extra.md")],
				}),
				undefined,
				[{ target: { kind: "file", path: "A/one.md" } }],
			);
			pressKey(document.activeElement, "Enter");
			link.dispatchEvent(new MouseEvent("click", { bubbles: true }));
			await updating;
			assert(
				!opened.count &&
					document.activeElement === host.querySelector(".gg-canvas"),
				"an outdated link activated the new file",
			);
		},
	);
	await checkGraph(
		"a replacement cannot receive a creation reveal queued during layout",
		async ({ host, graph }) => {
			const snapshot = normalizeGraphData({
				...fixture,
				notes: [...fixture.notes, note("added.md")],
			});
			const target = { kind: "file", path: "added.md" };
			const updating = graph.setSnapshot(snapshot);
			graph.captureCreationReveal()(target);
			await graph.setSnapshot(snapshot, undefined, [{ target }]);
			await updating;
			assert(
				host.querySelector('[data-note="added.md"]') &&
					!host.querySelector(".gg-note.is-active"),
				"replacement inherited queued reveal",
			);
		},
	);
	await checkGraph(
		"a reused path cancels an outstanding open even if the snapshot is identical",
		async ({ host, graph, opened }) => {
			const snapshot = normalizeGraphData(fixture);
			await graph.setSnapshot(snapshot);
			host.querySelector(
				'.gg-density-panel [data-display-mode="folded"]',
			).click();
			await settle(host);
			const input = host.querySelector(".gg-search");
			setSearchInput(input, "one.md", { focus: true });
			pressKey(input, "Enter");
			await graph.setSnapshot(snapshot, undefined, [
				{ target: { kind: "file", path: "A/one.md" } },
			]);
			await settle(host);
			assert(
				document.activeElement === input && !opened.count,
				"opened a different object at the reused path",
			);
			pressKey(input, "Enter");
			await settle(host);
			assert(!opened.count, "opened replacement on implicit Enter");
		},
	);
	await checkGraph(
		"a new document cancels a search reveal awaiting layout",
		async ({ host, graph, opened }) => {
			const input = host.querySelector(".gg-search");
			host.querySelector(
				'.gg-density-panel [data-display-mode="folded"]',
			).click();
			await settle(host);
			const frame = document.body.appendChild(
				document.createElement("iframe"),
			);
			const parent = host.parentElement;
			try {
				setSearchInput(input, "one.md", { focus: true });
				pressKey(input, "Enter");
				assert(
					host
						.querySelector(".gg-canvas")
						.getAttribute("aria-busy") === "true",
					"reveal must be pending",
				);
				frame.contentDocument.body.append(host);
				graph.resize();
				host.querySelector(".gg-settings-toggle").dispatchEvent(
					new PointerEvent("pointerdown", {
						button: 2,
						bubbles: true,
					}),
				);
				await settle(host);
				assert(!opened.count, "old reveal opened in the new document");
			} finally {
				parent.append(host);
				frame.remove();
			}
		},
	);

	await checkGraph(
		"bulk Hide folds every folder, retains root cards, and restores hidden pins",
		async ({ host }) => {
			const folder = (path) =>
				host.querySelector(`[data-folder="${path}"]`);
			const card = (path) => host.querySelector(`[data-note="${path}"]`);
			const mode = (group, value) =>
				group.querySelector(`button[data-display-mode="${value}"]`);
			const toolbar = host.querySelector(".gg-density-panel");
			const file = "Atlas/Deep/target.md";
			card(file).querySelector(".gg-note-pin").click();

			mode(toolbar, "compact").click();
			await settle(host);
			const root = card("root.md");
			const rootShape = root
				.querySelector(".gg-note-card")
				.getAttribute("height");

			card(file).querySelector(".gg-note-link").focus();
			mode(toolbar, "folded").click();
			await settle(host);
			assert(
				root === card("root.md") &&
					root
						.querySelector(".gg-note-card")
						.getAttribute("height") === rootShape,
				"bulk Hide changed or replaced the root card",
			);
			assert(
				!folder("Atlas/Deep") &&
					!card(file) &&
					!host.querySelector(".gg-edge"),
				"folded descendants or their links remained on the canvas",
			);
			const fitPins = host.querySelector(".gg-fit-pins");
			const clearPins = host.querySelector(".gg-clear-pins");
			assert(
				fitPins.hidden &&
					clearPins.getAttribute("aria-disabled") === "false" &&
					!pressKey(host.querySelector(".gg-canvas"), "@", {
						shiftKey: true,
						code: "Digit2",
					}),
				"a hidden pin kept Fit available or disabled Clear",
			);
			assert(
				document.activeElement.closest("[data-folder]") ===
					folder("Atlas"),
				"folding did not return focus to the visible ancestor",
			);

			mode(folder("Atlas"), "full").click();
			await settle(host);
			assert(
				mode(folder("Atlas/Deep"), "folded").getAttribute(
					"aria-pressed",
				) === "true" && !card(file),
				"opening the parent also unfolded its child",
			);
			assert(
				[...toolbar.querySelectorAll("button")].every(
					(button) => button.getAttribute("aria-pressed") === "false",
				),
				"mixed graph modes selected a bulk action",
			);

			mode(toolbar, "full").click();
			await settle(host);
			assert(
				card(file).querySelector(".gg-note-pin").checked &&
					host.querySelector(".gg-edge") &&
					!fitPins.hidden,
				"unfolding failed to restore the pin, link or Fit action",
			);
			mode(toolbar, "folded").click();
			await settle(host);
			assert(
				pressKey(host.querySelector(".gg-canvas"), "Backspace", {
					shiftKey: true,
				}) && clearPins.getAttribute("aria-disabled") === "true",
				"the Clear shortcut could not remove a hidden pin",
			);
			mode(toolbar, "full").click();
			await settle(host);
			assert(
				!card(file).querySelector(".gg-note-pin").checked,
				"a cleared hidden pin returned after unfolding",
			);
		},
		{
			folders: ["Atlas", "Atlas/Deep", "Empty"],
			notes: [note("root.md"), note("Atlas/Deep/target.md")],
			links: [{ source: "root.md", target: "Atlas/Deep/target.md" }],
		},
	);

	await checkGraph(
		"hiding an open parent cancels a search reveal inside its child",
		async ({ host }) => {
			const mode = (path, value) =>
				host.querySelector(
					`[data-folder="${path}"] [data-display-mode="${value}"]`,
				);
			const result = () =>
				host.querySelector('[data-note="A/Deep/4 target.md"]');
			const search = host.querySelector(".gg-search");
			mode("A/Deep", "folded").click();
			await settle(host);
			setSearchInput(search, "target", { focus: true });
			pressKey(search, "Enter");
			await settle(host);
			assert(
				result()?.contains(document.activeElement),
				"search did not temporarily reveal the child",
			);
			mode("A", "folded").click();
			await settle(host);
			mode("A", "full").click();
			await settle(host);
			assert(
				!result() &&
					mode("A/Deep", "folded")?.getAttribute("aria-pressed") ===
						"true",
				"opening the parent restored a stale search reveal",
			);
		},
		{
			folders: [],
			notes: [note("A/Deep/4 target.md")],
			links: [],
		},
	);

	await checkGraph(
		"search follows relevance after vault and canvas sort changes",
		async ({ graph, host }) => {
			const search = host.querySelector(".gg-search");
			const focused = () =>
				document.activeElement.closest("[data-note]")?.dataset.note;
			const hidden = "Folder/B target.md";
			const first = "A target.md";
			const added = "C target.md";
			host.querySelector(
				'[data-folder="Folder"] [data-display-mode="folded"]',
			).click();
			await settle(host);
			setSearchInput(search, "target", { focus: true });
			assert(
				pressKey(search, "Enter") && focused() === first,
				"first result",
			);
			await graph.setData({
				folders: [],
				notes: [first, added, hidden].map(note),
				links: [],
			});
			pressKey(document.activeElement, "ArrowDown");
			await settle(host);
			assert(
				focused() === added,
				"the new visible match followed a hidden one",
			);

			const layout = { layoutBalance: 0, blockSpacing: 112 };
			await graph.applyLayoutState(layout, layout, "idle", {
				fileSortOrder: "name-desc",
			});
			assert(
				focused() === added,
				"changing the sort order lost result focus",
			);
			pressKey(document.activeElement, "ArrowDown");
			await settle(host);

			assert(
				focused() === hidden,
				"canvas sorting changed the ranked list",
			);
		},
		{
			folders: [],
			notes: [note("A target.md"), note("Folder/B target.md")],
			links: [],
		},
	);

	await checkGraph(
		"search counts hidden matches, reveals one path at a time, and restores folding on Escape",
		async ({ host }) => {
			const search = host.querySelector(".gg-search");
			const folder = (path) =>
				host.querySelector(`[data-folder="${path}"]`);
			const focused = () =>
				document.activeElement.closest("[data-note]")?.dataset.note;
			const status = host.querySelector(
				'.gg-search-panel [role="status"]',
			);
			const count = getTranslator("ru", "ru")("searchMatchCount", {
				count: 3,
			});
			host.querySelector(
				'.gg-density-panel [data-display-mode="folded"]',
			).click();
			await settle(host);
			setSearchInput(search, "target", { focus: true });
			assert(
				status.textContent === count && !folder("A/Deep"),
				"search input omitted hidden results or opened folders",
			);

			assert(
				pressKey(search, "Enter") && focused() === "0 target.md",
				"the first ranked result was not focused",
			);
			assert(
				pressKey(document.activeElement, "ArrowDown"),
				"search traversal ignored a hidden result",
			);
			await settle(host);
			assert(
				focused() === "A/Deep/4 target.md" && folder("A/Deep"),
				"search did not reveal the selected nested result",
			);
			assert(
				!host.querySelector('[data-note="B/5 target.md"]') &&
					status.textContent === count,
				"search revealed an unrelated branch or changed the total count",
			);

			pressKey(document.activeElement, "ArrowDown");
			await settle(host);
			assert(
				focused() === "B/5 target.md" && !folder("A/Deep"),
				"selecting a different hidden result left the first path open",
			);

			assert(
				pressKey(document.activeElement, "Escape") &&
					document.activeElement === search,
				"Escape did not return to the search field",
			);
			await settle(host);
			assert(
				!host.querySelector('[data-note="B/5 target.md"]') &&
					status.textContent === count,
				"Escape did not restore the saved folding and keep search results",
			);

			pressKey(search, "Enter");
			pressKey(document.activeElement, "End");
			await settle(host);
			assert(
				focused() === "B/5 target.md",
				"End did not reach a hidden result",
			);
			setSearchInput(search, "missing");
			await settle(host);
			assert(
				!host.querySelector('[data-note="B/5 target.md"]'),
				"changing the query did not close the temporary path",
			);
			assert(
				status.textContent ===
					getTranslator("ru", "ru")("searchNoMatches"),
				`changing the query left an incorrect count: ${status.textContent}`,
			);
		},
		{
			folders: ["A", "A/Deep", "B"],
			notes: [
				note("0 target.md"),
				note("A/Deep/4 target.md"),
				note("B/5 target.md"),
			],
			links: [],
		},
	);

	await checkGraph(
		"search arrows follow the focused result and queue steps during a reveal",
		async ({ host }) => {
			const search = host.querySelector(".gg-search");
			const focused = () =>
				document.activeElement.closest("[data-note]")?.dataset.note;
			host.querySelector(
				'.gg-density-panel [data-display-mode="folded"]',
			).click();
			await settle(host);
			setSearchInput(search, "target", { focus: true });
			assert(
				pressKey(search, "Enter") && focused() === "1 target.md",
				"search did not start at the first visible result",
			);
			host.querySelector(
				'[data-note="2 target.md"] .gg-note-pin',
			).focus();
			assert(
				pressKey(document.activeElement, "ArrowDown") &&
					focused() === "3 target.md",
				"an arrow stepped from the old result instead of the focused pin",
			);

			const third = document.activeElement;
			assert(
				pressKey(third, "ArrowDown") &&
					host
						.querySelector(".gg-canvas")
						.getAttribute("aria-busy") === "true" &&
					pressKey(third, "ArrowDown", { repeat: true }),
				"the hidden-result step and its repeat must be handled during layout",
			);
			await settle(host);
			assert(
				focused() === "B/5 target.md" &&
					!host.querySelector('[data-note="A/4 target.md"]'),
				"a repeat rediscovered the first hidden result or left its path open",
			);
		},
		{
			folders: ["A", "B"],
			notes: [
				note("1 target.md"),
				note("2 target.md"),
				note("3 target.md"),
				note("A/4 target.md"),
				note("B/5 target.md"),
			],
			links: [],
		},
	);

	await checkGraph(
		"a visible card that cannot take focus leaves the camera and keyboard in search",
		({ host, opened }) => {
			const input = host.querySelector(".gg-search");
			const link = host.querySelector(
				'[data-note="A/one.md"] .gg-note-link',
			);
			const camera = () =>
				host.querySelector(".gg-stage").getAttribute("transform");
			const before = camera();
			link.focus = () => {};
			setSearchInput(input, "one", { focus: true });
			pressKey(input, "Enter");
			assert(
				opened.count === 1 &&
					opened.path === "A/one.md" &&
					opened.search?.cardUnavailable &&
					document.activeElement === input &&
					camera() === before &&
					host.querySelector(
						'.gg-search-result[aria-selected="true"]',
					)?.dataset.path === opened.path,
				"an unsuccessful focus changed the camera or lost the selected file",
			);
		},
	);
	await checkGraph(
		"a pending search reveal respects keyboard and pointer handoffs",
		async ({ host }) => {
			const search = host.querySelector(".gg-search");
			const settings = host.querySelector(".gg-settings-toggle");
			const canvas = host.querySelector(".gg-canvas");
			const stage = host.querySelector(".gg-stage");
			const position = () => stage.getAttribute("transform");
			const start = () => {
				setSearchInput(search, "needle", { focus: true });
				assert(
					pressKey(search, "Enter") &&
						canvas.getAttribute("aria-busy") === "true",
					"the hidden result must still be waiting for layout",
				);
			};
			host.querySelector(
				'.gg-density-panel [data-display-mode="folded"]',
			).click();
			await settle(host);

			const beforeReveal = position();
			start();
			settings.focus();
			await settle(host);
			assert(
				document.activeElement === settings &&
					position() === beforeReveal,
				"an asynchronous result stole keyboard focus or moved the camera",
			);

			setSearchInput(search, "");
			await settle(host);
			start();
			canvas.dispatchEvent(
				new PointerEvent("pointerdown", { button: 2, bubbles: true }),
			);
			await settle(host);
			assert(
				document.activeElement === search &&
					position() === beforeReveal,
				"an asynchronous result stole focus after pointer input on the canvas",
			);
		},
		{
			folders: ["A"],
			notes: [note("A/needle.md")],
			links: [],
		},
	);

	await checkGraph(
		"search waits for IME composition to finish",
		({ host }) => {
			const search = host.querySelector(".gg-search");
			const first = host.querySelector('[data-note="A/one.md"]');
			const second = host.querySelector('[data-note="A/B/two.md"]');
			const status = host.querySelector(
				'.gg-search-panel [role="status"]',
			);
			search.value = "one";
			search.dispatchEvent(new InputEvent("input"));
			assert(
				first.classList.contains("is-match"),
				"initial input was ignored",
			);
			const initialStatus = status.textContent;
			search.value = "two";
			search.dispatchEvent(
				new InputEvent("input", { isComposing: true }),
			);
			assert(
				first.classList.contains("is-match") &&
					!second.classList.contains("is-match") &&
					status.textContent === initialStatus,
				"composing input changed the results or status",
			);
			search.dispatchEvent(new CompositionEvent("compositionend"));
			assert(
				second.classList.contains("is-match") &&
					first.classList.contains("is-dim"),
				"compositionend did not apply the committed text",
			);
			search.value = "missing";
			search.dispatchEvent(new InputEvent("input"));
			assert(
				second.classList.contains("is-dim") &&
					status.textContent !== initialStatus,
				"the next input did not update the results and status",
			);
		},
	);

	await checkGraph(
		"opening files from search matches Shift+2 and empty folders fit independently",
		async ({ host, graph, opened }) => {
			await graph.setLayoutBalance(100);
			await graph.setData({
				folders: ["A", "Box", "Empty target"],
				notes: [
					note("A/A tie.md"),
					note("A/Z target.md"),
					note("Box/target tie.md"),
					note("Root.md"),
				],
				links: [],
			});
			const canvas = host.querySelector(".gg-canvas");
			const stage = host.querySelector(".gg-stage");
			const search = host.querySelector(".gg-search");
			const left = host.querySelector(
				'[data-note="A/A tie.md"] .gg-note-card',
			);
			const upper = host.querySelector(
				'[data-note="Box/target tie.md"] .gg-note-card',
			);
			const lower = host.querySelector(
				'[data-note="A/Z target.md"] .gg-note-card',
			);
			const folder = host.querySelector(
				'[data-folder="Empty target"] .gg-folder-header',
			);
			const camera = () => stage.getAttribute("transform");
			const fitted = (path) => {
				graph.setSplitFile(path);
				canvas.focus();
				assert(
					pressKey(canvas, "@", { shiftKey: true, code: "Digit2" }),
					"fixture could not fit the active file",
				);
				graph.setSplitFile();
				return camera();
			};
			const boxFit = fitted("Box/target tie.md");
			const aFit = fitted("A/A tie.md");
			const rootFit = fitted("Root.md");
			pressKey(canvas, "-");
			const scale = stage.getScreenCTM().a;
			assert(
				Math.abs(
					upper.getBoundingClientRect().top -
						left.getBoundingClientRect().top,
				) < 0.1 &&
					upper.getBoundingClientRect().left >
						left.getBoundingClientRect().left,
				"fixture needs an upper row with two matches",
			);
			assert(
				lower.getBoundingClientRect().top >
					upper.getBoundingClientRect().top,
				"fixture needs a lower match left of the upper match",
			);
			const input = (query) => {
				setSearchInput(search, query, { focus: true });
			};
			const enter = (options) => pressKey(search, "Enter", options);
			input("  TARGET TIE  ");
			const before = stage.getAttribute("transform");
			assert(
				!enter({ isComposing: true }) &&
					stage.getAttribute("transform") === before,
				"composing Enter moved the camera or was consumed",
			);
			assert(enter(), "search left a handled Enter to the host");
			assert(
				opened.path === "Box/target tie.md" && camera() === boxFit,
				"Enter did not fit the selected file's folder like Shift+2",
			);
			assert(
				search.value === "  TARGET TIE  ",
				"Enter changed the search text",
			);

			const pin = host.querySelector(
				'[data-note="Box/target tie.md"] .gg-note-pin',
			);
			pin.click();
			input("A/A tie");
			host.querySelector(
				'.gg-search-result[data-path="A/A tie.md"] button',
			).click();
			assert(
				opened.path === "A/A tie.md" &&
					camera() === aFit &&
					pin.checked,
				"clicking a result included another pin in the fit or dropped it",
			);
			input("Root.md");
			enter();
			assert(
				opened.path === "Root.md" && camera() === rootFit,
				"search did not fit the root card like Shift+2",
			);
			input("Empty target");
			enter();
			const empty = host
				.querySelector('[data-folder-frame="Empty target"]')
				.getBoundingClientRect();
			const viewport = canvas.getBoundingClientRect();
			assert(
				stage.getScreenCTM().a > scale &&
					empty.width > viewport.width * 0.75 &&
					empty.left >= viewport.left &&
					empty.right <= viewport.right &&
					document.activeElement ===
						folder.querySelector(".gg-folder-label") &&
					opened.path === "Root.md",
				"Enter did not enlarge the empty folder, missed its name or opened a file",
			);

			for (const query of ["", "no matches"]) {
				input(query);
				const centeredCamera = stage.getAttribute("transform");
				assert(!enter(), "search consumed Enter without a match");
				assert(
					stage.getAttribute("transform") === centeredCamera,
					"Enter without a match moved the camera",
				);
			}
		},
	);

	await checkGraph(
		"folder results fit the expanded branch alone, focus its name and restore the original camera",
		async ({ host, graph, opened }) => {
			const input = host.querySelector(".gg-search");
			const stage = host.querySelector(".gg-stage");
			const canvas = host.querySelector(".gg-canvas");
			const path = "Studio/Workshop";
			const label = () =>
				host.querySelector(`[data-folder="${path}"] .gg-folder-label`);
			const frame = (id) =>
				host
					.querySelector(`[data-folder-frame="${id}"]`)
					.getBoundingClientRect();
			const type = (value) =>
				setSearchInput(input, value, { focus: true });
			const zoom = () => stage.getScreenCTM().a;
			for (let i = 0; i < 12 && zoom() < 0.8; i++) {
				pressKey(canvas, "+");
			}
			const scale = zoom();
			const view = canvas.getBoundingClientRect();
			const top = host
				.querySelector(".gg-search-panel")
				.getBoundingClientRect().bottom;
			const checkFolder = () => {
				const box = frame(path);
				assert(
					document.activeElement === label() &&
						!opened.path &&
						!stage.querySelector(".is-search-focused"),
					"folder selection focused an action, kept a preview or opened a file",
				);
				assert(
					zoom() > scale &&
						box.top >= top &&
						box.bottom <= view.bottom &&
						box.left >= view.left &&
						box.right <= view.right &&
						box.height > (view.bottom - top) * 0.84,
					"the expanded folder was not fitted to the available height",
				);
			};
			const unrelatedPin = host.querySelector(
				'[data-folder="Tall"] .gg-folder-pin',
			);
			unrelatedPin.click();
			type("Workshop");
			const beforePreview = stage.getAttribute("transform");
			pressKey(input, "ArrowDown");
			assert(
				stage.getAttribute("transform") === beforePreview,
				"previewing a row changed zoom before selection",
			);
			host.querySelector(
				`.gg-search-result[data-path="${path}"] button`,
			).click();
			checkFolder();
			assert(unrelatedPin.checked, "search removed an unrelated pin");
			await graph.setLayoutBalance(60);
			assert(
				document.activeElement === label(),
				"layout refresh shifted search focus to a display control",
			);
			pressKey(label(), "Escape");
			assert(
				document.activeElement === input,
				"Escape lost the folder's search context",
			);
			type("");
			host.querySelector(
				`[data-folder="${path}"] [data-display-mode="folded"]`,
			).click();
			await settle(host);
			host.querySelector(
				'[data-folder="Studio"] [data-display-mode="folded"]',
			).click();
			await settle(host);
			const original = stage.getAttribute("transform");
			type("Workshop");
			pressKey(input, "ArrowDown");
			pressKey(input, "Enter");
			await settle(host);
			checkFolder();
			const workshopFit = stage.getAttribute("transform");
			assert(
				host.querySelector('[data-note="Studio/Workshop/6.md"]'),
				"the target folder remained folded",
			);
			pressKey(label(), "Escape");
			await settle(host);
			assert(
				!label() && document.activeElement === input,
				"leaving search did not restore the folded ancestor",
			);
			pressKey(input, "Escape");
			pressKey(input, "Escape");
			assert(
				stage.getAttribute("transform") === original,
				"clearing folder search lost the original camera",
			);
			type("Tall");
			pressKey(input, "Enter");
			const tall = frame("Tall");
			assert(
				tall.height > (view.bottom - top) * 0.85 &&
					tall.top >= top &&
					tall.bottom <= view.bottom &&
					zoom() < scale,
				"the oversized folder was not zoomed out to show its last row",
			);
			const file = "Studio/Workshop/6.md";
			type(file);
			host.querySelector(
				`.gg-search-result[data-path="${file}"] button`,
			).click();
			await settle(host);
			assert(
				opened.path === file &&
					stage.getAttribute("transform") === workshopFit &&
					unrelatedPin.checked,
				"opening a hidden file did not fit its immediate folder after reveal",
			);
		},
		{
			folders: ["Studio", "Studio/Workshop", "Tall"],
			notes: [
				...Array.from({ length: 7 }, (_, i) =>
					note(`Studio/Workshop/${i}.md`),
				),
				...Array.from({ length: 24 }, (_, i) => note(`Tall/${i}.md`)),
			],
			links: [],
		},
	);

	await checkGraph(
		"Escape clears search and restores the camera before the first result",
		({ host }) => {
			const search = host.querySelector(".gg-search");
			const canvas = host.querySelector(".gg-canvas");
			const stage = host.querySelector(".gg-stage");
			const pin = host.querySelector(
				'[data-note="A/B/two.md"] .gg-note-pin',
			);
			const camera = () => stage.getAttribute("transform");
			const type = (value) =>
				setSearchInput(search, value, { focus: true });
			const press = (key, options) => pressKey(search, key, options);
			const pan = (key) =>
				canvas.dispatchEvent(new KeyboardEvent("keydown", { key }));

			pin.click();

			pan("+");
			pan("ArrowRight");
			const original = camera();
			type("one");
			press("Enter");
			const firstResult = camera();
			type("two");
			press("Enter");
			const secondResult = camera();
			assert(
				firstResult !== original &&
					secondResult !== firstResult &&
					host.querySelector(".gg-note.is-match"),
				"fixture must navigate to two distinct search results",
			);
			assert(
				!press("Escape", { isComposing: true }) &&
					search.value === "two" &&
					camera() === secondResult,
				"composing Escape cleared the input or changed the camera",
			);
			pan("+");
			assert(
				pressKey(document.activeElement, "Escape") &&
					document.activeElement === search &&
					search.value === "two",
				"Escape did not return from the focused result to the search",
			);
			assert(
				press("Escape") && search.value === "two" && press("Escape"),
				"Escape did not close and then clear search",
			);
			assert(
				camera() === original,
				"Escape did not restore the original position and zoom",
			);
			assert(
				search.value === "" &&
					document.activeElement === search &&
					!host.querySelector(
						".is-match, .is-dim, .has-search-query",
					) &&
					pin.checked &&
					pin.closest(".gg-note").classList.contains("is-active"),
				"Escape left search highlighting or changed focus, pins or scope",
			);
			assert(!press("Escape"), "empty search consumed Escape");

			type("one");
			press("Enter");
			type("");
			const centered = camera();
			assert(
				camera() === original,
				"clearing did not restore the camera",
			);
			type("two");
			assert(
				press("Escape") &&
					press("Escape") &&
					search.value === "" &&
					camera() === centered,
				"Escape without a new jump restored a stale camera",
			);
		},
	);

	await checkGraph(
		"focusing search reveals it when settings cover the toolbar",
		({ host, graph }) => {
			const search = host.querySelector(".gg-search");
			const settings = host.querySelector(".gg-settings-toggle");
			settings.click();
			assert(
				graph.focusSearch() && document.activeElement === search,
				"search did not receive focus",
			);
			assert(
				settings.getAttribute("aria-expanded") === "true",
				"visible search unnecessarily closed settings",
			);
			host.style.cssText = "width:500px;height:240px";
			settings.focus();
			assert(
				getComputedStyle(search).visibility === "hidden",
				"fixture needs an obscured search field",
			);
			assert(
				graph.focusSearch() && document.activeElement === search,
				"obscured search did not receive focus",
			);
			assert(
				settings.getAttribute("aria-expanded") === "false",
				"settings still cover the search field",
			);
		},
	);

	await checkGraph(
		"leaving a mouse-focused card clears its neighborhood while retaining DOM focus",
		({ host }) => {
			const card = host.querySelector('[data-note="A/one.md"]');
			const link = card.querySelector(".gg-note-link");
			const edge = host.querySelector(".gg-edge");
			const canvas = host.querySelector(".gg-canvas");

			link.dispatchEvent(
				new PointerEvent("pointerover", { bubbles: true }),
			);
			link.focus({ preventScroll: true, focusVisible: false });
			assert(
				document.activeElement === link &&
					!link.matches(":focus-visible"),
				"the card needs DOM focus without visible focus",
			);
			assert(
				card.classList.contains("is-active") &&
					edge.classList.contains("is-active"),
				"hover did not highlight the card and its link",
			);
			link.dispatchEvent(
				new PointerEvent("pointerout", {
					bubbles: true,
					relatedTarget: canvas,
				}),
			);
			assert(
				document.activeElement === link,
				"hover exit moved DOM focus",
			);
			assert(
				!card.classList.contains("is-active") &&
					!edge.classList.contains("is-active"),
				"mouse focus kept the card or link highlighted after hover exit",
			);
		},
	);

	await check(
		"reduced motion moves focus between matches without a search fade",
		async () => {
			const media = window.matchMedia;
			window.matchMedia = (query) =>
				media.call(
					window,
					query === "(prefers-reduced-motion: no-preference)"
						? "not all"
						: query,
				);
			try {
				await withGraph(
					({ host, opened }) => {
						const input = host.querySelector(".gg-search");
						setSearchInput(input, "needle", { focus: true });
						assert(
							!host
								.querySelector('[data-note="Other.md"]')
								.getAnimations().length,
							"the non-match started a fade despite reduced motion",
						);
						pressKey(input, "Enter");
						pressKey(document.activeElement, "End");
						assert(
							document.activeElement.closest("[data-note]")
								?.dataset.note === "B/needle.md" &&
								opened.count === 1 &&
								opened.path === "A/needle.md",
							"reduced motion lost focus or reopened a file",
						);
					},
					{
						notes: ["A/needle.md", "B/needle.md", "Other.md"].map(
							note,
						),
						folders: [],
						links: [],
					},
				);
			} finally {
				window.matchMedia = media;
			}
		},
	);
	await checkGraph(
		"query fades a pinned neighbor and link, and reverses from the current opacity",
		async ({ host }) => {
			const stage = host.querySelector(".gg-stage");
			const [pinned, neighbor] = host.querySelectorAll(".gg-note");
			const edge = host.querySelector(".gg-edge");
			const search = host.querySelector(".gg-search");
			const motion = matchMedia(
				"(prefers-reduced-motion: no-preference)",
			).matches;
			const opacity = (element) =>
				Number(getComputedStyle(element).opacity) *
				Number(getComputedStyle(element.parentElement).opacity);
			const query = (value) => setSearchInput(search, value);
			const frame = () => new Promise(requestAnimationFrame);
			const neighborFade = () =>
				stage
					.getAnimations({ subtree: true })
					.find(
						({ effect }) =>
							effect.target === neighbor &&
							effect
								.getKeyframes()
								.some(({ opacity }) => opacity !== undefined),
					);
			const settleAnimations = async () => {
				await Promise.all(
					stage
						.getAnimations({ subtree: true })
						.map(({ finished }) => finished),
				);
				await frame();
			};
			const pin = pinned.querySelector(".gg-note-pin");
			pin.click();
			await frame();
			await settleAnimations();
			query("one.md");
			if (motion) {
				const fade = neighborFade();
				assert(fade, "search skipped the neighbor's fade");
				fade.pause();
				fade.currentTime = 90;
				const intermediate = opacity(neighbor);
				assert(
					intermediate > 0.2 && intermediate < 1,
					"neighbor skipped intermediate opacity",
				);
				query("");
				assert(
					Math.abs(opacity(neighbor) - intermediate) < 0.02,
					"reversing search jumped to an endpoint",
				);
				await settleAnimations();
				assert(
					opacity(neighbor) === 1,
					"clearing search left the neighbor dim",
				);
				query("one.md");
				assert(
					opacity(edge) > 0.12,
					"search dimmed the highlighted edge immediately",
				);
			}
			await settleAnimations();
			assert(
				opacity(neighbor) === 0.2 && opacity(edge) === 0.12,
				"search did not dim the neighbor and its edge",
			);
			query("two.md");
			await settleAnimations();
			query("one.md");
			assert(
				motion ? neighborFade() : opacity(neighbor) === 0.2,
				"changing the query did not dim the neighbor",
			);
			const link = neighbor.querySelector(".gg-note-link");
			link.focus({ preventScroll: true, focusVisible: true });
			await settleAnimations();
			assert(
				document.activeElement === link && opacity(neighbor) === 1,
				"visible focus did not keep the neighbor bright",
			);
			query("");
			if (motion) {
				assert(
					opacity(edge) < 1,
					"clearing search brightened the edge immediately",
				);
			}
			await settleAnimations();
			assert(opacity(edge) === 1, "clearing search left the edge dim");
		},
	);

	await checkGraph(
		"moving between cards preserves search and restores keyboard focus after hover",
		async ({ graph, host }) => {
			const ids = ["A.md", "B.md", "C.md", "D.pdf"];
			await graph.setData({
				folders: [],
				notes: ids.map(note),
				links: [{ source: "B.md", target: "C.md" }],
			});
			assert(
				!host.querySelector(".gg-folder"),
				"root files acquired a synthetic folder",
			);
			const [a, b, c, d] = ids.map((id) =>
				host.querySelector('[data-note="' + id + '"]'),
			);
			const search = host.querySelector(".gg-search");
			setSearchInput(search, ".md");
			const link = c.querySelector(".gg-note-link");
			link.focus({ preventScroll: true, focusVisible: true });
			a.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
			a.dispatchEvent(
				new PointerEvent("pointerout", {
					bubbles: true,
					relatedTarget: b,
				}),
			);
			b.dispatchEvent(
				new PointerEvent("pointerover", {
					bubbles: true,
					relatedTarget: a,
				}),
			);
			assert(
				b.classList.contains("is-active") &&
					c.classList.contains("is-related") &&
					!a.classList.contains("is-related"),
				"old neighborhood survived pointer transfer",
			);
			assert(
				a.classList.contains("is-match") &&
					!d.classList.contains("is-match"),
				"hover replaced search matches",
			);
			await Promise.all(
				host
					.querySelector(".gg-stage")
					.getAnimations({ subtree: true })
					.map((animation) => animation.finished),
			);
			const opacity = (card) =>
				Number(getComputedStyle(card).opacity) *
				Number(getComputedStyle(card.parentElement).opacity);
			assert(
				opacity(a) < opacity(b) && opacity(d) < opacity(c),
				"cards outside the active neighborhood should be visibly dimmed",
			);
			b.dispatchEvent(new PointerEvent("pointerout", { bubbles: true }));
			assert(
				c.classList.contains("is-active") &&
					document.activeElement === link,
				"hover exit lost keyboard focus",
			);
		},
	);

	await check(
		"unified search matches paths without moving or hiding objects",
		async () => {
			const container = document.createElement("div");
			container.style.cssText = "width:1000px;height:600px";
			document.body.append(container);
			const renderer = new GraphRenderer(
				container,
				{ open() {} },
				getTranslator("ru", "ru"),
			);
			try {
				const data = {
					folders: ["Проекты/Архив", "Other/Архив", "Empty"],
					notes: [
						note("Проекты/План.MD"),
						note("Проекты/Архив/Схема.png"),
						note("Проекты/README"),
						note("Other/Архив/План.md"),
					],
					links: [],
				};
				await renderer.setData(data);
				const search = container.querySelector(".gg-search");
				const stage = container.querySelector(".gg-stage");
				const file = container.querySelector(
					'[data-note="Проекты/Архив/Схема.png"] .gg-note-card',
				);
				const imageStroke = getComputedStyle(file).stroke;
				const elements = [
					...container.querySelectorAll(".gg-note, .gg-folder"),
				];
				const positions = elements
					.map((element) => element.getAttribute("transform"))
					.join("|");
				const camera = stage.getAttribute("transform");
				const matched = (selector) =>
					[...container.querySelectorAll(`${selector}.is-match`)]
						.map(
							(element) =>
								element.getAttribute("data-note") ??
								element.getAttribute("data-folder"),
						)
						.sort()
						.join("|");
				setSearchInput(search, "  ПРОЕКТЫ  ");
				assert(
					matched(".gg-folder") === "Проекты|Проекты/Архив",
					"folder paths did not match",
				);
				assert(
					container.querySelectorAll(".gg-note.is-match").length ===
						3,
					"all scope missed files",
				);
				const frame = container.querySelector(
					'[data-folder-frame="Проекты"]',
				);
				const label = container.querySelector(
					'[data-folder="Проекты"] .gg-folder-label',
				);
				const normalText = getComputedStyle(
					container.querySelector(".gg-root"),
				).color;
				const nested = container.querySelector(
					'[data-folder-frame="Проекты/Архив"]',
				);
				const normalFill = getComputedStyle(frame).fill;
				assert(
					!stage.querySelector(".is-search-focused") &&
						getComputedStyle(frame).stroke === "none" &&
						getComputedStyle(nested).stroke === "none" &&
						getComputedStyle(nested).fill === normalFill,
					"typing marked a folder or nested match green",
				);
				pressKey(search, "ArrowDown");
				const focusedFill = getComputedStyle(frame).fill;
				assert(
					focusedFill !== normalFill &&
						getComputedStyle(nested).fill === normalFill &&
						getComputedStyle(frame).stroke === "none",
					"keyboard selection should tint only the focused folder",
				);
				assert(
					getComputedStyle(label).color === normalText,
					"matched folder label lost its normal text color",
				);
				renderer.setColorOverrides({
					light: {},
					dark: { folder: "#f97316" },
				});
				assert(
					getComputedStyle(frame).fill === focusedFill &&
						getComputedStyle(frame).stroke === "none",
					"folder color overrode match",
				);
				assert(
					matched(".gg-note").includes("Проекты/README"),
					"missed extensionless files",
				);
				assert(
					getComputedStyle(file).stroke === imageStroke,
					"image lost its type color during search",
				);
				setSearchInput(search, "missing");
				assert(
					!container.querySelector(".is-match, .is-search-focused"),
					"no-result query kept matches or focus",
				);
				assert(
					container.querySelectorAll(".gg-note.is-dim").length === 4,
					"no-result cards not dimmed",
				);
				assert(
					elements.every(
						(element) =>
							element.isConnected &&
							getComputedStyle(element).display !== "none",
					),
					"search hid objects",
				);
				assert(
					elements
						.map((element) => element.getAttribute("transform"))
						.join("|") === positions &&
						stage.getAttribute("transform") === camera,
					"search changed geometry or camera",
				);
				setSearchInput(search, "Empty");

				assert(
					matched(".gg-folder") === "Empty",
					"empty folder did not match",
				);
				setSearchInput(search, "Other/Архив");
				assert(
					matched(".gg-folder") === "Other/Архив",
					"duplicate folder names were conflated",
				);
				search.focus();
				await renderer.setData({
					...data,
					notes: [...data.notes, note("Other/Архив/New.md")],
				});
				assert(
					document.activeElement === search &&
						search.value === "Other/Архив",
					"refresh lost search state or focus",
				);
				assert(
					matched(".gg-folder") === "Other/Архив",
					"refresh lost folder match",
				);
				setSearchInput(search, "md проекты/");
				assert(
					matched(".gg-note").includes("Проекты/План.MD"),
					"combined name and path not found",
				);
				setSearchInput(search, " ");
				assert(
					!container.querySelector(".is-match, .is-dim"),
					"empty query filters graph",
				);
				assert(
					getComputedStyle(frame).stroke === "none" &&
						getComputedStyle(label).color === normalText,
					"clearing query did not restore folder color",
				);
				container.style.width = "280px";
				renderer.resize();

				const toolbar = container.querySelector(".gg-view-buttons");
				const quickActionsPanel = container.querySelector(
					".gg-quick-actions-panel",
				);
				const field = search.getBoundingClientRect();
				assert(
					toolbar.scrollWidth <= toolbar.clientWidth &&
						field.width > 200 &&
						field.top >=
							quickActionsPanel.getBoundingClientRect().bottom,
					"narrow search must wrap below the graph buttons",
				);
			} finally {
				renderer.dispose();
				container.remove();
			}
		},
	);

	await checkGraph(
		"equivalent graph data preserves the scene, camera, search and note focus",
		async ({ host, graph }) => {
			const card = host.querySelector('[data-note="A/one.md"]');
			const search = host.querySelector(".gg-search");
			setSearchInput(search, "one");
			[...host.querySelectorAll("button")]
				.find((button) => button.textContent === "+")
				.click();
			const link = card.querySelector(".gg-note-link");
			link.focus();
			const stage = host.querySelector(".gg-stage");
			const camera = stage.getAttribute("transform");
			const mutations = await sceneChanges(stage, () =>
				graph.setData({
					folders: ["Empty", "A", "A/B", "A/B"],
					notes: [
						{
							...fixture.notes[0],
							label: "Old title",
							folder: "Outdated",
						},
						...fixture.notes.toReversed(),
					],
					links: [
						{ source: "missing.md", target: "A/one.md" },
						{ source: "A/one.md", target: "A/one.md" },
						...fixture.links,
						...fixture.links,
					],
				}),
			);
			assert(mutations.length === 0, "equivalent data mutates the scene");
			assert(stage.getAttribute("transform") === camera, "camera reset");
			assert(
				search.value === "one" && card.classList.contains("is-match"),
				"search lost",
			);
			assert(document.activeElement === link, "note focus lost");
		},
	);

	await check(
		"Obsidian helpers create controls in the destination document after adoption",
		async () => {
			const frame = document.createElement("iframe");
			const container = document.createElement("div");
			document.body.append(frame, container);
			const destination = frame.contentWindow;
			for (const host of [window, destination]) {
				host.Node.prototype.createEl = function (tag, options) {
					const element = host.document.createElement(tag);
					element.className = options?.cls ?? "";
					return this.appendChild(element);
				};
			}
			let graph;
			try {
				graph = new GraphRenderer(
					container,
					{ open() {} },
					getTranslator("en", "en"),
				);
				await graph.setData(fixture);
				destination.document.body.append(container);
				await graph.setData({
					...fixture,
					notes: [...fixture.notes, note("Empty/New.md")],
				});
				const button = container.querySelector(
					'[data-folder="Empty"] button',
				);
				assert(
					button instanceof destination.HTMLButtonElement,
					"new folder control was created in the source window",
				);
			} finally {
				graph?.dispose();
				for (const host of [window, destination]) {
					delete host.Node.prototype.createEl;
				}
				container.remove();
				frame.remove();
			}
		},
	);

	await check(
		"graph updates use the destination document after iframe adoption",
		async () => {
			const container = document.createElement("div");
			const frame = document.createElement("iframe");
			container.style.height = "600px";
			frame.style.cssText = "width:1000px;height:620px";
			document.body.append(container, frame);
			const destinationWindow = frame.contentWindow;
			const errors = [];
			const captureError = (event) => {
				errors.push(event.message);
				event.preventDefault();
			};
			destinationWindow.addEventListener("error", captureError);
			const moved = new GraphRenderer(
				container,
				{ open() {} },
				getTranslator("en", "en"),
			);
			try {
				await moved.setData(fixture);
				const destination = frame.contentDocument;
				const styles = destination.createElement("link");
				styles.rel = "stylesheet";
				styles.href = document.querySelector(
					'link[rel="stylesheet"]',
				).href;
				await new Promise((resolve, reject) => {
					styles.onload = resolve;
					styles.onerror = reject;
					destination.head.append(styles);
				});
				moved.setColorOverrides({
					light: { markdown: "#113355" },
					dark: { markdown: "#aa8844" },
				});
				destination.body.classList.add("theme-light");
				destination.body.append(destination.adoptNode(container));
				assert(
					destinationWindow.getComputedStyle(
						container.querySelector(".gg-note-card"),
					).stroke === "rgb(17, 51, 85)",
					"the graph displayed its old colors immediately after adoption",
				);
				container.querySelector(".gg-settings-toggle").click();
				moved.refreshPalette();
				const theme = container.querySelector(".gg-palette-theme");
				const swatch = container.querySelector(
					'[data-file-color="markdown"]',
				);
				assert(
					theme.textContent === "Light theme" &&
						swatch.value === "#113355",
					"the palette kept the source window theme",
				);
				destination.body.classList.replace("theme-light", "theme-dark");
				await Promise.resolve();
				assert(
					theme.textContent === "Dark theme" &&
						swatch.value === "#aa8844",
					"palette did not follow the popout's delayed theme change",
				);
				container.querySelector(".gg-settings-toggle").click();
				const canvas = container.querySelector(".gg-canvas");
				const card = container.querySelector('[data-note="A/one.md"]');
				const link = card.querySelector(".gg-note-link");
				link.focus();
				assert(
					destination.activeElement === link,
					"cannot focus the adopted card",
				);

				await moved.setData({
					...fixture,
					folders: [...fixture.folders, "Added"],
				});
				assert(
					destination.activeElement === link,
					"surviving card lost focus",
				);
				const renamed = note("A/renamed.md");
				await moved.setData({
					...fixture,
					notes: [renamed, fixture.notes[1]],
					links: [
						{ source: renamed.id, target: fixture.notes[1].id },
					],
				});
				assert(
					destination.activeElement === canvas,
					"canvas did not receive focus after rename",
				);
				assert(!card.isConnected, "old card remained after rename");

				const newCard = container.querySelector(
					'[data-note="A/renamed.md"]',
				);
				assert(
					newCard instanceof destinationWindow.SVGGElement,
					"new card is from the source window",
				);
				assert(
					newCard.querySelector(".gg-note-label") instanceof
						destinationWindow.HTMLDivElement,
					"new card label is from the source window",
				);
				newCard.dispatchEvent(
					new destinationWindow.PointerEvent("pointerover", {
						bubbles: true,
					}),
				);
				assert(
					newCard.classList.contains("is-active") &&
						container
							.querySelector('[data-note="A/B/two.md"]')
							.classList.contains("is-related"),
					"hover did not highlight the renamed card and its neighbor",
				);
				newCard.dispatchEvent(
					new destinationWindow.PointerEvent("pointerout", {
						bubbles: true,
					}),
				);
				const newLink = newCard.querySelector(".gg-note-link");
				newLink.focus();
				assert(
					destination.activeElement === newLink,
					"cannot focus the renamed card",
				);
				await moved.setData({
					...fixture,
					notes: [fixture.notes[1], note("A/replacement.md")],
					links: [],
				});
				assert(
					destination.activeElement === canvas,
					"canvas did not receive focus after deletion",
				);

				container.querySelector(".gg-settings-toggle").click();
				const search = container.querySelector(".gg-search");
				assert(
					moved.focusSearch(),
					"cannot focus search before update",
				);
				search.value = "one";
				search.dispatchEvent(new destinationWindow.Event("input"));
				await moved.setData(fixture);
				assert(
					destination.activeElement === search,
					"update stole search focus",
				);
				assert(
					container
						.querySelector('[data-note="A/one.md"]')
						.classList.contains("is-match"),
					"search did not match the restored card",
				);
				assert(
					errors.length === 0,
					`update raised a browser error: ${errors.join(", ")}`,
				);
			} finally {
				destinationWindow.removeEventListener("error", captureError);
				moved.dispose();
				container.remove();
				frame.remove();
			}
		},
	);

	await checkGraph(
		"adding, renaming and deleting an empty folder updates frames while retaining camera and cards",
		async ({ host, graph }) => {
			const card = host.querySelector('[data-note="A/one.md"]');
			const link = card.querySelector(".gg-note-link");
			link.focus();
			const camera = host
				.querySelector(".gg-stage")
				.getAttribute("transform");
			await graph.setData({
				...fixture,
				folders: [...fixture.folders, "Added"],
			});
			assert(
				host.querySelector('[data-folder="Added"]'),
				"new empty folder ignored",
			);
			await graph.setData({
				...fixture,
				folders: [...fixture.folders, "Renamed"],
			});
			assert(
				!host.querySelector('[data-folder="Added"]') &&
					host.querySelector('[data-folder="Renamed"]'),
				"renamed folder not reconciled",
			);
			await graph.setData(fixture);
			assert(
				!host.querySelector('[data-folder="Renamed"]'),
				"deleted empty folder retained",
			);
			assert(
				host.querySelector('[data-note="A/one.md"]') === card,
				"card replaced",
			);
			assert(
				document.activeElement === link,
				"focus lost during folder update",
			);
			assert(
				host.querySelector(".gg-stage").getAttribute("transform") ===
					camera,
				"camera reset during folder update",
			);
		},
	);

	await checkGraph(
		"hover, search, links and zoom leave folder and note geometry fixed",
		async ({ host, graph, opened }) => {
			const geometry = () =>
				[...host.querySelectorAll("[data-note], [data-folder]")]
					.map((element) =>
						[
							element.dataset.note ?? element.dataset.folder,
							element.getAttribute("transform"),
						].join("="),
					)
					.sort()
					.join();
			const before = geometry();
			const search = host.querySelector("input");
			setSearchInput(search, "two");
			assert(
				host.querySelectorAll(".gg-note.is-match").length === 1,
				"search broken",
			);
			const card = host.querySelector('[data-note="A/one.md"]');
			card.dispatchEvent(
				new PointerEvent("pointerover", { bubbles: true }),
			);
			assert(card.classList.contains("is-active"), "hover broken");
			await graph.setData({ ...fixture, links: [] });
			[...host.querySelectorAll("button")]
				.find((button) => button.textContent === "+")
				.click();
			assert(geometry() === before, "interaction changed layout");
			card.dispatchEvent(new MouseEvent("click", { bubbles: true }));
			assert(opened.path === "A/one.md", "note opening broken");
		},
	);

	await checkGraph(
		"file icons and type colors survive hover, focus, search and opening",
		async ({ host, graph, opened }) => {
			const cases = [
				["A/note.md", "markdown"],
				["A/settings.JSON", "json"],
				["A/note.pdf", "pdf"],
				["A/image.png", "image"],
				["A/build.local.cjs", "script"],
				["A/board.canvas", "other"],
			];
			await graph.setData({
				folders: [],
				notes: cases.map(([path]) => note(path)),
				links: [{ source: "A/note.md", target: "A/note.pdf" }],
			});
			assert(
				host.querySelectorAll(".gg-note").length === cases.length,
				"missing file cards",
			);
			assert(
				host.querySelectorAll(".gg-edge").length === 1,
				"attachment link missing",
			);
			const search = host.querySelector(".gg-search");
			const icons = new Set();
			const colors = new Set();
			const normalText = getComputedStyle(
				host.querySelector(".gg-root"),
			).color;
			for (const [path, type] of cases) {
				const card = host.querySelector(`[data-note="${path}"]`);
				const icon = card.querySelector(".gg-note-icon");
				const frame = card.querySelector(".gg-note-card");
				frame.style.transition = "none";
				assert(
					icon?.querySelector("path"),
					`${path}: missing vector icon`,
				);
				assert(
					icon.getAttribute("aria-hidden") === "true" &&
						icon.getAttribute("focusable") === "false",
					`${path}: icon is not decorative`,
				);
				assert(
					card.dataset.fileType === type,
					`${path}: wrong file type`,
				);
				icons.add(
					[...icon.querySelectorAll("path")]
						.map((p) => p.getAttribute("d"))
						.join("|"),
				);
				const color = getComputedStyle(icon).color;
				colors.add(color);
				const position = card.getAttribute("transform");
				const checkColor = () => {
					assert(
						getComputedStyle(icon).color === color,
						`${path}: wrong icon color`,
					);
					assert(
						getComputedStyle(card.querySelector(".gg-note-label"))
							.color === normalText,
						`${path}: wrong label color`,
					);
					assert(
						getComputedStyle(frame).stroke === color,
						`${path}: wrong border color`,
					);
				};
				checkColor();
				card.dispatchEvent(
					new PointerEvent("pointerover", { bubbles: true }),
				);
				assert(
					card.classList.contains("is-active"),
					`${path}: hover did not activate the card`,
				);
				checkColor();
				card.dispatchEvent(
					new PointerEvent("pointerout", { bubbles: true }),
				);
				const link = card.querySelector(".gg-note-link");
				link.focus();
				setSearchInput(search, path, { bubbles: true });
				checkColor();
				assert(
					card.getAttribute("transform") === position,
					`${path}: interaction moved file`,
				);
				link.dispatchEvent(
					new KeyboardEvent("keydown", {
						key: "Enter",
						bubbles: true,
					}),
				);
				assert(opened.path === path, `${path}: wrong file opened`);
				opened.path = "";
				icon.querySelector("path").dispatchEvent(
					new MouseEvent("click", { bubbles: true }),
				);
				assert(
					opened.path === path,
					`${path}: icon click did not open file`,
				);
				setSearchInput(search, "", { bubbles: true });
			}
			assert(
				icons.size === cases.length && colors.size === cases.length,
				"file categories have identical icons or colors",
			);
			await graph.setData({
				folders: [],
				notes: [note("A/note.md")],
				links: [],
			});
			assert(
				host.querySelectorAll(".gg-note").length === 1 &&
					host.querySelector(".gg-note").dataset.fileType ===
						"markdown",
				"removed files left stale cards",
			);
		},
	);

	await checkGraph(
		"color settings update existing cards and compact rows in place",
		async ({ host, graph }) => {
			await graph.setData({
				folders: [],
				notes: [
					note("build.sh"),
					note("A/build.cjs"),
					note("A/note.md"),
				],
				links: [],
			});
			await graph.applyLayoutState(
				{ layoutBalance: 0, blockSpacing: 112 },
				{ layoutBalance: 0, blockSpacing: 112 },
				"idle",
				{ collapsedFolders: ["A"] },
			);
			const search = host.querySelector(".gg-search");
			setSearchInput(search, "build", { bubbles: true });
			const scripts = [
				...host.querySelectorAll('[data-file-type="script"]'),
			];
			const compact = host.querySelector('[data-note="A/build.cjs"]');
			assert(
				scripts.length === 2 &&
					compact.classList.contains("is-compact"),
				"missing script card or compact row",
			);
			const link = compact.querySelector(".gg-note-link");
			link.focus();
			for (const frame of host.querySelectorAll(".gg-note-card")) {
				frame.style.transition = "none";
			}
			const positions = scripts.map((card) =>
				card.getAttribute("transform"),
			);
			const defaultFill = getComputedStyle(
				scripts[0].querySelector(".gg-note-card"),
			).fill;
			const stage = host.querySelector(".gg-stage");
			const camera = stage.getAttribute("transform");
			const markdownFrame = host.querySelector(
				'[data-file-type="markdown"] .gg-note-card',
			);
			const markdownStroke = getComputedStyle(markdownFrame).stroke;
			const normalText = getComputedStyle(
				host.querySelector(".gg-root"),
			).color;
			graph.setColorOverrides({ light: {}, dark: { script: "#123456" } });
			for (const [index, card] of scripts.entries()) {
				const frame = getComputedStyle(
					card.querySelector(".gg-note-card"),
				);
				assert(
					frame.stroke === "rgb(18, 52, 86)",
					"wrong custom stroke",
				);
				assert(
					frame.fill !== defaultFill,
					"card background kept the default color",
				);
				assert(
					getComputedStyle(card.querySelector(".gg-note-icon"))
						.color === frame.stroke,
					"wrong custom icon color",
				);
				assert(
					getComputedStyle(card.querySelector(".gg-note-label"))
						.color === normalText,
					"custom color changed the label ink",
				);
				assert(
					card ===
						host.querySelector(
							`[data-note="${card.dataset.note}"]`,
						),
					"replaced existing card",
				);
				assert(
					card.getAttribute("transform") === positions[index] &&
						card.classList.contains("is-match"),
					"color changed layout or search",
				);
			}
			assert(
				getComputedStyle(markdownFrame).stroke === markdownStroke,
				"recolored a different type",
			);
			assert(
				document.activeElement === link &&
					stage.getAttribute("transform") === camera,
				"color changed focus or camera",
			);
		},
	);

	await checkGraph(
		"matching all files and focusing a card keep a visible type-colored outline",
		async ({ host, graph }) => {
			await graph.setData({
				folders: [],
				notes: [note("A/Shared.md"), note("A/Shared.json")],
				links: [{ source: "A/Shared.md", target: "A/Shared.json" }],
			});
			const cards = [...host.querySelectorAll(".gg-note")];
			const width = (card) =>
				parseFloat(
					getComputedStyle(card.querySelector(".gg-note-card"))
						.strokeWidth,
				);
			const widths = cards.map(width);
			const frame = cards[0].querySelector(".gg-note-card");
			const stroke = getComputedStyle(frame).stroke;
			const search = host.querySelector(".gg-search");
			setSearchInput(search, "Shared", { bubbles: true });
			assert(
				cards.every(
					(card, index) =>
						card.classList.contains("is-match") &&
						width(card) > widths[index],
				),
				"matches have no visible outline when every file matches",
			);
			setSearchInput(search, "", { bubbles: true });
			cards[0].querySelector(".gg-note-link").focus();
			assert(
				width(cards[0]) > widths[0],
				"focused card has no distinct outline",
			);
			assert(
				width(cards[1]) > widths[1],
				"related card has no distinct outline",
			);
			assert(
				getComputedStyle(frame).stroke === stroke,
				"focused JSON card lost its type color",
			);
		},
	);

	await checkGraph(
		"dispose releases DOM and delegated note listeners",
		async ({ host, graph, opened }) => {
			await graph.setData(fixture);
			const card = host.querySelector('[data-note="A/B/two.md"]');
			graph.dispose();
			opened.path = "";
			card.dispatchEvent(new MouseEvent("click", { bubbles: true }));
			assert(!host.querySelector(".gg-root"), "graph DOM leaked");
			assert(opened.path === "", "detached graph listeners still active");
		},
	);
}
