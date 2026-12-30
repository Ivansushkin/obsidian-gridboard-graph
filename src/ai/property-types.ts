import type { PropertyNames } from "../note-properties";
import type { SearchDocument } from "../search/types";

export interface PropertySource {
	mode: "auto" | "existing" | "only" | "more";
	values: string[];
}
export interface PropertyOptions {
	tags?: PropertySource;
	type?: PropertySource;
	limit: number;
	language: string; // "auto" or language code
	supportedLanguages?: readonly string[];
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
export interface PropertySuggestion extends PropertyChange {
	reason?: "language" | "filled" | "none";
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
	names?: PropertyNames;
	old: string[];
	excerpt: string;
}
export interface PropertyPreview {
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
export type GenerateProperties = (
	options: PropertyOptions,
	signal: AbortSignal,
	progress: (done: number, total: number) => void,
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
