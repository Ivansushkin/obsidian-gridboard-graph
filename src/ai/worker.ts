import { rankSemantic } from "./ranking";
import { BlinkEncoder } from "./encoder";
import { documentVector, bestExcerpt } from "./documents";
import type { SemanticCommand, VectorEntry } from "./client";

const index = new Map<string, VectorEntry>();
let encoder: BlinkEncoder;
async function run(command: SemanticCommand) {
	switch (command.op) {
		case "load": {
			const config = JSON.parse(
				await command.bundle.get("tokenizer.json")!.text(),
			) as object;
			encoder = new BlinkEncoder(
				config,
				await command.bundle.get("model.safetensors")!.arrayBuffer(),
			);
			return;
		}
		case "restore":
			for (const entry of command.entries) {
				index.set(entry.path, entry);
			}
			return;
		case "remove":
			for (const path of command.paths) {
				index.delete(path);
			}
			return;
		case "add":
			return command.docs.map(({ doc, stamp }) => {
				const entry = {
					path: doc.path,
					stamp,
					vector: documentVector(encoder, doc),
				};
				index.set(doc.path, entry);
				return entry;
			});
		case "search":
			return rankSemantic(encoder.encode(command.query), index.values());
		case "excerpt":
			return bestExcerpt(encoder, command.doc, command.query);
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
