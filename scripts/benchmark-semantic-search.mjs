import {
	excerptSources,
	queryExcerpts,
	writeEvaluation,
} from "./search-evaluation.mjs";
import { searchScenarios } from "./search-scenarios.mjs";
import { benchmarkEngine } from "./benchmark-engine.mjs";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** Offline alternative to rank fusion with the same candidate set and exact pins. */
function weightedScores(api, query, text, merged, options, ranking) {
	const { weight: w, minimum: floor } = ranking;
	const maximum = text[0]?.score || 1;
	const scores = new Map(
		text.slice(0, 20).map((hit) => [hit, ((1 - w) * hit.score) / maximum]),
	);
	for (const [hit, reason] of merged.reasons) {
		if (reason.similarity < floor) {
			continue;
		}
		scores.set(
			hit,
			(scores.get(hit) ?? 0) +
				(w * (reason.similarity - floor)) / (1 - floor),
		);
	}
	const visible = new Set(merged.hits);
	const pinned = new Set(
		text.filter(
			(hit) =>
				options.aiSearchPreferExact &&
				visible.has(hit) &&
				api.fold(api.displayTitle(hit)) === api.fold(query.trim()),
		),
	);
	return [
		...pinned,
		...merged.hits
			.filter((hit) => !pinned.has(hit))
			.sort((a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0)),
	];
}

function documentFeatures(api, encoder, doc, width) {
	const work = api.buildFeatures(encoder, doc, width);
	let next = work.next();
	while (!next.done) {
		next = work.next();
	}
	return next.value;
}

async function loadModel(root) {
	const { api, encoder } = await benchmarkEngine(root, [
		"file-types",
		"layout/model",
		"ai/ranking",
		"ai/search-excerpt",
		"search/engine",
		"search/engine-names",
		"search/engine-query",
		"search/hybrid",
		"settings/ai-search",
	]);
	return {
		api,
		encoder,
		features: (doc, width) => documentFeatures(api, encoder, doc, width),
	};
}

function lexical(api, docs) {
	const engine = new api.SearchEngine();
	const map = new Map(docs.map((doc) => [doc.path, doc]));
	for (const doc of docs) {
		engine.upsert(doc);
	}
	return (terms, query) => {
		const raw = engine.search(terms, query);
		const text = raw
			.map((h) =>
				h.needsVerification
					? api.verifyDocument(terms, map.get(h.path))?.hit
					: h,
			)
			.filter(Boolean)
			.sort(api.compareHits);
		const required = api.requiredNumbers(terms);
		const allowed = required.length
			? new Set(engine.numberedPaths(required))
			: undefined;
		return { raw, text, allowed };
	};
}

