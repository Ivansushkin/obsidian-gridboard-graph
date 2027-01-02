import type { PropertyNames } from "../note-properties";
import type { SearchDocument } from "../search/types";

export interface PropertySource {
	mode: "auto" | "existing" | "only" | "more";
	values: string[];
}
export interface PropertyOptions {
	topics?: boolean;
	tags?: PropertySource;
	type?: PropertySource;
	/** Maximum total distinct tags per note, including frontmatter and inline tags. */
	limit: number;
	language: string; // "auto" or language code
	supportedLanguages?: readonly string[];
}
export const defaultTagLimit = 6;

/** Compare unprefixed tag values without changing the displayed spelling. */
export function tagKey(value: string) {
	return value.normalize("NFC").toLowerCase();
}

/** Existing tags are never truncated, even if they already exceed the limit. */
export function tagSlots(tags: readonly string[], limit: number) {
	const used = new Set(tags.map(tagKey));
	return Math.max(0, limit - used.size);
}

export interface PropertyNote {
	names?: PropertyNames;
	doc: SearchDocument;
	tags: string[]; // including inline tags, without #
	type?: string;
}
export interface PropertyChange {
	path: string;
	tags: string[];
	type?: string;
}
/** Explanations stay in the preview and are never written to frontmatter. */
export interface TagEvidence {
	value: string;
	source: "examples" | "fragment" | "list" | "phrase";
	examplePaths: string[];
	offset?: number;
	excerpt?: string;
	/** Temporary worker signal, consumed once for the complete preview. */
	weak?: true;
	reviewOnly: boolean;
}
export interface PropertySuggestion extends PropertyChange {
	tagEvidence?: TagEvidence[];
	reason?: "language" | "filled" | "limit" | "none";
}
export interface PropertyIssue {
	path: string;
	reason: "read" | "yaml" | "changed" | "missing" | "write";
}
export interface PropertySession {
	paths: string[];
	read(path: string): Promise<PropertyNote | PropertyIssue>;
	apply(change: PropertyChange): Promise<PropertyIssue | undefined>;
	undo(path: string): Promise<PropertyIssue | undefined>;
	pending(): string[];
}

export interface PropertyRow extends PropertyChange {
	tagEvidence?: TagEvidence[];
	names?: PropertyNames;
	old: string[];
	excerpt: string;
}
export interface PropertyPreview {
	topics?: TopicDraft[];
	noExistingTags?: boolean;
	rows: PropertyRow[];
	skipped: {
		path: string;
		reason: NonNullable<PropertySuggestion["reason"]>;
	}[];
	issues: PropertyIssue[];
	knownTags: Set<string>;
	knownTypes: Set<string>;
	session: PropertySession;
}
export type PropertyProgress = (
	done: number,
	total: number,
	fragments?: number,
	engine?: "WebGPU" | "CPU",
) => void;
export type GenerateProperties = (
	options: PropertyOptions,
	signal: AbortSignal,
	progress: PropertyProgress,
) => Promise<PropertyPreview>;

export function validTag(value: string): boolean {
	return (
		/^[\p{L}\p{M}\p{N}_/-]+$/u.test(value) &&
		!/^\p{N}+$/u.test(value) &&
		!value.startsWith("/") &&
		!value.endsWith("/") &&
		!value.includes("//")
	);
}

export interface TopicDraft {
	names: string[];
	members: { path: string; offsets?: (number | undefined)[] }[];
}
