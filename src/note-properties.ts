export type NotePropertyValue =
	| null
	| string
	| boolean
	| number
	| readonly NotePropertyValue[]
	| { readonly [key: string]: NotePropertyValue };

export interface NotePropertyLink {
	original: string;
	target: string;
	label: string;
}

export interface NotePropertyEntry {
	key: string;
	value: NotePropertyValue;
	links?: readonly NotePropertyLink[];
}

export interface NoteProperties {
	title: string;
	entries: readonly NotePropertyEntry[];
}

export interface NotePropertySummary {
	status?: string;
	type?: string;
	tags: readonly string[];
}

const omitted = "…";

/** Bound expansion of YAML aliases and preserve ordinary lists and mappings. */
export function normalizeNotePropertyValue(value: unknown): NotePropertyValue {
	let remaining = 8192;
	const ancestors = new WeakSet<object>();

	function visit(input: unknown, depth: number): NotePropertyValue {
		if (depth > 32 || remaining === 0) {
			return omitted;
		}
		remaining--;
		if (typeof input === "string" || typeof input === "boolean") {
			return input;
		}
		if (typeof input === "number") {
			return Number.isFinite(input) ? input : String(input);
		}
		if (!input || typeof input !== "object" || ancestors.has(input)) {
			return null;
		}
		if (input instanceof Date) {
			return Number.isFinite(input.getTime())
				? input.toISOString()
				: null;
		}

		ancestors.add(input);
		const entries: [string, NotePropertyValue][] = [];
		for (const [key, item] of Object.entries(input)) {
			if (remaining === 0) {
				entries.push([key, omitted]);
				break;
			}
			entries.push([key, visit(item, depth + 1)]);
		}
		ancestors.delete(input);
		return Array.isArray(input)
			? entries.map(([, item]) => item)
			: Object.fromEntries(entries);
	}

	return visit(value, 0);
}

/** Detect a filled value without copying or repeatedly visiting shared YAML nodes. */
export function isFilledNoteProperty(value: unknown): boolean {
	const pending = [value];
	const seen = new WeakSet<object>();
	while (pending.length) {
		const item = pending.pop();
		if (
			(typeof item === "string" && item.trim().length > 0) ||
			typeof item === "boolean" ||
			typeof item === "number" ||
			(item instanceof Date && Number.isFinite(item.getTime()))
		) {
			return true;
		}
		if (item && typeof item === "object" && !seen.has(item)) {
			seen.add(item);
			for (const child of Object.values(item)) {
				pending.push(child);
			}
		}
	}
	return false;
}

export function hasNoteProperties(
	entries: readonly NotePropertyEntry[],
): boolean {
	return entries.some(({ value }) => isFilledNoteProperty(value));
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
	entries: readonly { key: string; value: unknown }[],
): NotePropertySummary {
	const valueFor = (key: string) =>
		entries.find((entry) => entry.key.toLowerCase() === key)?.value;
	return {
		status: summaryLabel(valueFor("status")),
		type: summaryLabel(valueFor("type")),
		tags: notePropertyTags(valueFor("tags") ?? null),
	};
}
