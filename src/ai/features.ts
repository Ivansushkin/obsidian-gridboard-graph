import { SemanticClient } from "./client";
import { propertyProfile, type PropertyProfile } from "./property-profiles";
import type { AiManager } from "./manager";
import { MODEL_BUNDLES, type ModelKey, type EncodingProfile } from "./manifest";

export type AiFeature = "search" | "properties";

/** A feature's badge and its worker come from the same model binding. */
export interface FeatureModel {
	readonly propertyProfile: PropertyProfile;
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

function model(key: ModelKey): FeatureModel {
	const { name, encoding, revision } = MODEL_BUNDLES[key];
	return {
		propertyProfile: propertyProfile(key),
		name,
		encoding,
		revision,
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
			return manager.loadVerified(id, key);
		},
	};
}
export const modelCatalog: Readonly<Record<ModelKey, FeatureModel>> = {
	blink: model("blink"),
	bge: model("bge"),
};
export const modelKeys: readonly ModelKey[] = (
	Object.keys(modelCatalog) as ModelKey[]
).sort((a, b) => MODEL_BUNDLES[a].size - MODEL_BUNDLES[b].size);

/** Prefer a model already enabled in this scope, never initiate a download. */
export function resolveModel(
	preferred: ModelKey,
	enabled: readonly ModelKey[],
): ModelKey {
	return enabled.includes(preferred) ? preferred : (enabled[0] ?? preferred);
}
export const defaultModels: Readonly<Record<AiFeature, FeatureModel>> = {
	search: modelCatalog.blink,
	properties: modelCatalog.blink,
};
