import type { VectorEntry } from "./client";
import type { BgeEncoder } from "./bge";
import { BGE_ENCODING } from "./manifest";
import { prepareExcerpt, sentences } from "./search-excerpt";
import type { SearchDocument, SearchMatch } from "../search/types";

// Bound background work on long notes. The scorer can still select any
// sentence in the original document, including ones outside this prefix.
const PREFIX = 48;
const VERSION = 1;
const WIDTH = BGE_ENCODING.dimensions;
export const SENTENCE_BUDGET = 8192;
const RECENT_FILES = 64;

/** Stored on a checked vector entry under its existing vault, model and file revision. */
export interface SentencePack {
	version: number;
	fingerprint: string;
	bytes: Int8Array;
	scales: Float32Array;
}

export function usablePack(
	value: SentencePack | undefined,
): value is SentencePack {
	return (
		!!value &&
		value.version === VERSION &&
		typeof value.fingerprint === "string" &&
		value.fingerprint.length === 32 &&
		value.scales instanceof Float32Array &&
		value.scales.length <= PREFIX &&
		value.bytes instanceof Int8Array &&
		value.bytes.length === value.scales.length * WIDTH &&
		value.scales.every((s) => Number.isFinite(s) && s > 0)
	);
}

/** Fingerprint the actual ordered split so a stale entry cannot attach vectors to other text. */
async function prefix(parts: Iterable<{ text: string }>) {
	const unique = new Set<string>();
	for (const { text } of parts) {
		unique.add(text);
		if (unique.size === PREFIX) {
			break;
		}
	}
	const texts = [...unique];
	const bytes = new TextEncoder().encode(JSON.stringify(texts));
	const hash = await crypto.subtle.digest("SHA-256", bytes);
	return { texts, fingerprint: String.fromCharCode(...new Uint8Array(hash)) };
}

function pack(vectors: readonly Float32Array[]) {
	const bytes = new Int8Array(WIDTH * vectors.length);
	const scales = new Float32Array(vectors.length);
	for (const [i, vector] of vectors.entries()) {
		const scale =
			vector.reduce((peak, x) => Math.max(peak, Math.abs(x)), 0) / 127;
		scales[i] = scale;
		for (let j = 0; j < WIDTH; j++) {
			bytes[i * WIDTH + j] = Math.round(vector[j]! / scale);
		}
	}
	return { bytes, scales };
}

function unpack(
	{ bytes, scales }: Pick<SentencePack, "bytes" | "scales">,
	i: number,
) {
	return Float32Array.from(
		bytes.subarray(i * WIDTH, (i + 1) * WIDTH),
		(x) => x * scales[i]!,
	);
}

/** The worker retains only compact vectors in its index. Cache writes are optional. */
export async function warmSentences(
	encoder: BgeEncoder,
	index: Map<string, VectorEntry>,
	docs: { doc: SearchDocument; stamp: string }[],
	budget: number,
) {
	const rows = [];
	for (const { doc, stamp } of docs) {
		const entry = index.get(doc.path);
		if (!entry || entry.stamp !== stamp || entry.sentences) {
			continue;
		}
		const group = await prefix(sentences(doc));
		const slots = Math.max(1, group.texts.length);
		if (slots > budget) {
			break;
		}
		budget -= slots;
		rows.push({ entry, ...group });
	}
	const inputs = rows.flatMap(({ texts }) => texts);
	const vectors = await encoder.evaluate(() =>
		inputs.map((text) => encoder.encode(text, "document")!),
	);
	let offset = 0;
	const updated: VectorEntry[] = [];
	for (const { entry, texts, fingerprint } of rows) {
		const end = offset + texts.length;
		if (index.get(entry.path) === entry) {
			entry.sentences = {
				version: VERSION,
				fingerprint,
				...pack(vectors.slice(offset, end)),
			};
			updated.push(entry);
		}
		offset = end;
	}
	return updated;
}

/** Cache misses are still ranked by BGE. Reuse at most one shortlist per recent file in RAM. */
export class ExcerptCache {
	private readonly recent = new Map<
		string,
		Map<string, ReturnType<typeof pack>>
	>();
	remove(path: string) {
		this.recent.delete(path);
	}
	async select(
		encoder: BgeEncoder,
		index: Map<string, VectorEntry>,
		doc: SearchDocument,
		query: string,
		anchor?: SearchMatch,
	) {
		const entry = index.get(doc.path);
		const prepared = usablePack(entry?.sentences)
			? entry.sentences
			: undefined;
		const parts = Array.from(sentences(doc));
		const score = prepareExcerpt(parts, query, anchor);
		const group = prepared
			? await prefix(parts).catch(() => undefined)
			: undefined;
		if (index.get(doc.path) !== entry) {
			return;
		}
		const texts =
			prepared &&
			group &&
			prepared.fingerprint === group.fingerprint &&
			prepared.scales.length === group.texts.length
				? group.texts
				: undefined;
		const recent = this.recent.get(doc.path);
		const shortlist = new Map<string, ReturnType<typeof pack>>();
		const span = await encoder.evaluate(() =>
			score({
				dimensions: WIDTH,
				encode(text, role) {
					if (role === "query") {
						return encoder.encode(text, role);
					}
					if (prepared && texts) {
						const i = texts.indexOf(text);
						if (i >= 0) {
							return unpack(prepared, i);
						}
					}
					const previous = recent?.get(text);
					if (previous) {
						shortlist.set(text, previous);
						return unpack(previous, 0);
					}
					const vector = encoder.encode(text, role);
					if (vector) {
						// Rank the same representation before and after the cache warms.
						const packed = pack([vector]);
						shortlist.set(text, packed);
						return unpack(packed, 0);
					}
					return undefined;
				},
			}),
		);
		if (entry && shortlist.size && index.get(doc.path) === entry) {
			this.recent.delete(doc.path);
			this.recent.set(doc.path, shortlist);
			if (this.recent.size > RECENT_FILES) {
				this.recent.delete(this.recent.keys().next().value!);
			}
		}
		return index.get(doc.path) === entry ? span : undefined;
	}
}
