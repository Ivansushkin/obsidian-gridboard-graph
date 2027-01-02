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
		topics: options.topics
			? options.tags?.mode === "only"
				? []
				: [
						{
							names: ["Design", "Lighting"],
							members: paths
								.slice(0, 2)
								.map((path) => ({ path })),
						},
					]
			: undefined,
		rows: paths.map((path, i) => {
			const tag = sample(options.tags, i, "demo");
			const manual = options.tags?.mode !== "existing" && i % 2 === 0;
			const listed =
				options.tags?.mode === "only" || options.tags?.mode === "more";
			return {
				path,
				tags: tag ? [tag] : [],
				tagEvidence: tag
					? [
							{
								value: tag,
								source: manual
									? listed
										? ("list" as const)
										: ("phrase" as const)
									: ("examples" as const),
								reviewOnly: manual,
								excerpt:
									manual && !listed
										? path.slice(0, -3)
										: undefined,
								examplePaths: manual
									? []
									: [
											paths[
												(i + paths.length - 1) %
													paths.length
											]!,
										],
							},
						]
					: [],
				type: sample(options.type, i, "note"),
				old: [],
				excerpt: tag && manual && !listed ? "" : path.slice(0, -3),
			};
		}),
		skipped: [{ path: "Archive/Index.md", reason: "none" }],
		issues: [],
		knownTags: new Set(),
		knownTypes: new Set(),
		session: {
			paths,
			async read(path) {
				if (options.topics) {
					return {
						doc: {
							path,
							kind: "file",
							fields: [
								{
									kind: "text",
									text: path.slice(0, -3),
									offset: 0,
								},
							],
						},
						tags: [],
					};
				}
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
