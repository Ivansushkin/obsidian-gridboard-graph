import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** Local, explicitly supplied corpus. Return only aggregate hit counts by task. */
export async function benchmark(root, docs, cases) {
	const bundle = buildSync({
		stdin: {
			resolveDir: process.cwd(),
			contents: [
				"ai/encoder",
				"layout/model",
				"ai/documents",
				"ai/ranking",
				"ai/manifest",
				"ai/verify",
				"search/engine",
				"search/engine-names",
				"search/engine-query",
				"search/hybrid",
				"settings/ai-search",
			]
				.map((p) => 'export * from "./src/' + p + '"')
				.join(";"),
		},
		platform: "node",
		bundle: true,
		format: "esm",
		write: false,
	});
	const api = await import(
		"data:text/javascript;base64," +
			Buffer.from(bundle.outputFiles[0].contents).toString("base64")
	);
	const files = {};
	for (const file of api.BLINK.files) {
		const bytes = Uint8Array.from(
			readFileSync(join(root, file.name)),
		).buffer;
		await api.verify(file, bytes);
		files[file.name] = bytes;
	}
	const encoder = new api.BlinkEncoder(
		JSON.parse(new TextDecoder().decode(files["tokenizer.json"])),
		files["model.safetensors"],
	);
	const engine = new api.SearchEngine();
	const map = new Map(docs.map((doc) => [doc.path, doc]));
	for (const doc of docs) {
		engine.upsert(doc);
	}
	const profiles = Object.entries(api.profiles);
	const rows = cases.map(({ group, query, targets }) => {
		const terms = api.parseQuery(query);
		const text = engine
			.search(terms)
			.map((h) =>
				h.needsVerification
					? api.verifyDocument(terms, map.get(h.path))?.hit
					: h,
			)
			.filter(Boolean)
			.sort(api.compareHits);
		const eligible = new Set(
			profiles
				.filter(([, settings]) =>
					api.allowSemantic(query, terms, text, settings),
				)
				.map(([profile]) => profile),
		);
		return {
			group,
			targets,
			text,
			eligible,
			v: eligible.size ? encoder.encode(query) : undefined,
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
				vector: api.documentVector(encoder, doc, width),
			}));
		const elapsed = Math.round(performance.now() - start);
		const searchable = vectors.filter((entry) => entry.vector);
		const ranked = rows.map(({ v }) => api.rankSemantic(v, searchable));
		for (const [profile, settings] of profiles) {
			for (const level of api.levels) {
				const options = { ...settings, aiSearchStrictness: level };
				const counters = Object.create(null);
				rows.forEach(({ group, targets, text, eligible }, i) => {
					const hits = eligible.has(profile)
						? api.mergeHits(text, ranked[i], options).hits
						: text;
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
					});
					stats.queries++;
					stats.slots += Math.min(hits.length, 8);
					stats.empty += Number(!hits.length);
					for (const target of targets) {
						const pos = (list) =>
							list.findIndex((h) => h.path === target);
						const rank = pos(hits),
							old = pos(text);
						for (const n of [1, 3, 8]) {
							stats["top" + n] += Number(rank >= 0 && rank < n);
						}
						const was = old >= 0 && old < 8,
							now = rank >= 0 && rank < 8;
						stats.base3 += Number(old >= 0 && old < 3);
						stats.base8 += Number(was);
						stats.won += Number(!was && now);
						stats.lost += Number(was && !now);
					}
				});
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
	const { docs, cases } = JSON.parse(readFileSync(process.argv[3], "utf8"));
	console.log(JSON.stringify(await benchmark(process.argv[2], docs, cases)));
}
