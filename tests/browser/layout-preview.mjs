import { GraphRenderer } from "../../src/renderer.ts";
import { getTranslator } from "../../src/i18n.ts";
import { assert, fixture, note, settle } from "./fixture.mjs";

export async function runLayoutPreview({ check, checkGraph }) {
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
			search.value = "two";
			search.dispatchEvent(new Event("input"));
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
