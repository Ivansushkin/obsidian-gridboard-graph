import { notePropertyTags } from "../note-properties";
import { isMap, isScalar, isSeq, parseDocument, type ParsedNode } from "yaml";
import { validTag, type PropertyChange } from "../ai/property-types";

type Key = "tags" | "type";
interface Field {
	name: string;
	start: number;
	end: number;
	raw: string;
	node: ParsedNode;
	values: string[];
}

interface Delta {
	key: Key;
	before?: string;
	after: string;
	added: string[];
}
export interface PropertyUndo {
	created: boolean;
	deltas: Delta[];
}

export class UnsafeYaml extends Error {}

function requireSafe(condition: unknown): asserts condition {
	if (!condition) {
		throw new UnsafeYaml();
	}
}

/** Keep the original ranges rather than serializing unrelated YAML or dates. */
function fields(yaml: string, undoing = false) {
	const result: Partial<Record<Key, Field>> = {};
	if (!yaml.trim()) {
		return result;
	}
	const doc = parseDocument(yaml, { prettyErrors: false });
	requireSafe(!doc.errors.length && !doc.warnings.length);
	const map = doc.contents;
	if (!map) {
		return result;
	}
	requireSafe(isMap(map) && !map.flow);
	for (const { key, value } of map.items) {
		requireSafe(
			isScalar(key) &&
				typeof key.value === "string" &&
				key.value !== "<<",
		);
		const name = key.value.toLowerCase();
		if (name !== "tags" && name !== "type") {
			continue;
		}
		// A user may have changed the generated type into a boolean, list or map.
		// It is then entirely theirs. This must not prevent undoing independent tags.
		if (
			undoing &&
			name === "type" &&
			(!isScalar(value) || typeof value.value !== "string")
		) {
			continue;
		}
		requireSafe(
			!result[name] &&
				value &&
				!key.anchor &&
				(isScalar(value) || isSeq(value)) &&
				!value.anchor &&
				!value.tag,
		);
		const start = key.range[0];
		// An empty scalar (e.g. "type:") has a zero-width range before the newline.
		const end =
			value.range[2] === value.range[0]
				? yaml.indexOf("\n", value.range[2]) + 1
				: value.range[2];
		requireSafe(
			(!start || yaml[start - 1] === "\n") &&
				yaml[key.range[1]] === ":" &&
				yaml[end - 1] === "\n",
		);
		const values: string[] = [];
		for (const item of isSeq(value) ? value.items : [value]) {
			requireSafe(
				isScalar(item) &&
					!item.anchor &&
					!item.tag &&
					(item.value == null || typeof item.value === "string"),
			);
			if (item.value?.trim()) {
				values.push(item.value);
			} else {
				requireSafe(!isSeq(value));
			}
		}
		requireSafe(name === "tags" || values.length <= 1);
		result[name] = {
			name: key.value,
			start,
			end,
			node: value,
			raw: yaml.slice(start, end),
			values,
		};
	}
	return result;
}

/** Treat an unclosed opening delimiter as unsafe instead of adding a second header. */
export function readProperties(text: string, undoing = false) {
	const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
	const source = text.slice(bom.length);
	const eol = source.match(/\r?\n/u)?.[0] ?? "\n";
	const opening = /^---[ \t]*(?:\r?\n|$)/u.exec(source)?.[0] ?? "";
	const rest = source.slice(opening.length);
	const closing = opening ? /^---[ \t]*(?:\r?\n|$)/mu.exec(rest) : null;
	requireSafe(!opening || closing);
	const yaml = rest.slice(0, closing?.index ?? 0);
	const body = rest.slice(yaml.length + (closing?.[0].length ?? 0));
	return {
		fields: fields(yaml, undoing),
		body,
		yaml,
		eol,
		exists: !!opening,
		render(next: string, removeEmpty = false) {
			if (!next && removeEmpty) {
				return bom + body;
			}
			const marker = "---" + eol;
			return (
				bom +
				(opening || marker) +
				next +
				(closing?.[0] ?? marker) +
				body
			);
		},
	};
}

