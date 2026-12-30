export type PropertyNames = Partial<
	Record<"status" | "type" | "deadline" | "tags", string>
>;

export interface NotePropertySummary {
	names?: PropertyNames;
	status?: string;
	type?: string;
	deadline?: string;
	tags: readonly string[];
}

/** A card expands only when the projection has something to display. */
export function hasNoteProperties(summary: NotePropertySummary): boolean {
	return Boolean(
		summary.status ||
		summary.type ||
		summary.deadline ||
		summary.tags.length,
	);
}

/** Keep the first spelling and order of tags, using a uniform hash prefix. */
export function notePropertyTags(value: unknown): string[] {
	const values = Array.isArray(value) ? value : [value];
	const tags = new Map<string, string>();
	for (const item of values) {
		if (typeof item !== "string") {
			continue;
		}
		for (const token of item.split(/[\s,]+/u)) {
			const tag = token.replace(/^#+/u, "");
			if (tag && !tags.has(tag.toLowerCase())) {
				tags.set(tag.toLowerCase(), `#${tag}`);
			}
		}
	}
	return [...tags.values()];
}

function summaryLabel(value: unknown): string | undefined {
	if (typeof value === "string") {
		return value.trim() || undefined;
	}
	if (typeof value === "number" || typeof value === "boolean") {
		return String(value);
	}
	return undefined;
}

/** Derive only the properties that are visible on the graph card. */
export function summarizeNoteProperties(
	fields: Readonly<Record<string, unknown>>,
	readOriginalDeadline?: () => string | undefined,
): NotePropertySummary {
	const values: Record<string, unknown> = {};
	let names: PropertyNames | undefined;
	for (const key of Object.keys(fields)) {
		const name = key.toLowerCase();
		if (
			(name === "status" ||
				name === "type" ||
				name === "deadline" ||
				name === "tags") &&
			!Object.hasOwn(values, name)
		) {
			values[name] = fields[key];
			if (name !== key) {
				(names ??= {})[name] = key;
			}
		}
	}
	// The vault and a pop-out can use different Date constructors.
	const deadline =
		Object.prototype.toString.call(values.deadline) === "[object Date]"
			? readOriginalDeadline?.()
			: summaryLabel(values.deadline);
	return {
		...(names && { names }),
		status: summaryLabel(values.status),
		type: summaryLabel(values.type),
		deadline,
		tags: notePropertyTags(values.tags),
	};
}
