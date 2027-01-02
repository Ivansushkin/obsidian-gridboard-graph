import { PropertyRanker } from "./property-ranking";
import { TopicFinder } from "./property-topics";
import { selectSearchExcerpt } from "./search-excerpt";
import { ExcerptCache, warmSentences } from "./sentence-cache";
import { rankSemantic } from "./ranking";
import { createEncoder } from "./encoder";
import { buildFeatures, bestExcerpt } from "./documents";
import {
	validVector,
	type SemanticCommand,
	type SemanticProgressEvent,
	type VectorEntry,
} from "./client";

function progress(progress: number, gpu: boolean) {
	self.postMessage({
		event: { progress, gpu } satisfies SemanticProgressEvent,
	});
}

const index = new Map<string, VectorEntry>();
const excerpts = new ExcerptCache();
let encoder: Awaited<ReturnType<typeof createEncoder>>;
let ranker: PropertyRanker;
let topics: TopicFinder | undefined;

/** Blink runs inline. BGE batches inputs discovered by pure scoring or an explicit plan. */
function evaluate<T>(work: () => T, plan?: () => void) {
	return encoder.adapter !== "blink" ? encoder.evaluate(work, plan) : work();
}

// A vault submits one batch at a time. Removals can arrive while a batch yields.
const pending = new Set<string>();

function accept(entry: VectorEntry) {
	if (!validVector(entry, encoder)) {
		return false;
	}
	excerpts.remove(entry.path);
	index.set(entry.path, entry);
	return true;
}

async function add({ docs }: Extract<SemanticCommand, { op: "add" }>) {
	const result: VectorEntry[] = [];
	let start = performance.now();
	for (const { doc } of docs) {
		pending.add(doc.path);
	}
	if (encoder.adapter !== "blink") {
		const entries = await encoder.evaluate(
			() =>
				docs.flatMap(({ doc, stamp }) => {
					if (!pending.has(doc.path)) {
						return [];
					}
					const work = buildFeatures(encoder, doc);
					let next = work.next();
					while (!next.done) {
						next = work.next();
					}
					return [{ path: doc.path, stamp, ...next.value }];
				}),
			undefined,
			progress,
		);
		for (const entry of entries) {
			if (pending.delete(entry.path) && accept(entry)) {
				result.push(entry);
			}
		}
		return result;
	}
	for (const { doc, stamp } of docs) {
		const { path } = doc;
		if (!pending.has(path)) {
			continue;
		}
		const work = buildFeatures(encoder, doc);
		let next = work.next();
		while (!next.done && pending.has(path)) {
			if (performance.now() - start >= 12) {
				await new Promise<void>((resolve) =>
					self.setTimeout(resolve, 0),
				);
				start = performance.now();
			}
			next = work.next();
		}
		if (next.done && pending.delete(path)) {
			const entry = { path, stamp, ...next.value };
			if (accept(entry)) {
				result.push(entry);
			}
		}
	}
	return result;
}

async function run(command: SemanticCommand) {
	switch (command.op) {
		case "load": {
			encoder = await createEncoder(
				command.encoding,
				command.bundle,
				command.wasm,
			);
			return;
		}
		case "propertyStart":
			if (encoder.adapter !== "blink") {
				encoder.onBatch = progress;
				encoder.task = command.options.topics
					? "clustering"
					: "classification";
			}
			topics = command.options.topics
				? new TopicFinder(encoder)
				: undefined;
			if (topics) {
				return;
			}
			ranker = await evaluate(
				() =>
					new PropertyRanker(
						encoder,
						command.options,
						undefined,
						command.profile,
					),
			);
			return;
		case "propertyLearn":
			if (topics) {
				for (const note of command.notes) {
					topics.observe(note);
				}
				return;
			}
			return evaluate(
				() => {
					for (const note of command.notes) {
						ranker.add(note);
					}
				},
				() => ranker.planExamples(command.notes, false),
			);
		case "topicCollect":
			return evaluate(
				() => {
					for (const note of command.notes) {
						topics?.add(note);
					}
				},
				() => {
					for (const note of command.notes) {
						topics?.candidate(note);
					}
				},
			);
		case "topicDrafts":
			return evaluate(() => topics?.drafts() ?? []);
		case "propertyPrepare":
			return ranker.prepare();
		case "propertyRefresh":
			return evaluate(
				() => {
					for (const note of command.notes) {
						ranker.refresh(note);
					}
				},
				() => ranker.planExamples(command.notes, true),
			);
		case "propertySuggest":
			return evaluate(() =>
				command.notes.map((note) => ranker.suggest(note)),
			);
		case "restore": {
			const accepted = [];
			for (const entry of command.entries) {
				if (accept(entry)) {
					accepted.push({ path: entry.path, stamp: entry.stamp });
				}
			}
			return accepted;
		}
		case "remove":
			for (const path of command.paths) {
				excerpts.remove(path);
				index.delete(path);
				pending.delete(path);
			}
			return;
		case "add":
			return add(command);
		case "warm":
			return encoder.adapter === "bge"
				? warmSentences(encoder, index, command.docs, command.budget)
				: [];
		case "search":
			return evaluate(() =>
				rankSemantic(
					encoder.encode(command.query, "query"),
					index.values(),
					encoder.adapter,
				),
			);
		case "searchExcerpt":
			return encoder.adapter === "bge"
				? excerpts.select(
						encoder,
						index,
						command.doc,
						command.query,
						command.anchor,
					)
				: selectSearchExcerpt(
						encoder,
						command.doc,
						command.query,
						command.anchor,
					);
		case "excerpt":
			return evaluate(() =>
				bestExcerpt(
					encoder,
					command.doc,
					command.query,
					command.passage,
				),
			);
	}
}
self.onmessage = ({
	data: { id, command },
}: MessageEvent<{ id: number; command: SemanticCommand }>) => {
	void run(command).then(
		(result) => self.postMessage({ id, result }),
		() => self.postMessage({ id, failed: true }),
	);
};