function replace(yaml: string, field: Field | undefined, raw: string) {
	return field
		? yaml.slice(0, field.start) + raw + yaml.slice(field.end)
		: raw + yaml;
}

function withValues(field: Field, values: string[], key: Key, eol: string) {
	const { node, start, raw } = field;
	const from = node.range[0] - start;
	const to = node.range[1] - start;
	const head = raw.slice(0, from);
	const tail = raw.slice(to);
	if (isSeq(node) && !node.flow) {
		const indent = head.slice(head.lastIndexOf("\n") + 1);
		requireSafe(/^ *$/u.test(indent));
		const keep = new Set(values);
		let result = raw;
		for (const item of [...node.items].reverse()) {
			requireSafe(
				isScalar(item) && typeof item.value === "string" && item.range,
			);
			if (keep.has(item.value)) {
				continue;
			}
			const pos = item.range[0] - start;
			const line = raw.lastIndexOf("\n", pos) + 1;
			requireSafe(/^ *- +$/u.test(raw.slice(line, pos)) && !item.comment);
			result =
				result.slice(0, line) + result.slice(item.range[2] - start);
		}
		for (const value of values) {
			if (!field.values.includes(value)) {
				result += indent + "- " + JSON.stringify(value) + eol;
			}
		}
		return result;
	}
	// A multiline scalar or flow collection can carry embedded comments.
	requireSafe(!raw.slice(from, to).includes("\n"));
	const content = JSON.stringify(key === "tags" ? values : values[0]);
	return (
		head +
		(head.endsWith(":") ? " " : "") +
		content +
		(tail.startsWith("#") ? " " : "") +
		tail
	);
}

/** Capture just the affected property lines for undo, including empty and absent fields. */
export function applyProperties(text: string, change: PropertyChange) {
	const header = readProperties(text);
	let yaml = header.yaml;
	let parsed = header.fields;
	const deltas: Delta[] = [];
	for (const key of ["tags", "type"] as const) {
		const added =
			key === "tags" ? change.tags : change.type ? [change.type] : [];
		if (!added.length) {
			continue;
		}
		const field = parsed[key];
		if (key === "tags") {
			const used = new Set(
				notePropertyTags(field?.values).map((tag) =>
					tag.replace(/^#/u, "").normalize("NFC").toLowerCase(),
				),
			);
			for (const tag of added) {
				const name = tag.normalize("NFC").toLowerCase();
				requireSafe(validTag(tag) && !used.has(name));
				used.add(name);
			}
		} else {
			requireSafe(!field?.values.length && change.type?.trim());
		}
		const values = [...(field?.values ?? []), ...added];
		const after = field
			? withValues(field, values, key, header.eol)
			: key +
				": " +
				JSON.stringify(key === "tags" ? values : values[0]) +
				header.eol;
		yaml = replace(yaml, field, after);
		parsed = fields(yaml);
		const updated = parsed[key];
		requireSafe(
			updated &&
				JSON.stringify(updated.values) === JSON.stringify(values),
		);
		deltas.push({ key, before: field?.raw, after: updated.raw, added });
	}
	return {
		text: header.render(yaml),
		undo: { created: !header.exists, deltas },
	};
}

/** Restore matching lines verbatim. Merge later tag edits and leave a new type alone. */
export function undoProperties(text: string, undo: PropertyUndo) {
	const header = readProperties(text, true);
	let yaml = header.yaml;
	for (const { key, added, before, after } of undo.deltas) {
		const field = fields(yaml, true)[key];
		if (!field) {
			continue;
		}
		if (field.raw === after) {
			yaml = replace(yaml, field, before ?? "");
			continue;
		}
		const values = field.values.filter((value) => !added.includes(value));
		if (values.length === field.values.length) {
			continue;
		}
		if (key === "type" || !values.length) {
			yaml = replace(yaml, field, before && key === "type" ? before : "");
		} else {
			yaml = replace(
				yaml,
				field,
				withValues(field, values, key, header.eol),
			);
		}
	}
	fields(yaml, true);
	return yaml === header.yaml ? text : header.render(yaml, undo.created);
}
