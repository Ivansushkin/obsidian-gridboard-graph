import { MODEL_BUNDLES, type ModelKey } from "./manifest";

type Limits = {
	readonly minExamples: number;
	readonly maxExamples: number;
	readonly minVotes: number;
	readonly share: number;
	readonly nameGap: number;
};

export type TagReview =
	| { readonly rule: "off" }
	| (Limits & { readonly rule: "median" })
	| (Limits & {
			readonly rule: "capped";
			readonly maxScore: number;
			readonly maxName: number;
	  });

export interface PropertyProfile {
	readonly version: number;
	readonly offset: number;
	readonly leaderGap: number;
	readonly review: TagReview;
}

// Keep measured revisions independent of the download manifest. A new
// checkpoint must not silently inherit the previous filtering policy.
const profiles = {
	blink: {
		revision: "6221f95907a4522e78e9e7663ec65bf86edcffa7",
		encodingVersion: 1,
		tags: {
			version: 3,
			offset: 0,
			leaderGap: 0.125,
			review: {
				rule: "capped",
				minExamples: 5,
				maxExamples: 32,
				minVotes: 4,
				share: 0.5,
				maxScore: 0.38,
				maxName: 0.18,
				nameGap: 0,
			},
		},
	},
	bge: {
		revision: "2d48f1737679ad900d5c26c5aad5410e9c70fdca",
		encodingVersion: 1,
		tags: {
			version: 3,
			offset: 0.24,
			leaderGap: 0.03,
			review: {
				rule: "median",
				minExamples: 4,
				maxExamples: 32,
				minVotes: 4,
				share: 0.5,
				nameGap: 0.06,
			},
		},
	},
} as const satisfies Record<
	ModelKey,
	{
		revision: string;
		encodingVersion: number;
		tags: PropertyProfile;
	}
>;

/** Uncalibrated weights retain normal ranking but skip the extra review. */
export function propertyProfile(key: ModelKey): PropertyProfile {
	const profile = profiles[key];
	const bundle = MODEL_BUNDLES[key];
	return profile.revision === bundle.revision &&
		profile.encodingVersion === bundle.encoding.version
		? profile.tags
		: { ...profile.tags, review: { rule: "off" } };
}
