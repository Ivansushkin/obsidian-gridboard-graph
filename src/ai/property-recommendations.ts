import type { TagReview } from "./property-profiles";
import { tagKey, type PropertySuggestion } from "./property-types";

type Row = Pick<PropertySuggestion, "tags" | "tagEvidence">;

export function recommendedTags({ tags, tagEvidence }: Row) {
	return tags.filter(
		(value) => !tagEvidence?.some((e) => e.value === value && e.reviewOnly),
	);
}

/** Count the original recommendations once, then discard weak mass matches
 * together with their explanations. Keep explicit manual choices untouched. */
export function finalizeTagReview(rows: readonly Row[], rule: TagReview) {
	if (
		rule.rule === "off" ||
		!rows.some((row) => row.tagEvidence?.some((e) => e.weak))
	) {
		return;
	}
	const counts = new Map<string, number>();
	let eligible = 0;
	for (const row of rows) {
		const tags = new Set(recommendedTags(row).map(tagKey));
		if (tags.size) {
			eligible++;
		}
		for (const tag of tags) {
			counts.set(tag, (counts.get(tag) ?? 0) + 1);
		}
	}
	const threshold = Math.max(rule.minVotes, eligible * rule.share);
	for (const row of rows) {
		if (!row.tagEvidence?.some((e) => e.weak)) {
			continue;
		}
		const rejected = new Set<string>();
		for (const evidence of row.tagEvidence) {
			if (!evidence.weak) {
				continue;
			}
			delete evidence.weak;
			if (
				!evidence.reviewOnly &&
				(counts.get(tagKey(evidence.value)) ?? 0) >= threshold
			) {
				rejected.add(evidence.value);
			}
		}
		if (rejected.size) {
			row.tags = row.tags.filter((tag) => !rejected.has(tag));
			row.tagEvidence = row.tagEvidence.filter(
				(e) => !rejected.has(e.value),
			);
		}
	}
}
