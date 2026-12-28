import { comparePaths } from "../layout/model";
import type { SemanticHit } from "../search/types";
import { thresholds } from "../settings/ai-search";
import type { VectorEntry } from "./client";
import { similarity } from "./encoder";

/** Leave the result limit to the merge, after filtering by visible paths and mode. */
export function rankSemantic(
	target: Float32Array | undefined,
	entries: Iterable<VectorEntry>,
) {
	const hits: SemanticHit[] = [];
	if (!target) {
		return hits;
	}
	for (const { path, stamp, vector } of entries) {
		if (vector) {
			const score = similarity(target, vector);
			if (score >= thresholds.low) {
				hits.push({ path, stamp, similarity: score });
			}
		}
	}
	return hits.sort(
		(a, b) => b.similarity - a.similarity || comparePaths(a.path, b.path),
	);
}
