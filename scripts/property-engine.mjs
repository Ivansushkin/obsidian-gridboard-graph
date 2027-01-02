import { benchmarkEngine } from "./benchmark-engine.mjs";
export function propertyEngine(directory) {
	return benchmarkEngine(directory, [
		"ai/property-types",
		"ai/property-language",
		"ai/property-ranking",
		"ai/property-profiles",
		"ai/property-recommendations",
		"ai/property-topics",
		"ai/property-purpose",
		"search/engine-query",
		"search/extract",
	]);
}
