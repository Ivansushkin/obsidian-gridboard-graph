export const modes = ["hybrid", "textOnly", "semantic"] as const;
export const levels = ["low", "medium", "high"] as const;
export const thresholds = { low: 0.2, medium: 0.25, high: 0.3 };
export interface AiSearchPreferences {
	aiSearchMode: (typeof modes)[number];
	aiSearchWeight: number;
	aiSearchStrictness: (typeof levels)[number];
	aiSearchPreferExact: boolean;
}
export const defaultAiSearch: AiSearchPreferences = {
	aiSearchMode: "hybrid",
	aiSearchWeight: 50,
	aiSearchStrictness: "medium",
	aiSearchPreferExact: true,
};
export const weightLimits = { min: 0, max: 100, step: 5 } as const;

export function searchMode(value: unknown) {
	return modes.find((mode) => mode === value);
}
export function sameAiOptions(a: AiSearchPreferences, b: AiSearchPreferences) {
	return (
		a.aiSearchMode === b.aiSearchMode &&
		a.aiSearchWeight === b.aiSearchWeight &&
		a.aiSearchStrictness === b.aiSearchStrictness &&
		a.aiSearchPreferExact === b.aiSearchPreferExact
	);
}
export function blendsResults(options: AiSearchPreferences) {
	return options.aiSearchMode === "hybrid" && options.aiSearchWeight > 0;
}
export function usesModel(options: AiSearchPreferences) {
	return options.aiSearchMode === "semantic" || blendsResults(options);
}
export type ChangeAiSearch = (
	patch: Partial<AiSearchPreferences>,
	scope: number,
) => void;
