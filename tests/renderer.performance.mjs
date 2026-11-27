import { GraphRenderer } from "../src/renderer.ts";
import { getTranslator } from "../src/i18n.ts";
import { performanceFixture } from "./performance-fixture.mjs";

const host = document.getElementById("graph");
const button = document.getElementById("run");
const status = document.getElementById("status");
const rows = document.getElementById("measurements");
const output = document.getElementById("report");
const translate = getTranslator("en", "en");
const warmups = 2;
const samples = 7;

/** Avoid silently including background-tab throttling in frame measurements. */
function nextFrame() {
	return new Promise((resolve, reject) => {
		if (document.hidden) {
			reject(
				new Error("Keep the benchmark tab visible and run it again."),
			);
			return;
		}
		const hidden = () => {
			if (document.hidden) {
				cancelAnimationFrame(frame);
				document.removeEventListener("visibilitychange", hidden);
				reject(
					new Error("The benchmark tab was hidden. Run it again."),
				);
			}
		};
		const frame = requestAnimationFrame(() => {
			document.removeEventListener("visibilitychange", hidden);
			resolve();
		});
		document.addEventListener("visibilitychange", hidden);
	});
}

/** Report the middle sample rather than a cold start or a single fastest run. */
function median(values) {
	return [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
}

/** Measure completed asynchronous work separately from the following frame wait. */
async function measure(operation, data, prepare, run, cleanup = () => {}) {
	const operations = [];
	const frames = [];
	let elements = 0;
	for (let index = 0; index < warmups + samples; index++) {
		status.textContent = `${data.notes.length} files · ${operation} · ${index + 1}/${warmups + samples}`;
		await prepare();
		await nextFrame();
		await nextFrame();
		try {
			const start = performance.now();
			await run();
			const elapsed = performance.now() - start;
			await nextFrame();
			const frameElapsed = performance.now() - start;
			if (index >= warmups) {
				operations.push(elapsed);
				frames.push(frameElapsed - elapsed);
			}
			elements = host.querySelectorAll("*").length;
		} finally {
			await cleanup();
		}
	}
	const result = {
		files: data.notes.length,
		links: data.links.length,
		operation,
		elements,
		operationMs: median(operations),
		followingFrameMs: median(frames),
	};
	const row = document.createElement("tr");
	for (const value of [
		result.files,
		result.links,
		operation,
		elements,
		result.operationMs.toFixed(2),
		result.followingFrameMs.toFixed(2),
	]) {
		const cell = document.createElement("td");
		cell.textContent = String(value);
		row.append(cell);
	}
	rows.append(row);
	return result;
}

/** Use the same renderer as the plugin, without profile settings or vault I/O. */
async function benchmark(data) {
	let graph;
	const results = [];
	const create = async () => {
		graph = new GraphRenderer(host, { open() {} }, translate);
		await graph.setData(data);
	};
	const dispose = () => {
		graph?.dispose();
		graph = undefined;
	};
	try {
		results.push(
			await measure("Create graph", data, dispose, create, dispose),
		);
		await create();
		const card = host.querySelector(".gg-note");
		const search = host.querySelector(".gg-search");
		const reset = async () => {
			await graph.setData(data);
			card.dispatchEvent(
				new PointerEvent("pointerout", { bubbles: true }),
			);
			search.value = "";
			search.dispatchEvent(new Event("input", { bubbles: true }));
		};
		const equivalent = {
			folders: [...data.folders].reverse(),
			notes: [...data.notes].reverse(),
			links: [...data.links].reverse(),
		};
		const changed = {
			...data,
			notes: data.notes.map((note, index) =>
				index === 0 ? { ...note, label: "Changed fixture" } : note,
			),
		};
		for (const [operation, run] of [
			["Equivalent update", () => graph.setData(equivalent)],
			["One-file update", () => graph.setData(changed)],
			[
				"Hover",
				() =>
					card.dispatchEvent(
						new PointerEvent("pointerover", { bubbles: true }),
					),
			],
			[
				"Search",
				() => {
					search.value =
						data.notes[Math.floor(data.notes.length / 2)].label;
					search.dispatchEvent(new Event("input", { bubbles: true }));
				},
			],
		]) {
			results.push(await measure(operation, data, reset, run));
		}
		const nextCard = card.nextElementSibling;
		const move = (from, to) => {
			from.dispatchEvent(
				new PointerEvent("pointerout", {
					bubbles: true,
					relatedTarget: to,
				}),
			);
			to.dispatchEvent(
				new PointerEvent("pointerover", {
					bubbles: true,
					relatedTarget: from,
				}),
			);
		};
		search.value = "Note-00";
		search.dispatchEvent(new Event("input", { bubbles: true }));
		card.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
		results.push(
			await measure(
				"Hover between cards during search",
				data,
				async () => {
					move(nextCard, card);
					await Promise.all(
						host
							.getAnimations({ subtree: true })
							.map((animation) => animation.finished),
					);
				},
				() => move(card, nextCard),
			),
		);
		return results;
	} finally {
		dispose();
	}
}

/** Keep raw synthetic results available for reproducible manual or headless runs. */
async function runBenchmarks() {
	button.disabled = true;
	status.dataset.state = "running";
	rows.replaceChildren();
	const report = {
		startedAt: new Date().toISOString(),
		userAgent: navigator.userAgent,
		language: navigator.language,
		viewport: {
			width: host.clientWidth,
			height: host.clientHeight,
			pixelRatio: devicePixelRatio,
		},
		warmups,
		samples,
		results: [],
	};
	try {
		for (const count of [100, 1000, 5000]) {
			report.results.push(
				...(await benchmark(performanceFixture(count))),
			);
		}
		status.textContent =
			"Complete. Operation times include worker latency; the following frame wait does not prove paint completion.";
		status.dataset.state = "complete";
	} catch (error) {
		status.textContent = `Failed: ${error.message}`;
		status.dataset.state = "failed";
	} finally {
		output.textContent = JSON.stringify(report, null, 2);
		button.disabled = false;
	}
}

button.addEventListener("click", () => void runBenchmarks());
if (new URLSearchParams(location.search).has("run")) {
	void runBenchmarks();
}
