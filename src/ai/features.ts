import { SemanticClient } from "./client";
import type { AiManager } from "./manager";
import { BLINK, MODEL, BLINK_ENCODING, type EncodingProfile } from "./manifest";

export type AiFeature = "search" | "properties";

/** A feature's badge and its worker come from the same model binding. */
export interface FeatureModel {
	name: string;
	encoding: EncodingProfile;
	revision: string;
	languages: readonly string[];
	createClient(
		manager: AiManager,
		id: string,
		onFatal?: () => void,
	): SemanticClient;
	load(manager: AiManager, id: string): ReturnType<AiManager["loadVerified"]>;
}

const blink: FeatureModel = {
	name: MODEL,
	encoding: BLINK_ENCODING,
	revision: BLINK.revision,
	languages: [
		"en",
		"es",
		"de",
		"ja",
		"fr",
		"pt",
		"ru",
		"it",
		"nl",
		"pl",
		"tr",
		"id",
		"zh",
		"fa",
		"cs",
		"vi",
		"ko",
		"ar",
		"uk",
		"hu",
	],
	createClient(manager, id, onFatal) {
		return new SemanticClient(
			onFatal,
			(kind) => manager.beginActivity(kind, id),
			this.encoding,
			manager.scheduler,
		);
	},
	load(manager, id) {
		return manager.loadVerified(id);
	},
};
export const defaultModels: Readonly<Record<AiFeature, FeatureModel>> = {
	search: blink,
	properties: blink,
};
