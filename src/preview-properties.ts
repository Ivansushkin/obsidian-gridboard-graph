import type { GenerateProperties, PropertySource } from "./ai/property-types";

/** Browser-only fixture. The standalone preview has neither a vault nor a model. */
export const previewProperties: GenerateProperties = async (options) => {
	const pending = new Set<string>();
	const paths = [
		"Design/Kitchen",
		"Design/Lighting",
		"Trips/Plans",
		"Notes/Plants",
		"Trips/Route",
		"Notes/Film",
	].map((path) => path + ".md");
	function sample(
		source: PropertySource | undefined,
		index: number,
		fallback: string,
	) {
		if (!source) {
			return;
		}
		return source.values[index % source.values.length] ?? fallback;
	}
	return {
		rows: paths.map((path, i) => {
			const tag = sample(options.tags, i, "demo");
			return {
				path,
				tags: tag ? [tag] : [],
				type: sample(options.type, i, "note"),
				old: [],
				excerpt: path.slice(0, -3),
			};
		}),
		skipped: [{ path: "Archive/Index.md", reason: "none" }],
		issues: [],
		knownTags: new Set(),
		knownTypes: new Set(),
		session: {
			paths,
			async read(path) {
				return { path, reason: "missing" };
			},
			async apply(change) {
				pending.add(change.path);
				return undefined;
			},
			async undo(path) {
				pending.delete(path);
				return undefined;
			},
			pending: () => [...pending],
		},
	};
};