/** Local, explicitly supplied corpus. Return only aggregate hit counts by task. */
export async function benchmark(root, docs, cases) {
	const { api, encoder } = await loadModel(root);
	const sources = excerptSources(docs);
	const search = lexical(api, docs);
	// Only the benchmark varies the production ranking coefficients.
	const blink = api.searchProfiles.blink;
	const cutoffs = { low: blink.candidate, medium: blink.minimum, high: 0.3 };
	const profiles = [25, 50, 75].map((percent) => [
		"hybrid" + percent,
		api.defaultAiSearch,
		percent / 100,
	]);
	profiles.push(
		["scores50", api.defaultAiSearch],
		["centroid", api.defaultAiSearch],
		["best", api.defaultAiSearch],
		["float", api.defaultAiSearch],
		["semantic", { ...api.defaultAiSearch, aiSearchMode: "semantic" }],
		["text", { ...api.defaultAiSearch, aiSearchMode: "textOnly" }],
	);
	const rows = cases.map(({ group, query, targets, excerpt }) => {
		const terms = api.parseQuery(query);
		const { text, allowed } = search(terms, query);
		const eligible = new Set(
			profiles
				.filter(([, settings]) =>
					api.allowSemantic(query, terms, settings),
				)
				.map(([profile]) => profile),
		);
		return {
			query,
			group,
			targets,
			excerpt,
			firstExcerpt: excerpt
				? queryExcerpts(api, encoder, sources, query, terms, text)
						.firstExcerpt
				: undefined,
			allowed,
			text,
			eligible,
			v: eligible.size ? encoder.encode(query, "query") : undefined,
		};
	});
	const result = [];
	for (const width of [api.WINDOW_WORDS, 40]) {
		const start = performance.now();
		const vectors = docs
			.filter((doc) => api.isSemanticFile(doc.path, doc.kind === "file"))
			.map((doc) => ({
				path: doc.path,
				stamp: "",
				...documentFeatures(api, encoder, doc, width),
			}));
		const elapsed = Math.round(performance.now() - start);
		const searchable = vectors.filter(
			(entry) => entry.vector || entry.passages,
		);
		const ranked = rows.map(({ v }) => api.rankSemantic(v, searchable));
		const centroids = searchable.map(({ path, stamp, vector }) => ({
			path,
			stamp,
			vector,
		}));
		const global = rows.map(({ v }) => api.rankSemantic(v, centroids));
		// Stream full precision references instead of retaining a second full index.
		const exact = rows.map(() => []);
		const strongest = rows.map(() => []);
		for (const doc of docs) {
			if (!api.isSemanticFile(doc.path, doc.kind === "file")) {
				continue;
			}
			const values = [];
			const vector = api.documentVector(encoder, doc, width, (v) =>
				values.push(v),
			);
			rows.forEach(({ v }, i) => {
				if (!v) {
					return;
				}
				const mean = vector ? api.similarity(v, vector) : 0;
				let peak = 0,
					passage = 0;
				values.forEach((value, j) => {
					const score = value ? api.similarity(v, value) : 0;
					if (score > peak) {
						peak = score;
						passage = j;
					}
				});
				const add = (list, similarity) => {
					if (similarity >= blink.candidate) {
						list.push({
							path: doc.path,
							stamp: "",
							similarity,
							passage,
						});
					}
				};
				add(strongest[i], values.length ? peak : mean);
				add(exact[i], Math.max(mean, 0.85 * peak + 0.15 * mean));
			});
		}
		for (const list of [...exact, ...strongest]) {
			list.sort(
				(a, b) =>
					b.similarity - a.similarity ||
					api.comparePaths(a.path, b.path),
			);
		}
		const variants = { centroid: global, best: strongest, float: exact };
		for (const [profile, options, weight = blink.weight] of profiles) {
			for (const [level, minimum] of Object.entries(cutoffs)) {
				const ranking =
					weight === blink.weight && minimum === blink.minimum
						? blink
						: {
								...blink,
								minimum,
								weight,
								question: weight,
								confident: weight,
							};
				const counters = Object.create(null);
				rows.forEach(
					(
						{
							query,
							group,
							targets,
							text,
							eligible,
							excerpt,
							firstExcerpt,
							allowed,
						},
						i,
					) => {
						const candidates = (variants[profile] ?? ranked)[i];
						const merged = eligible.has(profile)
							? api.mergeHits(
									query,
									text,
									candidates,
									options,
									options.aiSearchMode === "hybrid"
										? allowed
										: undefined,
									ranking,
								)
							: undefined;
						const hits =
							merged && profile === "scores50"
								? weightedScores(
										api,
										query,
										text,
										merged,
										options,
										ranking,
									)
								: (merged?.hits ?? text);
						const hybrid =
							merged && options.aiSearchMode === "hybrid";
						const stats = (counters[group] ??= {
							queries: 0,
							top1: 0,
							top3: 0,
							top8: 0,
							base3: 0,
							base8: 0,
							won: 0,
							lost: 0,
							slots: 0,
							empty: 0,
							positive: 0,
							false8: 0,
							nonEmptyNegative: 0,
							ndcg5: 0,
							candidates: 0,
							correctExcerpts: 0,
						});
						stats.queries++;
						const dcg = (list) =>
							list
								.slice(0, 5)
								.reduce(
									(sum, path, j) =>
										sum +
										Number(targets.includes(path)) /
											Math.log2(j + 2),
									0,
								);
						if (targets.length) {
							stats.positive++;
							stats.false8 += hits
								.slice(0, 8)
								.filter(
									(h) => !targets.includes(h.path),
								).length;
							stats.ndcg5 +=
								dcg(hits.map((h) => h.path)) / dcg(targets);
						}
						if (!targets.length && hits.length) {
							stats.nonEmptyNegative++;
						}
						for (const path of targets) {
							const candidate =
								merged &&
								candidates.find((h) => h.path === path);
							if (candidate) {
								stats.candidates++;
							}
							if (!excerpt || width !== api.WINDOW_WORDS) {
								continue;
							}
							const hit = hits
								.slice(0, api.EXCERPT_WINDOW)
								.find((h) => h.path === path);
							if (
								hit &&
								firstExcerpt(
									hit,
									merged?.reasons.get(hit),
									hybrid,
								).excerpt.includes(excerpt)
							) {
								stats.correctExcerpts++;
							}
						}
						stats.slots += Math.min(hits.length, 8);
						stats.empty += Number(!hits.length);
						for (const target of targets) {
							const pos = (list) =>
								list.findIndex((h) => h.path === target);
							const rank = pos(hits),
								old = pos(text);
							for (const n of [1, 3, 8]) {
								stats["top" + n] += Number(
									rank >= 0 && rank < n,
								);
							}
							const was = old >= 0 && old < 8,
								now = rank >= 0 && rank < 8;
							stats.base3 += Number(old >= 0 && old < 3);
							stats.base8 += Number(was);
							stats.won += Number(!was && now);
							stats.lost += Number(was && !now);
						}
					},
				);
				for (const stats of Object.values(counters)) {
					stats.ndcg5 = stats.positive
						? stats.ndcg5 / stats.positive
						: 0;
				}
				result.push({ width, elapsed, profile, level, counters });
			}
		}
	}
	return result;
}
if (
	process.argv[1] &&
	pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
	if (process.argv.length > 4) {
		if (process.argv[3] !== "--synthetic") {
			throw new Error("Detailed reports require --synthetic");
		}
		await writeEvaluation(
			await loadModel(process.argv[2]),
			lexical,
			process.argv.slice(4),
		);
	} else {
		const { docs, cases } =
			process.argv[3] === "--synthetic"
				? searchScenarios()
				: JSON.parse(readFileSync(process.argv[3], "utf8"));
		console.log(
			JSON.stringify(await benchmark(process.argv[2], docs, cases)),
		);
	}
}
