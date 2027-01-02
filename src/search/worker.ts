import { SearchEngine } from "./engine";
import { compressIndex, decompressIndex } from "./cache";
import type { SearchRequest, SearchReply } from "./types";

import { parseQuery } from "./engine-query";
import { searchMatches, verifyDocument } from "./engine-names";

let query = "";
let terms = parseQuery(query);
let engine = new SearchEngine();
/** Run all index mutations in message order, including asynchronous restoration. */
async function run(command: SearchRequest): Promise<SearchReply["result"]> {
	if ("query" in command && query !== command.query) {
		query = command.query;
		terms = parseQuery(query);
	}
	switch (command.op) {
		case "add":
			for (const doc of command.docs) {
				engine.upsert(doc);
			}
			return;
		case "remove":
			for (const path of command.paths) {
				engine.remove(path);
			}
			return;
		case "save":
			return compressIndex(engine.serialize());
		case "load":
			engine = SearchEngine.load(await decompressIndex(command.bytes));
			return;
		case "numberedPaths":
			return engine.numberedPaths(command.tokens);
		case "search":
			return engine.search(terms, query);
		case "verify":
			return verifyDocument(terms, command.doc);
		case "details":
			return searchMatches(terms, command.doc);
	}
}

let queue = Promise.resolve();
self.onmessage = ({
	data: { id, command },
}: MessageEvent<{ id: number; command: SearchRequest }>) => {
	queue = queue.then(async () => {
		try {
			const result = await run(command);
			self.postMessage(
				{ id, result },
				{ transfer: result instanceof ArrayBuffer ? [result] : [] },
			);
		} catch {
			self.postMessage({ id, failed: true });
		}
	});
};
