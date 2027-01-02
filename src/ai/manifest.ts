export const MODEL = "Blink Multilingual";
export const MODEL_URL =
	"https://huggingface.co/minishlab/blink-multilingual-64M-int8";

export type ModelKey = "blink" | "bge";

/** Only Blink uses a separate threshold for voting in the hybrid ranking. */
export const searchProfiles = {
	blink: {
		candidate: 0.2,
		minimum: 0.25,
		weight: 0.5,
		question: 0.75,
		confident: 0.95,
	},
	bge: { candidate: 0.3 },
} as const;

export const installFields = {
	blink: "aiEnabledInstallId",
	bge: "aiBgeInstallId",
} as const satisfies Record<ModelKey, string>;

export const alternateModel = {
	blink: "bge",
	bge: "blink",
} as const satisfies Record<ModelKey, ModelKey>;

export const BGE_ENCODING = {
	adapter: "bge",
	dimensions: 1024,
	version: 1,
} as const;
export const BGE_FILE = {
	model: "bge",
	name: "bge-m3-Q8_0.gguf",
	size: 634553760,
	sha256: "950f4a8e5e19477a6d3c26d2f162233c20002c601f75e4b002e3239997821167",
} as const;

// The pinned INT8 table stores one byte per dimension.
export const BLINK_ENCODING = {
	adapter: "blink",
	dimensions: 256,
	version: 1,
} as const;
export type EncodingProfile = {
	adapter: ModelKey;
	dimensions: number;
	version: number;
};
export const VOCABULARY = 250_000;
export const DIMENSIONS = BLINK_ENCODING.dimensions;
export const TABLE_BYTES = VOCABULARY * DIMENSIONS;
export const TOKEN_LIMIT = 8192;

// Pin data and checksums together. Never resolve "main" or fetch executable code.
export const BLINK = {
	revision: "6221f95907a4522e78e9e7663ec65bf86edcffa7",
	files: [
		{
			model: "blink",
			name: "config.json",
			size: 86,
			sha256: "829feadfefd9a20c0b23995cbc0d946b49c9b52f055580576d9f305facc55280",
		},
		{
			model: "blink",
			name: "tokenizer.json",
			size: 11647800,
			sha256: "ef35c27d219591f17dede1e0c14f4c5b9ccf5240faad4b1bb24bcbf51470b97d",
		},
		{
			model: "blink",
			name: "model.safetensors",
			size: 64000088,
			sha256: "728507cfe6788644c6186c18d883c3804468cd14fa317d938a596c12b34df88d",
		},
	],
} as const;

export type ModelFile = (typeof BLINK.files)[number] | typeof BGE_FILE;
export const MODEL_SIZE = BLINK.files.reduce((sum, file) => sum + file.size, 0);
export interface ModelBundle {
	readonly name: string;
	readonly url: string;
	readonly revision: string;
	readonly files: readonly ModelFile[];
	readonly size: number;
	readonly encoding: EncodingProfile;
}

export const MODEL_BUNDLES: Readonly<Record<ModelKey, ModelBundle>> = {
	blink: {
		...BLINK,
		name: MODEL,
		url: MODEL_URL,
		size: MODEL_SIZE,
		encoding: BLINK_ENCODING,
	},
	bge: {
		name: "BGE-M3 Q8",
		url: "https://huggingface.co/gpustack/bge-m3-GGUF",
		revision: "2d48f1737679ad900d5c26c5aad5410e9c70fdca",
		files: [BGE_FILE],
		size: BGE_FILE.size,
		encoding: BGE_ENCODING,
	},
};

export type ModelError =
	| "aiNetwork"
	| "aiMissing"
	| "aiInvalid"
	| "aiQuota"
	| "aiStorage"
	| "aiPreference";
export class ModelFailure extends Error {
	constructor(readonly key: ModelError) {
		super(key);
	}
}
