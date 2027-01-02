import type { Bundle } from "./store";
import type { EncodingProfile } from "./manifest";
import { Tokenizer } from "@huggingface/tokenizers";
import { DIMENSIONS, TABLE_BYTES, TOKEN_LIMIT } from "./manifest";

export type EncodingRole = "query" | "document" | "label";
/** Encoders return unit vectors in a shared space. Roles may have different tokenization. */
export interface TextEncoderModel {
	readonly dimensions: number;
	readonly adapter?: EncodingProfile["adapter"];
	readonly maxPassageChars?: number;
	encode(text: string, role?: EncodingRole): Float32Array | undefined;
}

export function normalize(v: Float32Array) {
	const length = Math.hypot(...v);
	if (!length || !Number.isFinite(length)) {
		return undefined;
	}
	for (let i = 0; i < v.length; i++) {
		v[i] = v[i]! / length;
	}
	return v;
}

export function similarity(a: Float32Array, b: Float32Array) {
	if (a.length !== b.length) {
		throw new Error("Incompatible embedding dimensions");
	}
	let score = 0;
	for (let i = 0; i < a.length; i++) {
		score += a[i]! * b[i]!;
	}
	return score;
}

/** Decode the pinned, verified INT8 table without expanding it to floating point. */
export class BlinkEncoder implements TextEncoderModel {
	readonly adapter = "blink";
	readonly dimensions = DIMENSIONS;
	readonly maxPassageChars = TOKEN_LIMIT;
	private readonly tokenizer: Tokenizer;
	private readonly table: Int8Array;
	constructor(config: object, bytes: ArrayBuffer) {
		this.tokenizer = new Tokenizer(config, {});
		this.table = new Int8Array(bytes, bytes.byteLength - TABLE_BYTES);
	}
	tokens(text: string) {
		// Model2Vec bounds input by Unicode code points before the token limit.
		if (text.length > 32768) {
			text = Array.from(text.slice(0, 65536)).slice(0, 32768).join("");
		}
		return this.tokenizer
			.encode(text, { add_special_tokens: false })
			.ids.filter((id) => id !== 1)
			.slice(0, TOKEN_LIMIT);
	}
	encode(text: string) {
		const v = new Float32Array(DIMENSIONS);
		for (const id of this.tokens(text)) {
			for (let i = 0; i < DIMENSIONS; i++) {
				v[i] = v[i]! + this.table[id * DIMENSIONS + i]!;
			}
		}
		return normalize(v);
	}
}

/** The worker only accepts built-in providers and a locally verified model bundle. */
const providers = {
	blink: async (bundle) =>
		new BlinkEncoder(
			JSON.parse(await bundle.get("tokenizer.json")!.text()) as object,
			await bundle.get("model.safetensors")!.arrayBuffer(),
		),
	bge: async (bundle, wasm) => {
		if (!wasm) {
			throw new Error("Missing embedded wllama runtime");
		}
		const { BgeEncoder } = await import("./bge");
		return BgeEncoder.open(bundle, wasm);
	},
} satisfies Record<
	EncodingProfile["adapter"],
	(bundle: Bundle, wasm?: string) => Promise<TextEncoderModel>
>;

export async function createEncoder(
	profile: EncodingProfile,
	bundle: Bundle,
	wasm?: string,
) {
	const encoder = await providers[profile.adapter](bundle, wasm);
	if (encoder.dimensions !== profile.dimensions) {
		throw new Error("Invalid model dimensions");
	}
	return encoder;
}
