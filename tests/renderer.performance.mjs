import { SemanticClient } from "../src/ai/client.ts";
import { ModelStore } from "../src/ai/store.ts";
import { hybridMatches } from "../src/search/hybrid.ts";
import { SearchClient } from "../src/search/client.ts";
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
const params = new URLSearchParams(location.search);
const searchMode = params.has("search");
const samples = searchMode ? 20 : 7;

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
	values.sort((a, b) => a - b);
	const mid = Math.floor(values.length / 2);
	return values.length % 2
		? values[mid]
		: (values[mid - 1] + values[mid]) / 2;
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

/** Keep the denominator for missing citations and the individual event order. */
function summarizeTimings(timings) {
	const summary = { timings };
	for (const name of [
		"text",
		"blinkStart",
		"blinkResponse",
		"published",
		"first",
		"complete",
		"excerpt",
		"refinedFiles",
	]) {
		if (!(name in timings[0])) {
			continue;
		}
		const values = timings.map((row) => row[name]).filter(Number.isFinite);
		summary[name] = {
			median: values.length ? median(values) : null,
			p95: values[Math.ceil(values.length * 0.95) - 1] ?? null,
			count: values.length,
		};
	}
	if (summary.blinkStart) {
		summary.textFallbackCount = timings.filter(
			(row) => row.textFallback,
		).length;
		summary.withoutExcerptCount = timings.filter(
			(row) => row.excerpt === null,
		).length;
	}
	return summary;
}

