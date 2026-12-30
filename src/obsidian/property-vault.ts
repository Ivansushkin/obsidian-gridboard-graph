import { notePropertyTags } from "../note-properties";
import type { App, TFile } from "obsidian";
import {
	validTag,
	type PropertyIssue,
	type PropertySession,
} from "../ai/property-types";
import { extractFields } from "../search/extract";
import {
	applyProperties,
	readProperties,
	undoProperties,
	UnsafeYaml,
	type PropertyUndo,
} from "./property-yaml";

interface Snapshot {
	file: TFile;
	digest?: string;
	undo?: PropertyUndo;
}

async function digest(text: string) {
	const bytes = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(text),
	);
	return String.fromCharCode(...new Uint8Array(bytes));
}

const conflict = new Error();
const unchanged = new Error();

/** TFile identity follows a rename but never a replacement at the same path. */
export function createPropertySession({
	vault,
	metadataCache,
}: App): PropertySession {
	const notes = new Map<string, Snapshot>(
		vault.getMarkdownFiles().map((file) => [file.path, { file }]),
	);
	const pending = new Set<string>();
	function current(file: TFile) {
		return (
			file.extension.toLowerCase() === "md" &&
			vault.getFileByPath(file.path) === file
		);
	}
	function issue(
		path: string,
		error: unknown,
		reason: PropertyIssue["reason"],
	): PropertyIssue {
		return {
			path,
			reason:
				error instanceof UnsafeYaml
					? "yaml"
					: error === conflict
						? "changed"
						: reason,
		};
	}

	return {
		paths: Array.from(notes.keys()),
		pending: () => Array.from(pending),
		async read(path) {
			const snapshot = notes.get(path);
			if (
				!snapshot ||
				snapshot.file.path !== path ||
				!current(snapshot.file)
			) {
				return { path, reason: "missing" };
			}
			const { file } = snapshot;
			try {
				const text = await vault.cachedRead(file);
				const version = await digest(text);
				if (
					!current(file) ||
					file.path !== path ||
					(snapshot.digest !== undefined &&
						snapshot.digest !== version)
				) {
					return { path, reason: "changed" };
				}
				const { body, fields } = readProperties(text);
				const tags = new Map<string, string>();
				const add = (raw: string) => {
					const tag = raw.replace(/^#/u, "");
					const key = tag.normalize("NFC").toLowerCase();
					if (validTag(tag) && !tags.has(key)) {
						tags.set(key, tag);
					}
				};
				for (const value of notePropertyTags(fields.tags?.values)) {
					add(value);
				}
				const parts = extractFields(path, body, undefined, "md");
				for (const field of parts) {
					if (field.offset !== undefined) {
						field.offset += text.length - body.length;
					}
					if (field.kind === "tag") {
						add(field.text);
					}
				}
				for (const { tag, position } of metadataCache.getFileCache(file)
					?.tags ?? []) {
					if (
						text.slice(
							position.start.offset,
							position.end.offset,
						) === tag
					) {
						add(tag);
					}
				}
				snapshot.digest = version;
				return {
					doc: { path, kind: "file", fields: parts },
					names: { tags: fields.tags?.name, type: fields.type?.name },
					tags: [...tags.values()],
					type: fields.type?.values[0],
				};
			} catch (error) {
				return issue(path, error, "read");
			}
		},
		async apply(change) {
			const { path } = change;
			const snapshot = notes.get(path);
			if (!snapshot || !current(snapshot.file)) {
				return { path, reason: "missing" };
			}
			if (
				snapshot.undo ||
				!snapshot.digest ||
				snapshot.file.path !== path ||
				(!change.tags.length && !change.type)
			) {
				return { path, reason: "changed" };
			}
			const { file } = snapshot;
			let reason: PropertyIssue["reason"] = "read";
			try {
				// Digest outside the synchronous process callback. Compare all bytes again inside it.
				const source = await vault.read(file);
				if ((await digest(source)) !== snapshot.digest) {
					return { path, reason: "changed" };
				}
				const updated = applyProperties(source, change);
				reason = "write";
				await vault.process(file, (text) => {
					if (
						!current(file) ||
						file.path !== path ||
						text !== source
					) {
						throw conflict;
					}
					return updated.text;
				});
				snapshot.undo = updated.undo;
				pending.add(path);
				return undefined;
			} catch (error) {
				return issue(path, error, reason);
			}
		},
		async undo(path) {
			const snapshot = notes.get(path);
			if (!snapshot?.undo) {
				return undefined;
			}
			const { file, undo } = snapshot;
			if (!current(file)) {
				return { path, reason: "missing" };
			}
			const currentPath = file.path;
			try {
				await vault.process(file, (text) => {
					if (file.path !== currentPath || !current(file)) {
						throw conflict;
					}
					const updated = undoProperties(text, undo);
					if (updated === text) {
						throw unchanged;
					}
					return updated;
				});
			} catch (error) {
				if (error !== unchanged) {
					return issue(path, error, "write");
				}
			}
			pending.delete(path);
			snapshot.undo = undefined;
			return undefined;
		},
	};
}
