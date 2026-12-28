import { GraphRenderer } from "../../src/renderer.ts";
import { getTranslator } from "../../src/i18n.ts";
import {
	assert,
	fixture,
	note,
	pressKey,
	setSearchInput,
	settle,
} from "./fixture.mjs";

/** Hold worker messages until the test releases the actual layout or injects a failure. */
async function withHeldLayouts(run) {
	const post = Worker.prototype.postMessage;
	const jobs = [];
	Worker.prototype.postMessage = function (message) {
		jobs.push({
			balance: message.balance,
			complete: () => post.call(this, message),
			fail: () =>
				this.dispatchEvent(
					new ErrorEvent("error", { cancelable: true }),
				),
		});
	};
	try {
		await run(async (balance) => {
			const start = performance.now();
			while (!jobs.length && performance.now() - start < 4000) {
				await new Promise(requestAnimationFrame);
			}
			const job = jobs.shift();
			assert(job?.balance === balance, `expected layout job ${balance}`);
			return job;
		});
	} finally {
		Worker.prototype.postMessage = post;
	}
}

/** Observe the camera independently of worker acknowledgement and preview scheduling. */
function pinCamera(host) {
	host.querySelector('[data-folder="Empty"] .gg-folder-pin').click();
	const canvas = host.querySelector(".gg-canvas");
	const stage = host.querySelector(".gg-stage");
	const fitPins = host.querySelector(".gg-fit-pins");
	return {
		canvas,
		fitPins,
		camera: () => stage.getAttribute("transform"),
		scale: () => stage.getScreenCTM().a,
	};
}