/** Compare the same synthetic queries on one graph, without disk or vault I/O. */
async function measureIndex() {
	const data = performanceFixture(10000);
	const client = new SearchClient();
	const model = params.has("ai") ? new ModelStore() : undefined;
	let ai;
	const docs = data.notes.map(({ id: path, label }, i) => ({
		path,
		label,
		kind: "file",
		fields: [
			{
				kind: "text",
				offset: 0,
				text: Array.from(
					{ length: 60 },
					(_, j) => "термин" + ((i * 37 + j) % 5000),
				).join(" "),
			},
		],
	}));
	const result = {
		timingVersion: 2,
		samples,
		files: docs.length,
		folded: !params.has("expanded"),
	};
	let graph;
	let publication;
	let peak = 0;
	const sampleHeap = () => {
		peak = Math.max(peak, performance.memory?.usedJSHeapSize ?? 0);
	};
	const timer = setInterval(sampleHeap, 40);
	try {
		const start = performance.now();
		for (let i = 0; i < docs.length; i += 100) {
			await client.upsert(docs.slice(i, i + 100));
		}
		result.coldMs = performance.now() - start;
		const saved = await client.save();
		result.compressedBytes = saved.byteLength;
		const load = performance.now();
		await client.load(saved);
		result.warmMs = performance.now() - load;
		const edit = performance.now();
		docs[0] = {
			...docs[0],
			fields: [{ kind: "text", offset: 0, text: "Обновлено" }],
		};
		await client.upsert([docs[0]]);
		result.updateMs = performance.now() - edit;
		result.checkpointBytes = (await client.save()).byteLength;
		result.updateAndCompressMs = performance.now() - edit;
		const broad = performance.now();
		result.broadCount = (await client.search("тер")).length;
		result.broadMs = performance.now() - broad;
		if (model) {
			const id = (await model.readStatus())?.id;
			if (!id) {
				throw new Error(
					"Install a verified test bundle in the disposable browser profile first",
				);
			}
			const start = performance.now();
			ai = new SemanticClient();
			await ai.load(
				await model.loadVerified(id, new AbortController().signal),
			);
			result.aiLoadMs = performance.now() - start;
			const indexed = performance.now();
			let bytes = 0;
			for (let i = 0; i < docs.length; i += 32) {
				const entries = await ai.add(
					docs.slice(i, i + 32).map((doc) => ({ doc, stamp: "1" })),
				);
				for (const entry of entries) {
					bytes += entry.vector?.byteLength ?? 0;
					bytes += entry.passages?.byteLength ?? 0;
					bytes += entry.scales?.byteLength ?? 0;
				}
			}
			result.aiIndexMs = performance.now() - indexed;
			result.vectorBytes = bytes;
		}
		const documents = new Map(docs.map((doc) => [doc.path, doc]));
		let sample,
			scenario,
			failure,
			pendingDetails = 0;
		const blink = () => scenario === "hybrid" || scenario === "slow";
		const disabledBge = async () => {
			failure = new Error("Disabled BGE was called");
			throw failure;
		};
		const source = {
			subscribe: () => () => {},
			pending: false,
			error: false,
			// VaultSearchSource exposes both methods even when a model is off.
			modelState: (key) => (key === "blink" && blink() ? "ready" : "off"),
			deep: disabledBge,
			deepDetails: disabledBge,
			isCurrent: (hit) => documents.has(hit.path),
			isNameCurrent: (hit) => documents.has(hit.path),
			verify: (query, hit) =>
				client.verify(query, documents.get(hit.path)),
			async search(query) {
				const current = sample;
				try {
					const hits = await client.search(query);
					if (!hits.length) {
						throw new Error("Missing indexed hits");
					}
					if (current !== sample || current.query !== query) {
						throw new Error("Unexpected text response");
					}
					current.textAt = performance.now();
					return hits;
				} catch (error) {
					failure = error;
					throw error;
				}
			},
			numberedPaths: (tokens) => client.numberedPaths(tokens),
			async semantic(query, signal) {
				const current = sample;
				try {
					if (
						!blink() ||
						current.query !== query ||
						current.blinkStartAt !== undefined
					) {
						throw new Error("Unexpected Blink request");
					}
					current.blinkStartAt = performance.now();
					// Observe even a late worker reply. It must not extend UI latency.
					const hits =
						scenario === "slow"
							? await new Promise((resolve) =>
									setTimeout(() => resolve([]), 190),
								)
							: await ai.search(query);
					current.blinkResponseAt = performance.now();
					current.textFallback = signal.aborted;
					signal.throwIfAborted();
					return hits;
				} catch (error) {
					if (!signal.aborted) {
						failure = error;
					}
					throw error;
				}
			},
			async hybridDetails(query, hit, item, hasTextHit, signal) {
				pendingDetails++;
				try {
					const doc = documents.get(hit.path);
					const current = sample;
					const matches = await hybridMatches({
						query,
						hit,
						item,
						hasTextHit,
						doc,
						client,
						ai,
						sourceText: doc.fields[0].text,
						current: () => !signal.aborted,
					});
					if (matches?.[0]?.focusOffset !== undefined) {
						current.citations.set(hit.path, matches[0].text);
					}
					return matches;
				} catch (error) {
					failure = error;
					throw error;
				} finally {
					pendingDetails--;
				}
			},
			async semanticDetails(query, hit) {
				pendingDetails++;
				try {
					const text = await ai.excerpt(
						query,
						documents.get(hit.path),
						hit.passage,
					);
					return {
						kind: "text",
						semantic: true,
						text: text ?? "",
						ranges: [],
					};
				} catch (error) {
					failure = error;
					throw error;
				} finally {
					pendingDetails--;
				}
			},
			async details(query, hit) {
				pendingDetails++;
				try {
					const matches = await client.details(
						query,
						documents.get(hit.path),
					);
					if (!matches.length) {
						throw new Error("Missing search details");
					}
					return matches;
				} catch (error) {
					failure = error;
					throw error;
				} finally {
					pendingDetails--;
				}
			},
		};
		graph = new GraphRenderer(
			host,
			{ open() {}, searchSource: source },
			translate,
		);
		if (result.folded) {
			const prefs = { layoutBalance: 0, blockSpacing: 112 };
			await graph.applyLayoutState(prefs, prefs, "idle", {
				foldedFolders: ["Bench"],
			});
		}
		await graph.setData(data);
		const input = host.querySelector(".gg-search");
		const grid = host.querySelector(".gg-search-results");
		input.focus();
		// SearchDropdown updates aria-busy synchronously with the new rows.
		// A pending empty list and a mark in a filename are not publications.
		publication = new MutationObserver(() => {
			if (
				sample &&
				sample.publishedAt === undefined &&
				grid.getAttribute("aria-busy") === "false" &&
				grid.querySelector(".gg-search-result")
			) {
				sample.publishedAt = performance.now();
			}
		});
		publication.observe(grid, { attributeFilter: ["aria-busy"] });
		const scenarios = ["names", "fullText"];
		if (ai) {
			scenarios.push("hybrid");
		}
		if (params.has("slow")) {
			scenarios.push("slow");
		}
		for (scenario of scenarios) {
			input.value = "";
			input.dispatchEvent(new Event("input", { bubbles: true }));
			const indexed = scenario !== "names";
			graph.setSearchOptions(indexed, []);
			const timings = [];
			for (let i = indexed ? -1 : 0; i < warmups + samples; i++) {
				input.value =
					i < 0
						? "Обновлено"
						: "Note-000" + (i % 10) + " термин" + (1200 + i);
				sample = { query: input.value, citations: new Map() };
				const start = performance.now();
				input.dispatchEvent(new Event("input", { bubbles: true }));
				let first, excerpt, complete;
				do {
					await nextFrame();
					const elapsed = performance.now() - start;
					if (failure) {
						throw failure;
					}
					if (elapsed > 10000) {
						throw new Error("Search timed out in " + scenario);
					}
					if (
						sample.publishedAt === undefined ||
						!grid.querySelector(".gg-search-result")
					) {
						continue;
					}
					first ??= elapsed;
					if (excerpt === undefined && sample.citations.size) {
						for (const node of grid.querySelectorAll(
							".gg-search-result",
						)) {
							const expected = sample.citations.get(
								node.dataset.path,
							);
							if (
								expected &&
								node.querySelector(".gg-search-excerpt")
									?.textContent === expected
							) {
								excerpt = elapsed;
								break;
							}
						}
					}
					if (
						!pendingDetails &&
						grid.getAttribute("aria-busy") === "false"
					) {
						complete ??= elapsed;
						if (indexed && sample.textAt === undefined) {
							throw new Error("Missing text response");
						}
						if (blink() && sample.blinkStartAt === undefined) {
							throw new Error("Missing Blink request");
						}
						if (
							i < 0 &&
							grid.querySelector(".gg-search-excerpt mark")
								?.textContent !== input.value
						) {
							throw new Error("Missing updated content");
						}
					}
				} while (
					complete === undefined ||
					(blink() && sample.blinkResponseAt === undefined)
				);
				if (
					scenario === "slow" &&
					(!sample.textFallback ||
						sample.publishedAt <= sample.blinkStartAt ||
						sample.publishedAt >= sample.blinkResponseAt ||
						sample.citations.size)
				) {
					throw new Error(
						"Expected text before the delayed Blink reply",
					);
				}
				if (i >= warmups) {
					const row = {
						query: sample.query,
						inputAt: start,
						published: sample.publishedAt - start,
						first,
						complete,
					};
					if (indexed) {
						row.text = sample.textAt - start;
					}
					if (blink()) {
						row.blinkStart = sample.blinkStartAt - start;
						row.blinkResponse = sample.blinkResponseAt - start;
						row.textFallback = sample.textFallback;
						row.excerpt = excerpt ?? null;
						row.refinedFiles = sample.citations.size;
					}
					timings.push(row);
				}
			}
			result[scenario] = summarizeTimings(timings);
		}
		result.pageHeapSampleMaxBytes = peak || null;
		return result;
	} finally {
		publication?.disconnect();
		clearInterval(timer);
		graph?.dispose();
		client.dispose();
		ai?.dispose();
		model?.dispose();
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
		if (searchMode) {
			report.index = await measureIndex();
		} else {
			for (const count of [100, 1000, 5000]) {
				report.results.push(
					...(await benchmark(performanceFixture(count))),
				);
			}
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
if (params.has("run")) {
	void runBenchmarks();
}
