import type { AiManager } from "./manager";
import type {
	PropertyNote,
	PropertyOptions,
	PropertyPreview,
	PropertySession,
} from "./property-types";

/** Keep the property worker isolated from the search index. Pass one builds examples,
 * pass two scores against a fixed vocabulary, retaining only short excerpts in the UI. */
export async function generateProperties(
	manager: AiManager,
	id: string,
	session: PropertySession,
	options: PropertyOptions,
	signal: AbortSignal,
	progress: (done: number, total: number) => void,
): Promise<PropertyPreview> {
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
	const client = model.createClient(manager, id);
	const stop = () => client.dispose();
	signal.addEventListener("abort", stop, { once: true });
	try {
		const total = session.paths.length * 2;
		progress(0, total);
		await client.load(await model.load(manager, id));
		await client.startProperties({
			...options,
			supportedLanguages: model.languages,
		});
		const usable: string[] = [];
		for (const learning of [true, false]) {
			const paths = learning ? session.paths : usable;
			for (let i = 0; i < paths.length; i += 8) {
				await manager.scheduler.background(signal);
				signal.throwIfAborted();
				const values = await Promise.all(
					paths.slice(i, i + 8).map((path) => session.read(path)),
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
							result.knownTags.add(
								tag.normalize("NFC").toLowerCase(),
							);
						}
						if (value.type) {
							result.knownTypes.add(value.type);
						}
					}
				}
				if (learning) {
					await client.learn(notes);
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
						const excerpt = note.doc.fields
							.filter(
								(f) =>
									f.kind === "text" || f.kind === "heading",
							)
							.slice(0, 5)
							.map((f) => f.text)
							.join(" ")
							.slice(0, 300);
						result.rows.push({
							...change,
							names: note.names,
							old: note.tags,
							excerpt,
						});
					}
				}
				progress(
					(learning ? 0 : total - usable.length) + i + values.length,
					total,
				);
			}
		}
		return result;
	} finally {
		signal.removeEventListener("abort", stop);
		stop();
	}
}
