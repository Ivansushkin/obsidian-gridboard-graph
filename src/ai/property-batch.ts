import type { AiManager } from "./manager";
import { finalizeTagReview } from "./property-recommendations";
import {
	tagKey,
	type PropertyNote,
	type PropertyOptions,
	type PropertyPreview,
	type PropertyProgress,
	type PropertySession,
	type TagEvidence,
} from "./property-types";

/** Resolve offsets against the original UTF-16 fields, never against cleaned model input. */
export function excerpts(
	note: PropertyNote,
	evidence: Pick<TagEvidence, "offset" | "excerpt">[],
) {
	const fields = note.doc.fields.filter(
		(f) => f.kind === "text" || f.kind === "heading",
	);
	for (const item of evidence) {
		const { offset } = item;
		if (offset === undefined) {
			continue;
		}
		for (const field of fields) {
			if (field.offset === undefined) {
				continue;
			}
			const index = offset - field.offset;
			if (index >= 0 && index < field.text.length) {
				const start = Math.max(0, index - 60);
				item.excerpt = field.text.slice(start, start + 300);
				break;
			}
		}
	}
	return evidence.some((e) => e.excerpt)
		? ""
		: fields
				.slice(0, 5)
				.map((f) => f.text)
				.join(" ")
				.slice(0, 300);
}

/** Keep the property worker isolated from the search index. Pass one builds examples,
 * pass two scores against a fixed vocabulary, retaining only short excerpts in the UI. */
export async function generateProperties(
	manager: AiManager,
	id: string,
	session: PropertySession,
	options: PropertyOptions,
	signal: AbortSignal,
	progress: PropertyProgress,
): Promise<PropertyPreview> {
	// A later failed read invalidates the entire learned vocabulary, including
	// types and already scored targets. Retry once without failed paths.
	let paths = session.paths;
	const issues: PropertyPreview["issues"] = [];
	for (let attempt = 0; attempt < 2; attempt++) {
		const { preview, stale, usable } = await analyze(
			manager,
			id,
			session,
			options,
			signal,
			progress,
			paths,
		);
		issues.push(...preview.issues);
		if (!stale) {
			return {
				...preview,
				issues,
				noExistingTags:
					options.tags?.mode === "existing" &&
					!preview.knownTags.size &&
					!issues.length &&
					usable > 0,
			};
		}
		if (attempt === 0) {
			const excluded = new Set(issues.map((issue) => issue.path));
			paths = paths.filter((p) => !excluded.has(p));
		}
	}
	throw new Error("Vault changed during both property passes");
}

async function analyze(
	manager: AiManager,
	id: string,
	session: PropertySession,
	options: PropertyOptions,
	signal: AbortSignal,
	progress: PropertyProgress,
	allPaths: string[],
) {
	const result: PropertyPreview = {
		rows: [],
		issues: [],
		skipped: [],
		knownTags: new Set(),
		knownTypes: new Set(),
		session,
	};
	const model = manager.models.properties;
	signal.throwIfAborted();
	const manual = options.topics && options.tags?.mode === "only";
	const client = manual ? undefined : model.createClient(manager, id);
	const stop = () => client?.dispose();
	try {
		let total = allPaths.length * (manual ? 1 : 2);
		let done = 0;
		let fragments = 0;
		let engine: "WebGPU" | "CPU" | undefined;
		if (client) {
			signal.addEventListener("abort", stop, { once: true });
			client.onProgress = (size, gpu) => {
				engine = gpu ? "WebGPU" : "CPU";
				fragments += size;
				progress(done, total, fragments, engine);
			};
			await client.load(await model.load(manager, id));
			signal.throwIfAborted();
			await client.startProperties(
				{
					...options,
					supportedLanguages: model.languages,
				},
				model.propertyProfile,
			);
		}
		progress(0, total, fragments, engine);
		// A single note can require many inference calls. Publish it
		// before starting the next one, even when it represents less than 1%.
		const batchSize = !manual && model.encoding.adapter !== "blink" ? 1 : 8;
		const usable: string[] = [];

		const passes = manual
			? ["learn"]
			: options.topics || !options.tags
				? ["learn", "suggest"]
				: ["learn", "refresh", "suggest"];
		for (const pass of passes) {
			signal.throwIfAborted();
			const learning = pass === "learn";
			const paths = learning
				? allPaths
				: pass === "refresh" && client
					? await client.prepareProperties()
					: usable;
			if (pass === "refresh") {
				total += paths.length;
			}
			if (pass === "suggest") {
				total = done + paths.length;
			}
			for (let i = 0; i < paths.length; i += batchSize) {
				await manager.scheduler.background(signal);
				signal.throwIfAborted();
				const values = await Promise.all(
					paths
						.slice(i, i + batchSize)
						.map((path) => session.read(path)),
				);
				signal.throwIfAborted();
				const notes: PropertyNote[] = [];
				for (const value of values) {
					if ("reason" in value) {
						result.issues.push(value);
						continue;
					}
					notes.push(value);
					if (learning) {
						usable.push(value.doc.path);
						for (const tag of value.tags) {
							result.knownTags.add(tagKey(tag));
						}
						if (value.type) {
							result.knownTypes.add(value.type);
						}
					}
				}
				if (!learning && notes.length !== values.length) {
					return {
						stale: true,
						preview: result,
						usable: usable.length,
					};
				}
				if (!client || (options.topics && !learning)) {
					for (const note of notes) {
						result.rows.push({
							path: note.doc.path,
							names: note.names,
							old: note.tags,
							tags: [],
							excerpt: "",
						});
					}
					if (client) {
						const untagged = notes.filter(
							(note) => !note.tags.length,
						);
						if (untagged.length) {
							await client.collectTopics(untagged);
						}
					}
				} else if (learning) {
					if (notes.length) {
						await client.learn(notes);
					}
				} else if (pass === "refresh") {
					await client.refreshProperties(notes);
				} else {
					const suggestions = await client.suggest(notes);
					for (const [j, change] of suggestions.entries()) {
						const note = notes[j]!;
						if (!change.tags.length && !change.type) {
							result.skipped.push({
								path: change.path,
								reason: change.reason ?? "none",
							});
							continue;
						}
						result.rows.push({
							...change,
							names: note.names,
							old: note.tags,
							excerpt: excerpts(note, change.tagEvidence ?? []),
						});
					}
				}
				done += values.length;
				progress(done, total, fragments, engine);
			}
		}
		if (options.topics) {
			signal.throwIfAborted();
			result.topics = client ? await client.topicDrafts() : [];
		} else if (options.tags) {
			signal.throwIfAborted();
			finalizeTagReview(result.rows, model.propertyProfile.review);
			result.rows = result.rows.filter((row) => {
				if (row.tags.length || row.type) {
					return true;
				}
				result.skipped.push({ path: row.path, reason: "none" });
				return false;
			});
		}
		return { stale: false, preview: result, usable: usable.length };
	} finally {
		signal.removeEventListener("abort", stop);
		stop();
	}
}