export async function runLayoutPreview({ check, checkGraph }) {
	const needleScene = {
		folders: [],
		notes: [
			note("A/needle.md"),
			note("B/needle.md"),
			...Array.from({ length: 10 }, (_, i) => note(`B/f${i}.md`)),
		],
		links: [],
	};
	await checkGraph(
		"failed search reveals open only the requested file, preserve selection and retry folder layout",
		async ({ host, opened }) => {
			const input = host.querySelector(".gg-search");
			const stage = host.querySelector(".gg-stage");
			const search = (value) =>
				setSearchInput(input, value, { focus: true });
			host.querySelector(
				'.gg-density-panel [data-display-mode="folded"]',
			).click();
			await settle(host);
			const original = stage.getAttribute("transform");
			search("needle");
			pressKey(input, "ArrowDown");
			pressKey(input, "ArrowDown");
			await withHeldLayouts(async (job) => {
				pressKey(input, "Enter");
				(await job(0)).fail();
				await settle(host);
				assert(
					opened.path === "B/needle.md" &&
						opened.count === 1 &&
						opened.search?.cardUnavailable &&
						opened.search.isCurrent() &&
						document.activeElement === input &&
						input.value === "needle" &&
						host.querySelector(
							'.gg-search-result[aria-selected="true"]',
						)?.dataset.path === opened.path &&
						stage.getAttribute("transform") === original,
					"failure lost the selected file, moved the camera or opened more than once",
				);
				pressKey(input, "Enter");
				(await job(0)).complete();
				await settle(host);
				assert(
					opened.count === 2 &&
						opened.path === "B/needle.md" &&
						!opened.search.cardUnavailable &&
						document.activeElement.closest("[data-note]")?.dataset
							.note === opened.path,
					"the next explicit open must recalculate the same branch and focus the file",
				);
				pressKey(document.activeElement, "Escape");
				(await job(0)).complete();
				await settle(host);
				search("Hidden");
				pressKey(input, "Enter");
				(await job(0)).fail();
				await settle(host);
				assert(
					document.activeElement === input &&
						opened.count === 2 &&
						host.querySelector(".gg-layout-status").textContent ===
							getTranslator(
								"ru",
								"ru",
							)("searchFolderUnavailable"),
					"failed folder revealed a file or left the user without a retry",
				);
				pressKey(input, "Enter");
				(await job(0)).complete();
				await settle(host);
				assert(
					document.activeElement.matches(".gg-folder-label") &&
						host.querySelector('[data-note="Hidden/item.md"]') &&
						!host.querySelector(".gg-layout-status").textContent &&
						opened.count === 2,
					"folder retry reused the failed layout or stale status",
				);
			});
		},
		{
			folders: [],
			notes: ["A/needle.md", "B/needle.md", "Hidden/item.md"].map(note),
			links: [],
		},
	);
	await checkGraph(
		"new keyboard selection in the same field supersedes a pending file open",
		async ({ host, opened }) => {
			host.querySelector(
				'.gg-density-panel [data-display-mode="folded"]',
			).click();
			await settle(host);
			const input = host.querySelector(".gg-search");
			setSearchInput(input, "needle", { focus: true });
			await withHeldLayouts(async (job) => {
				pressKey(input, "Enter");
				const first = await job(0);
				pressKey(input, "ArrowUp");
				first.complete();
				await settle(host);
				assert(
					document.activeElement === input &&
						opened.count === 0 &&
						host.querySelector(
							'.gg-search-result[aria-selected="true"]',
						)?.dataset.path === "B/needle.md",
					"an obsolete open stole keyboard selection",
				);
			});
		},
		{
			folders: [],
			notes: ["A/needle.md", "B/needle.md"].map(note),
			links: [],
		},
	);
	await checkGraph(
		"a failed arrow reveal keeps the last card, camera and file across a background refresh",
		async ({ graph, host, opened }) => {
			host.querySelector(
				'.gg-density-panel [data-display-mode="folded"]',
			).click();
			await settle(host);
			const input = host.querySelector(".gg-search");
			setSearchInput(input, "needle", { focus: true });
			pressKey(input, "Enter");
			await settle(host);
			const focused = () =>
				document.activeElement.closest("[data-note]")?.dataset.note;
			const camera = () =>
				host.querySelector(".gg-stage").getAttribute("transform");
			const original = camera();
			await withHeldLayouts(async (job) => {
				pressKey(document.activeElement, "ArrowDown");
				(await job(0)).fail();
				await settle(host);
				assert(
					focused() === "A/needle.md" &&
						opened.count === 1 &&
						camera() === original,
					"failed traversal moved the graph or opened another file",
				);
			});
			await graph.setData({
				...needleScene,
				notes: [...needleScene.notes, note("Other.md")],
			});
			assert(
				focused() === "A/needle.md" && opened.count === 1,
				"an unrelated update silently retried the failed branch",
			);
			pressKey(document.activeElement, "ArrowDown");
			await settle(host);
			assert(
				focused() === "B/needle.md" && opened.count === 1,
				"explicit retry did not traverse",
			);
		},
		needleScene,
	);
	await checkGraph(
		"manual keyboard zoom supersedes a pending search camera change",
		async ({ host, opened }) => {
			host.querySelector(
				'.gg-density-panel [data-display-mode="folded"]',
			).click();
			await settle(host);
			const input = host.querySelector(".gg-search");
			setSearchInput(input, "needle", { focus: true });
			pressKey(input, "Enter");
			await settle(host);
			await withHeldLayouts(async (job) => {
				pressKey(document.activeElement, "ArrowDown");
				const pending = await job(0);
				const camera = () =>
					host.querySelector(".gg-stage").getAttribute("transform");
				const before = camera();
				pressKey(document.activeElement, "+");
				const manual = camera();
				assert(
					manual !== before,
					"the keyboard did not zoom the graph",
				);
				pending.complete();
				await settle(host);
				assert(
					camera() === manual && opened.count === 1,
					"the delayed reveal overrode the manual zoom",
				);
			});
		},
		needleScene,
	);
	await checkGraph(
		"a busy layout does not refit a visible file during search traversal",
		async ({ graph, host, opened }) => {
			const input = host.querySelector(".gg-search");
			setSearchInput(input, "needle", { focus: true });
			pressKey(input, "Enter");
			const first = opened.search;
			const zoom = () => host.querySelector(".gg-stage").getScreenCTM().a;
			const before = zoom();
			await withHeldLayouts(async (job) => {
				const update = graph.setData({
					...needleScene,
					notes: [...needleScene.notes, note("C/new.md")],
				});
				const pending = await job(0);
				pressKey(document.activeElement, "ArrowDown");
				pending.complete();
				await update;
				await settle(host);
				assert(
					document.activeElement.closest("[data-note]")?.dataset
						.note === "B/needle.md" &&
						zoom() === before &&
						opened.count === 1 &&
						!first.isCurrent(),
					"the background layout refit a visible result or opened a file",
				);
				pressKey(document.activeElement, "Enter");
				assert(
					opened.count === 2 &&
						opened.path === "B/needle.md" &&
						opened.search?.isCurrent(),
					"explicit opening during traversal lost the search context",
				);
			});
		},
		needleScene,
	);

	await checkGraph(
		"Fit pins waits for the newest preview and survives confirming it",
		async ({ graph, host }) => {
			const { fitPins, camera, scale } = pinCamera(host);
			const sliders = { layoutBalance: 0, blockSpacing: 112 };
			const preview = (layoutBalance) => ({ ...sliders, layoutBalance });
			await withHeldLayouts(async (job) => {
				const before = camera();
				graph.previewLayoutPreferences(preview(-100));
				fitPins.click();
				assert(
					camera() === before,
					"fit pins used the pre-preview scene",
				);
				const first = await job(-100);
				graph.previewLayoutPreferences(preview(100));
				first.complete();
				const latest = await job(100);
				assert(scale() <= 1, "fit pins used a superseded preview");
				latest.complete();
				await settle(host);
				assert(scale() > 1, "the latest preview lost the pin fit");
				const fitted = camera();
				await graph.finishLayoutPreview(preview(100));
				assert(
					camera() === fitted,
					"confirming the preview refitted the graph",
				);
			});
		},
	);
	await checkGraph(
		"Fit pins survives a superseded error and falls back after the final error",
		async ({ graph, host }) => {
			const { fitPins, camera, scale } = pinCamera(host);
			const preview = (layoutBalance) => ({
				layoutBalance,
				blockSpacing: 112,
			});
			await withHeldLayouts(async (job) => {
				graph.previewLayoutPreferences(preview(25));
				const obsolete = await job(25);
				graph.previewLayoutPreferences(preview(50));
				fitPins.click();
				obsolete.fail();
				await job(50);
				assert(scale() <= 1, "the obsolete error consumed the pin fit");
				const committed = graph.finishLayoutPreview(preview(100));
				const retained = host
					.querySelector('[data-folder="Empty"]')
					.getAttribute("transform");
				(await job(100)).fail();
				await committed;
				assert(
					scale() > 1 &&
						host
							.querySelector('[data-folder="Empty"]')
							.getAttribute("transform") === retained,
					"a final failure did not fit pins in the retained layout",
				);
				const fitted = camera();
				const retry = graph.finishLayoutPreview(preview(100));
				(await job(100)).complete();
				await retry;
				assert(
					camera() === fitted,
					"the fallback pin fit wasn't cleared after the error",
				);
			});
		},
	);
	await checkGraph(
		"keyboard fit and manual zoom or pan cancel a pending pin fit",
		async ({ graph, host }) => {
			const { canvas, fitPins, camera } = pinCamera(host);
			await withHeldLayouts(async (job) => {
				for (const [index, move] of [
					() => pressKey(canvas, "0"),
					() => pressKey(canvas, "+"),
					() => pressKey(canvas, "ArrowRight", { shiftKey: true }),
				].entries()) {
					const noteName = `New note ${index}.md`;
					const pending = graph.setData({
						...fixture,
						notes: [...fixture.notes, note(noteName)],
					});
					const current = await job(0);
					fitPins.click();
					move();
					const manual = camera();
					current.complete();
					await pending;
					assert(
						camera() === manual,
						"a queued pin fit replaced a newer camera action",
					);
				}
			});
		},
	);
	await checkGraph(
		"clearing the last pin and retrying a failed draft preserve ordinary auto-fit",
		async ({ graph, host }) => {
			const { canvas, fitPins, camera } = pinCamera(host);
			const fitGraph = host.querySelector(
				'[aria-label="Вписать граф в окно"]',
			);
			const pin = host.querySelector(
				'[data-folder="Empty"] .gg-folder-pin',
			);
			const desired = { layoutBalance: 100, blockSpacing: 112 };
			pressKey(canvas, "+");
			const zoomed = camera();
			await withHeldLayouts(async (job) => {
				graph.previewLayoutPreferences(desired);
				const draft = await job(100);
				fitPins.click();
				pin.click();
				draft.fail();
				await settle(host);
				assert(
					camera() === zoomed,
					"clearing the last pin left a pending fit",
				);
				const retry = graph.finishLayoutPreview(desired);
				(await job(100)).complete();
				await retry;
				const fitted = camera();
				fitGraph.click();
				assert(
					fitted !== zoomed && camera() === fitted,
					"retrying the failed draft lost its automatic fit",
				);
			});
		},
	);
	await checkGraph(
		"pending pins do not suppress a preview's fit when the next preview only changes options",
		async ({ graph, host }) => {
			const { canvas, fitPins, scale } = pinCamera(host);
			const committed = { layoutBalance: 0, blockSpacing: 112 };
			const desired = { ...committed, layoutBalance: 100 };
			pressKey(canvas, "+");
			const zoomed = scale();
			await withHeldLayouts(async (job) => {
				graph.previewLayoutPreferences(desired);
				const first = await job(100);
				await graph.applyLayoutState(committed, desired, "preview", {
					imagePreviews: false,
				});
				fitPins.click();
				first.complete();
				const latest = await job(100);
				host.querySelector(
					'[data-folder="Empty"] .gg-folder-pin',
				).click();
				latest.complete();
				await settle(host);
				assert(
					scale() < zoomed && scale() <= 1,
					"the pending pins replaced ordinary auto-fit",
				);
			});
		},
	);
	await checkGraph(
		"restoring folder density in two settings notifications submits one layout and preserves zoom",
		async ({ graph, host }) => {
			const stage = host.querySelector(".gg-stage");
			host.querySelector(".gg-canvas").dispatchEvent(
				new KeyboardEvent("keydown", { key: "+" }),
			);
			const camera = stage.getAttribute("transform");
			const post = Worker.prototype.postMessage;
			const requests = [];
			Worker.prototype.postMessage = function (message) {
				requests.push(message);
				return post.call(this, message);
			};
			try {
				const sliders = { layoutBalance: 0, blockSpacing: 112 };
				await graph.applyLayoutState(sliders, sliders, "idle", {
					collapsedFolders: ["Elsewhere"],
				});
				assert(
					!requests.length,
					"a setting from another vault triggered layout",
				);
				const refresh = () =>
					graph.applyLayoutState(sliders, sliders, "idle", {
						collapsedFolders: ["A", "A/B"],
					});
				await Promise.all([refresh(), refresh()]);
				await refresh();
				assert(
					requests.length === 1,
					"expected one density calculation",
				);
				assert(!requests[0].data, "resent unchanged file metadata");
				assert(
					host
						.querySelector('[data-note="A/one.md"] rect')
						.getAttribute("height") === "24",
					"stored folder setting did not reach the graph",
				);
				assert(
					stage.getAttribute("transform") === camera,
					"reset the camera",
				);
				const draft = { ...sliders, layoutBalance: 100 };
				await graph.applyLayoutState(sliders, draft, "preview");
				await new Promise(requestAnimationFrame);
				await settle(host);
				host.querySelector(".gg-canvas").dispatchEvent(
					new KeyboardEvent("keydown", { key: "+" }),
				);
				const manual = stage.getAttribute("transform");
				await graph.applyLayoutState(sliders, draft, "preview", {
					collapsedFolders: [],
				});
				await new Promise(requestAnimationFrame);
				await settle(host);
				assert(
					stage.getAttribute("transform") === manual,
					"a folder change with the same slider draft reset the camera",
				);
			} finally {
				Worker.prototype.postMessage = post;
			}
		},
	);
	await checkGraph(
		"committing an in-flight or displayed preview reuses the same geometry",
		async ({ graph, host }) => {
			const committed = { layoutBalance: 0, blockSpacing: 112 };
			const desired = { layoutBalance: 80, blockSpacing: 112 };
			const original = Worker.prototype.postMessage;
			const jobs = [];
			let release;
			Worker.prototype.postMessage = function (message) {
				jobs.push(message.balance);
				release = () => original.call(this, message);
			};
			try {
				graph.applyLayoutState(committed, desired, "preview");
				await new Promise(requestAnimationFrame);
				assert(
					jobs.length === 1 && jobs[0] === 80,
					"preview did not send exactly one job",
				);
				const saving = graph.applyLayoutState(
					committed,
					desired,
					"commit",
				);
				const saved = graph.applyLayoutState(desired, desired, "idle");
				Worker.prototype.postMessage = function (message) {
					jobs.push(message.balance);
					original.call(this, message);
				};
				release();
				await Promise.all([saving, saved]);
				await settle(host);
				await graph.applyLayoutState(desired, desired, "commit");
				assert(
					jobs.join() === "80",
					"confirming the preview recalculated geometry: " +
						jobs.join(),
				);
				assert(
					host.querySelector(".gg-layout-balance").value === "80",
					"displayed the wrong balance",
				);
			} finally {
				Worker.prototype.postMessage = original;
			}
		},
	);
	await checkGraph(
		"confirming new geometry options carries an in-flight preview fit",
		async ({ graph, host }) => {
			const committed = { layoutBalance: 0, blockSpacing: 112 };
			const desired = { ...committed, layoutBalance: 100 };
			const stage = host.querySelector(".gg-stage");
			const camera = () => stage.getAttribute("transform");
			pressKey(host.querySelector(".gg-canvas"), "+");
			const zoomed = camera();
			await withHeldLayouts(async (job) => {
				graph.previewLayoutPreferences(desired);
				const preview = await job(100);
				const saved = graph.applyLayoutState(
					committed,
					desired,
					"commit",
					{
						imagePreviews: false,
					},
				);
				preview.complete();
				(await job(100)).complete();
				await saved;
				const fitted = camera();
				host.querySelector(
					'[aria-label="Вписать граф в окно"]',
				).click();
				assert(
					fitted !== zoomed && camera() === fitted,
					"superseding the preview lost its outstanding fit",
				);
			});
		},
	);
	await check(
		"file refresh before the preview frame still fits the live layout",
		async () => {
			const container = document.createElement("div");
			container.style.cssText = "width:1000px;height:600px";
			document.body.append(container);
			const renderer = new GraphRenderer(
				container,
				{ open() {} },
				getTranslator("en", "en"),
			);
			try {
				await renderer.setData(fixture);
				const canvas = container.querySelector(".gg-canvas");
				canvas.dispatchEvent(
					new WheelEvent("wheel", {
						deltaY: -300,
						clientX: 100,
						clientY: 100,
						cancelable: true,
					}),
				);
				renderer.previewLayoutPreferences({
					layoutBalance: 100,
					blockSpacing: 224,
				});
				await renderer.setData({
					...fixture,
					notes: fixture.notes.map((item) => ({
						...item,
						label: "Changed",
					})),
				});
				const stage = container.querySelector(".gg-stage");
				const live = stage.getAttribute("transform");
				container
					.querySelector('[aria-label="Fit graph to window"]')
					.click();
				assert(
					stage.getAttribute("transform") === live,
					"file refresh consumed input without fitting the preview",
				);
			} finally {
				renderer.dispose();
				container.remove();
			}
		},
	);

	await check(
		"continuous live input displays completed frames, coalesces waiting values and cancels drafts",
		async () => {
			const container = document.createElement("div");
			container.style.cssText = "width:1000px;height:600px";
			document.body.append(container);
			const NativeWorker = window.Worker;
			const messages = [];
			let release;
			window.Worker = class extends NativeWorker {
				postMessage(message) {
					messages.push(message);
					if (release === null) {
						release = () => super.postMessage(message);
					} else {
						super.postMessage(message);
					}
				}
			};
			const renderer = new GraphRenderer(
				container,
				{ open() {} },
				getTranslator("en", "en"),
			);
			try {
				await renderer.setData(fixture);
				await renderer.setLayoutBalance(100);
				const folder = container.querySelector('[data-folder="Empty"]');
				const original = folder.getAttribute("transform");
				renderer.previewLayoutPreferences({
					layoutBalance: 100,
					blockSpacing: 0,
				});
				await new Promise(requestAnimationFrame);
				await settle(container);
				assert(
					folder.getAttribute("transform") !== original,
					"balance/spacing input produced no intermediate scene",
				);
				const first = folder.getAttribute("transform");
				release = null;
				const start = messages.length;
				renderer.previewLayoutPreferences({
					layoutBalance: 100,
					blockSpacing: 56,
				});
				await new Promise(requestAnimationFrame);
				for (const spacing of [80, 112, 160, 224]) {
					renderer.previewLayoutPreferences({
						layoutBalance: 100,
						blockSpacing: spacing,
					});
					await new Promise(requestAnimationFrame);
				}
				assert(
					messages.length === start + 1,
					"continuous input queued multiple worker calculations",
				);
				const releaseFirst = release;
				release = null;
				releaseFirst();
				const timeout = performance.now() + 5000;
				while (
					messages.length < start + 2 &&
					performance.now() < timeout
				) {
					await new Promise(requestAnimationFrame);
				}
				assert(
					messages.length === start + 2 &&
						messages.at(-1).blockSpacing === 224,
					"latest waiting input was not coalesced",
				);
				assert(
					folder.getAttribute("transform") !== first,
					"an unfinished drag starved completed preview scenes",
				);
				assert(
					container.querySelector(".gg-block-spacing").value ===
						"224",
					"a completed frame reset the slider draft",
				);
				const releaseLast = release;
				release = undefined;
				releaseLast();
				await settle(container);
				await renderer.cancelLayoutPreview();
				assert(
					folder.getAttribute("transform") === original,
					"cancel did not restore committed geometry",
				);
				const previous = messages.length;
				renderer.previewLayoutPreferences({
					layoutBalance: 100,
					blockSpacing: 0,
				});
				await renderer.cancelLayoutPreview();
				await new Promise(requestAnimationFrame);
				assert(
					messages.length === previous,
					"cancelled animation frame submitted a calculation",
				);
			} finally {
				window.Worker = NativeWorker;
				renderer.dispose();
				container.remove();
			}
		},
	);

	await checkGraph(
		"layout snapshots apply spacing and balance atomically and ignore superseded scenes",
		async ({ host, graph }) => {
			const post = Worker.prototype.postMessage;
			const requests = [];
			Worker.prototype.postMessage = function (message) {
				requests.push(message);
				return post.call(this, message);
			};
			try {
				await graph.setLayoutPreferences(-100, 0);
				assert(
					requests.length === 1 &&
						requests[0].balance === -100 &&
						requests[0].blockSpacing === 0,
					"snapshot triggered mixed or multiple worker calculations",
				);
				const old = graph.setLayoutPreferences(-50, 4);
				const latest = graph.setLayoutPreferences(100, 224);
				await Promise.all([old, latest]);
				const roots = ["A", "Empty"]
					.map((id) =>
						host.querySelector(`[data-folder-frame="${id}"]`),
					)
					.sort(
						(a, b) =>
							a.transform.baseVal.consolidate().matrix.e -
							b.transform.baseVal.consolidate().matrix.e,
					);
				const right =
					roots[0].transform.baseVal.consolidate().matrix.e +
					Number(roots[0].getAttribute("width"));
				assert(
					Math.abs(
						roots[1].transform.baseVal.consolidate().matrix.e -
							right -
							224,
					) < 1e-8,
					"superseded spacing scene was applied",
				);
				await graph.setLayoutPreferences(0, 112);
			} finally {
				Worker.prototype.postMessage = post;
			}
		},
	);

	await checkGraph(
		"balance changes reflow unchanged data, preserve cards and fit the new scene",
		async ({ host, graph }) => {
			await graph.setLayoutBalance(100);
			await graph.setData({
				folders: ["A/B/Deep", "C", "D"],
				notes: [note("A/one.md"), note("C/two.md")],
				links: [],
			});
			const card = host.querySelector('[data-note="C/two.md"]');
			const link = card.querySelector(".gg-note-link");
			link.focus();
			const before = card.getAttribute("transform");
			const camera = host
				.querySelector(".gg-stage")
				.getAttribute("transform");
			const search = host.querySelector('input[type="search"]');
			setSearchInput(search, "two");
			await graph.setLayoutBalance(-100);
			assert(
				card.getAttribute("transform") !== before,
				"same-data relayout skipped",
			);
			assert(
				host.querySelector('[data-note="C/two.md"]') === card,
				"card identity lost",
			);
			assert(document.activeElement === link, "focus lost");
			assert(
				host.querySelector(".gg-stage").getAttribute("transform") !==
					camera,
				"new balance did not fit the graph",
			);
			assert(card.classList.contains("is-match"), "search lost");
			const control = host.querySelector(".gg-layout-balance");
			assert(control.value === "-100", "control out of sync");
			control.value = "100";
			control.dispatchEvent(new Event("change"));
			await settle(host);
			assert(control.value === "100", "standalone balance did not apply");
			assert(
				control.type === "range" &&
					control.min === "-100" &&
					control.max === "100" &&
					control.step === "1",
				"balance slider range is incorrect",
			);
			control.value = "0";
			control.dispatchEvent(new Event("input"));
			assert(
				host.querySelector(".gg-balance-value").value === "Квадрат",
				"draft value missing",
			);
			control.dispatchEvent(new Event("change"));
			await settle(host);
			assert(control.value === "0", "square balance did not apply");
			await graph.setLayoutBalance(-100);
			assert(
				host.querySelector(".gg-balance-value").value ===
					"Один столбец",
				"committed value out of sync",
			);
			graph.setSettingsState(false, false);
			assert(control.disabled, "startup control not disabled");
			graph.setSettingsState(true, true);
			assert(control.disabled, "busy control not disabled");
			graph.setSettingsState(true, false);
			assert(!control.disabled, "ready control remains disabled");
		},
	);

	await check(
		"reverting a pending balance fits now without resetting the next data update",
		async () => {
			const container = document.createElement("div");
			container.style.cssText = "width:1000px;height:600px";
			document.body.append(container);
			const renderer = new GraphRenderer(
				container,
				{ open() {} },
				getTranslator("en", "en"),
			);
			try {
				await renderer.setData(fixture);
				const canvas = container.querySelector(".gg-canvas");
				const stage = container.querySelector(".gg-stage");
				const fitted = stage.getAttribute("transform");
				const zoom = () =>
					canvas.dispatchEvent(
						new WheelEvent("wheel", {
							deltaY: -100,
							clientX: 100,
							clientY: 100,
							bubbles: true,
							cancelable: true,
						}),
					);
				zoom();
				assert(
					stage.getAttribute("transform") !== fitted,
					"fixture did not zoom",
				);
				const pending = renderer.setLayoutBalance(100);
				await renderer.setLayoutBalance(0);
				await pending;
				assert(
					stage.getAttribute("transform") === fitted,
					"reverting the balance skipped auto-fit",
				);
				zoom();
				const camera = stage.getAttribute("transform");
				await renderer.setData({
					...fixture,
					notes: fixture.notes.map((note) => ({
						...note,
						label: "Changed",
					})),
				});
				assert(
					stage.getAttribute("transform") === camera,
					"stale balance fit reset an ordinary update",
				);
			} finally {
				renderer.dispose();
				container.remove();
			}
		},
	);

	await check(
		"worker failures retain the scene and the next request retries",
		async () => {
			const container = document.createElement("div");
			container.style.cssText = "width:1000px;height:600px";
			document.body.append(container);
			const NativeWorker = window.Worker;
			let fail = false;
			window.Worker = class extends NativeWorker {
				postMessage(message) {
					if (fail) {
						this.dispatchEvent(
							new ErrorEvent("error", {
								cancelable: true,
								message: "Synthetic worker failure",
							}),
						);
					} else {
						super.postMessage(message);
					}
				}
			};
			const renderer = new GraphRenderer(
				container,
				{ open() {} },
				getTranslator("en", "en"),
			);
			try {
				await renderer.setData(fixture);
				window.Worker = NativeWorker;
				const card = container.querySelector(".gg-note");
				const transform = card.getAttribute("transform");
				const status = container.querySelector(".gg-layout-status");
				fail = true;
				await renderer.setLayoutBalance(100);
				assert(
					container.querySelector(".gg-note") === card &&
						card.getAttribute("transform") === transform,
					"failed calculation changed the scene",
				);
				assert(
					status.textContent ===
						getTranslator("en", "en")("layoutFailed"),
					"failure was not shown",
				);
				assert(
					container
						.querySelector(".gg-canvas")
						.getAttribute("aria-busy") === "false",
					"failed graph stayed busy",
				);
				await renderer.setLayoutBalance(100);
				assert(
					status.textContent === "",
					"retry did not clear the status",
				);
			} finally {
				window.Worker = NativeWorker;
				renderer.dispose();
				container.remove();
			}
		},
	);

	await check(
		"only the newest worker scene applies and disposal cancels pending scenes",
		async () => {
			const container = document.createElement("div");
			container.style.cssText = "width:1000px;height:600px";
			document.body.append(container);
			const renderer = new GraphRenderer(
				container,
				{ open() {} },
				getTranslator("en", "en"),
			);
			try {
				await renderer.setData(fixture);
				const old = renderer.setData({
					folders: ["Obsolete/Deep"],
					notes: [],
					links: [],
				});
				const latest = renderer.setData({
					folders: ["Latest"],
					notes: [],
					links: [],
				});
				await Promise.all([old, latest]);
				assert(
					!container.querySelector('[data-folder="Obsolete"]') &&
						container.querySelector('[data-folder="Latest"]'),
					"stale response replaced the latest scene",
				);
				const pending = renderer.setData(fixture);
				renderer.dispose();
				await pending;
				assert(
					!container.querySelector(".gg-root"),
					"pending response recreated a disposed graph",
				);
			} finally {
				renderer.dispose();
				container.remove();
			}
		},
	);
}
