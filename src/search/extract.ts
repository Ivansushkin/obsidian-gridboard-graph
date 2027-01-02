import { getFileExtension } from "../file-types";
import { originalDates } from "../frontmatter-dates";
import type { SearchField, SearchFieldKind } from "./types";

export function hasSearchText(extension: string): boolean {
	return ["md", "canvas", "txt", "csv", "json"].includes(extension);
}

interface MarkdownInfo {
	contentStart: number;
	frontmatter?: Record<string, unknown>;
	yaml?: string;
	parseYaml?: (source: string) => unknown;
	headings?: readonly {
		heading: string;
		position: { start: { offset: number }; end: { offset: number } };
	}[];
}

function isRecord(item: unknown): item is Record<string, unknown> {
	return !!item && typeof item === "object" && !Array.isArray(item);
}

/** Extract visible text only. Never follow Canvas links or index coordinates and IDs. */
function canvasFields(content: string): SearchField[] {
	const data: unknown = JSON.parse(content);
	if (
		!isRecord(data) ||
		!Array.isArray(data.nodes) ||
		!Array.isArray(data.edges)
	) {
		throw new Error("Invalid Canvas document");
	}
	const fields: SearchField[] = [];
	for (const nodes of [data.nodes, data.edges]) {
		for (const item of nodes) {
			if (!isRecord(item)) {
				continue;
			}
			const text = item.type === "text" ? item.text : item.label;
			if (typeof text === "string" && text.trim()) {
				fields.push({
					kind: "canvas",
					text,
					canvas:
						typeof item.id === "string"
							? {
									kind:
										nodes === data.edges
											? "edge"
											: item.type === "text"
												? "text"
												: "group",
									id: item.id,
								}
							: undefined,
				});
			}
		}
	}
	return fields;
}

/** Preserve nested keys, lists and aliases without expanding cyclic YAML references. */
function propertyFields(content: string, meta: MarkdownInfo): SearchField[] {
	const properties = meta.frontmatter;
	const fields: SearchField[] = [];
	const yaml = content.slice(0, meta.contentStart);
	if (!properties) {
		if (yaml.trim()) {
			fields.push({ kind: "property", text: yaml, offset: 0 });
		}
		return fields;
	}
	const seen = new WeakSet<object>();
	let dateAt: ReturnType<typeof originalDates> | undefined;
	let dateBase = 0;
	const pending = Object.entries(properties)
		.map(([key, value]) => ({ path: [key], value }))
		.reverse();
	while (pending.length) {
		const { path, value } = pending.pop()!;
		const key = path.join(".");
		const kind = /^(aliases|alias)$/iu.test(key)
			? "alias"
			: /^(tags|tag)$/iu.test(key)
				? "tag"
				: "property";
		let text = key;
		if (Object.prototype.toString.call(value) === "[object Date]") {
			if (!dateAt) {
				const source = meta.yaml ?? yaml;
				dateBase = yaml.indexOf(source);
				dateAt = originalDates(source, meta.parseYaml);
			}
			const date = dateAt(path);
			const at =
				date?.offset === undefined || dateBase < 0
					? undefined
					: dateBase + date.offset;
			const prefix = key + ": ";
			if (
				date &&
				at !== undefined &&
				path.length === 1 &&
				yaml.slice(at - prefix.length, at) === prefix
			) {
				fields.push({
					kind,
					text: prefix + date.value,
					propertyKey: key,
					offset: at - prefix.length,
				});
			} else {
				// Keep the full property path searchable and the timestamp selectable.
				fields.push({ kind, text: key, propertyKey: key });
				if (date) {
					fields.push({
						kind,
						text: date.value,
						propertyKey: key,
						offset: at,
					});
				}
			}
			continue;
		}
		if (value && typeof value === "object") {
			if (!seen.has(value)) {
				seen.add(value);
				const scalars: string[] = [];
				const children: [string, unknown][] = Object.entries(value);
				for (const [part, child] of children) {
					if (
						Array.isArray(value) &&
						(child === null || typeof child !== "object")
					) {
						scalars.push(String(child));
					} else {
						pending.push({ path: [...path, part], value: child });
					}
				}
				if (scalars.length) {
					text += ": " + scalars.join(", ");
				} else if (children.length) {
					continue;
				}
			}
		} else if (
			typeof value === "string" ||
			typeof value === "number" ||
			typeof value === "boolean"
		) {
			text += ": " + String(value);
		}
		const index = yaml.indexOf(text);
		const values =
			kind === "property"
				? undefined
				: (Array.isArray(value) ? value : [value]).filter(
						(item): item is string => typeof item === "string",
					);
		fields.push({
			kind,
			text,
			propertyKey: key,
			...(values && { values }),
			offset:
				index >= 0 && yaml.lastIndexOf(text) === index
					? index
					: undefined,
		});
	}
	return fields;
}

// Match code spans first so their contents cannot acquire tag or link weights.
const inline =
	/(?<![\\`])(`+)(?!`).*?(?<!`)\1(?!`)|(?<!\\)!?(?:\[\[[^[\]]+\]\]|\[[^[\]]*\]\([^)]+\))|(?<!\S)#[\p{L}\p{N}\p{M}_/-]+/gu;

/** Keep original UTF-16 offsets and exclude frontmatter from the body projection. */
export function extractFields(
	path: string,
	content: string,
	metadata?: MarkdownInfo,
	extension = getFileExtension(path),
): SearchField[] {
	if (extension === "canvas") {
		return canvasFields(content);
	}
	if (!hasSearchText(extension)) {
		return [];
	}
	const markdown = extension === "md";
	const start = metadata?.contentStart ?? 0;
	const fields =
		markdown && metadata ? propertyFields(content, metadata) : [];
	const headings = new Map(
		metadata?.headings?.map(({ heading, position }) => [
			position.start.offset,
			heading,
		]),
	);
	let section: string | undefined;
	let fence: string | undefined;
	for (const match of content.slice(start).matchAll(/[^\r\n]+/gu)) {
		const line = match[0];
		const text = line.trim();
		if (!text) {
			continue;
		}
		const offset = start + match.index;
		const textOffset = offset + line.indexOf(text);
		const marker = markdown && /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
		if (marker) {
			if (!fence) {
				fence = marker;
			} else if (marker.startsWith(fence) && text === marker) {
				fence = undefined;
			}
		}
		const heading =
			markdown &&
			!fence &&
			(headings.get(offset) ??
				/^ {0,3}#{1,6}[ \t]+(.+)/u.exec(line)?.[1]);
		let kind: SearchFieldKind = "text";
		if (heading && line.includes(heading)) {
			section = heading;
			kind = "heading";
		} else if (markdown && !fence) {
			// Emit narrower fields first. Keep the line for phrases spanning their boundaries.
			for (const token of text.matchAll(inline)) {
				if (token[1]) {
					continue;
				}
				const type = token[0].startsWith("#") ? "tag" : "link";
				if (token[0] === text) {
					kind = type;
				} else {
					fields.push({
						kind: type,
						text: token[0],
						label: section,
						offset: textOffset + token.index,
					});
				}
			}
		}
		fields.push({
			kind,
			text,
			label: kind === "heading" ? undefined : section,
			offset: textOffset,
		});
	}
	return fields;
}
