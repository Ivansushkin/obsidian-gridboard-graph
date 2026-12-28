export const modes = ["hybrid", "rerank", "semantic", "fallback"] as const;
export const levels = ["low", "medium", "high"] as const;
export const thresholds = { low: 0.2, medium: 0.25, high: 0.3 };
export interface AiSearchPreferences {
	aiSearchMode: (typeof modes)[number];
	aiSearchWeight: number;
	aiSearchStrictness: (typeof levels)[number];
	aiSearchPreferExact: boolean;
}
export const profiles = {
	precise: {
		aiSearchMode: "rerank",
		aiSearchWeight: 25,
		aiSearchStrictness: "high",
		aiSearchPreferExact: true,
	},
	balanced: {
		aiSearchMode: "hybrid",
		aiSearchWeight: 50,
		aiSearchStrictness: "medium",
		aiSearchPreferExact: true,
	},
	explore: {
		aiSearchMode: "hybrid",
		aiSearchWeight: 75,
		aiSearchStrictness: "low",
		aiSearchPreferExact: false,
	},
} satisfies Record<string, AiSearchPreferences>;
export const profileKeys = Object.keys(profiles) as (keyof typeof profiles)[];
export const weightLimits = { min: 0, max: 100, step: 5 } as const;

export function selectionPatch(
	key: "aiProfile" | "aiMode",
	value: string,
): Partial<AiSearchPreferences> | undefined {
	if (key === "aiProfile") {
		const preset = profileKeys.find((k) => k === value);
		return preset && profiles[preset];
	}
	const mode = modes.find((k) => k === value);
	return mode && { aiSearchMode: mode };
}
export function sameAiOptions(a: AiSearchPreferences, b: AiSearchPreferences) {
	return (
		a.aiSearchMode === b.aiSearchMode &&
		a.aiSearchWeight === b.aiSearchWeight &&
		a.aiSearchStrictness === b.aiSearchStrictness &&
		a.aiSearchPreferExact === b.aiSearchPreferExact
	);
}
export function blends({ aiSearchMode: mode }: AiSearchPreferences) {
	return mode === "hybrid" || mode === "rerank";
}
export function usesModel(options: AiSearchPreferences) {
	return !blends(options) || options.aiSearchWeight > 0;
}
export type ChangeAiSearch = (
	patch: Partial<AiSearchPreferences>,
	scope: number,
) => void;
