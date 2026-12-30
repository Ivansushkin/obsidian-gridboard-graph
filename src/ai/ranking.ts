import { comparePaths } from "../layout/model";
import type { SemanticHit } from "../search/types";
import { thresholds } from "../settings/ai-search";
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

/** Leave the result limit to the merge, after filtering by visible paths and mode. */
export function rankSemantic(
	target: Float32Array | undefined,
	entries: Iterable<VectorEntry>,
) {
	const hits: SemanticHit[] = [];
	if (!target) {
		return hits;
	}
	for (const entry of entries) {
		const score = passageScore(target, entry);
		if (score.similarity >= thresholds.low) {
			hits.push({ path: entry.path, stamp: entry.stamp, ...score });
		}
	}
	return hits.sort(
		(a, b) => b.similarity - a.similarity || comparePaths(a.path, b.path),
	);
}
