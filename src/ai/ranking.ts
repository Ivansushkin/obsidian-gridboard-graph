import { comparePaths } from "../layout/model";
import type { SemanticHit } from "../search/types";
import { searchProfiles, type ModelKey } from "./manifest";
import type { VectorEntry } from "./client";
import { similarity } from "./encoder";

/** Compare the strongest independent passage with the global topic, without rewarding repeated mentions. */
export function passageScore(target: Float32Array, entry: VectorEntry) {
	const { vector, passages, scales } = entry;
	const global = vector ? similarity(target, vector) : 0;
	let best = 0,
		passage = 0;
	if (passages && scales) {
		for (let p = 0, offset = 0; p < scales.length; p++) {
			let score = 0;
			for (let j = 0; j < target.length; j++) {
				score += target[j]! * passages[offset++]!;
			}
			score *= scales[p]!;
			if (score > best) {
				best = score;
				passage = p;
			}
		}
	}
	return {
		similarity: Math.max(global, 0.85 * best + 0.15 * global),
		passage,
	};
}

/** Rank files before the list or quote card filters visible paths and applies its limit. */
export function rankSemantic(
	target: Float32Array | undefined,
	entries: Iterable<VectorEntry>,
	model: ModelKey = "blink",
) {
	const hits: SemanticHit[] = [];
	if (!target) {
		return hits;
	}
	const { candidate } = searchProfiles[model];
	for (const entry of entries) {
		const score = passageScore(target, entry);
		if (score.similarity >= candidate) {
			hits.push({ path: entry.path, stamp: entry.stamp, ...score });
		}
	}
	return hits.sort(
		(a, b) => b.similarity - a.similarity || comparePaths(a.path, b.path),
	);
}
