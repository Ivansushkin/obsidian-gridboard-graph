import { Tokenizer } from "@huggingface/tokenizers";
import { DIMENSIONS, TABLE_BYTES, TOKEN_LIMIT } from "./manifest";

export function normalize(v: Float32Array) {
	const length = Math.hypot(...v);
	if (!length) {
		return undefined;
	}
	for (let i = 0; i < v.length; i++) {
		v[i] = v[i]! / length;
	}
	return v;
}

export function similarity(a: Float32Array, b: Float32Array) {
	let score = 0;
	for (let i = 0; i < DIMENSIONS; i++) {
		score += a[i]! * b[i]!;
	}
	return score;
}

/** Decode the pinned, verified INT8 table without expanding it to floating point. */
export class BlinkEncoder {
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
