export const MODEL = "Blink Multilingual";
export const MODEL_URL =
	"https://huggingface.co/minishlab/blink-multilingual-64M-int8";

// The pinned INT8 table stores one byte per dimension.
export const BLINK_ENCODING = {
	adapter: "blink",
	dimensions: 256,
	version: 1,
} as const;
export type EncodingProfile = {
	adapter: "blink";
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
			name: "config.json",
			size: 86,
			sha256: "829feadfefd9a20c0b23995cbc0d946b49c9b52f055580576d9f305facc55280",
		},
		{
			name: "tokenizer.json",
			size: 11647800,
			sha256: "ef35c27d219591f17dede1e0c14f4c5b9ccf5240faad4b1bb24bcbf51470b97d",
		},
		{
			name: "model.safetensors",
			size: 64000088,
			sha256: "728507cfe6788644c6186c18d883c3804468cd14fa317d938a596c12b34df88d",
		},
	],
} as const;
export type ModelFile = (typeof BLINK.files)[number];
export const MODEL_SIZE = BLINK.files.reduce((sum, file) => sum + file.size, 0);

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
