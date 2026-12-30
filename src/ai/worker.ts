import { PropertyRanker } from "./property-ranking";
import { rankSemantic } from "./ranking";
import { createEncoder, type TextEncoderModel } from "./encoder";
import { buildFeatures, bestExcerpt } from "./documents";
import type { SemanticCommand, VectorEntry } from "./client";

const index = new Map<string, VectorEntry>();
let encoder: TextEncoderModel;
let ranker: PropertyRanker;
// A vault submits one batch at a time. Removals can arrive while a batch yields.
const pending = new Set<string>();
async function add({ docs }: Extract<SemanticCommand, { op: "add" }>) {
	const result: VectorEntry[] = [];
	let start = performance.now();
	for (const { doc } of docs) {
		pending.add(doc.path);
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
				await new Promise<void>((resolve) => setTimeout(resolve, 0));
				start = performance.now();
			}
			next = work.next();
		}
		if (next.done && pending.delete(path)) {
			const entry = { path, stamp, ...next.value };
			index.set(path, entry);
			result.push(entry);
		}
	}
	return result;
}

async function run(command: SemanticCommand) {
	switch (command.op) {
		case "load": {
			encoder = await createEncoder(command.encoding, command.bundle);
			return;
		}
		case "propertyStart":
			ranker = new PropertyRanker(encoder, command.options);
			return;
		case "propertyLearn":
			for (const note of command.notes) {
				ranker.add(note);
			}
			return;
		case "propertySuggest":
			return command.notes.map((note) => ranker.suggest(note));
		case "restore":
			for (const entry of command.entries) {
				index.set(entry.path, entry);
			}
			return;
		case "remove":
			for (const path of command.paths) {
				index.delete(path);
				pending.delete(path);
			}
			return;
		case "add":
			return add(command);
		case "search":
			return rankSemantic(
				encoder.encode(command.query, "query"),
				index.values(),
			);
		case "excerpt":
			return bestExcerpt(
				encoder,
				command.doc,
				command.query,
				command.passage,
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
