import { benchmarkEngine } from "./benchmark-engine.mjs";
export function propertyEngine(directory) {
	return benchmarkEngine(directory, [
		"ai/property-language",
		"ai/property-ranking",
		"ai/property-purpose",
		"search/engine-query",
		"search/extract",
	]);
}
