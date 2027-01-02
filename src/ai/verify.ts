import {
	VOCABULARY,
	DIMENSIONS,
	TABLE_BYTES,
	TOKEN_LIMIT,
	ModelFailure,
	type ModelFile,
} from "./manifest";

/** Authenticate the exact bytes before interpreting any model metadata. */
export async function verify(
	file: ModelFile,
	bytes: ArrayBuffer,
): Promise<void> {
	if (bytes.byteLength !== file.size) {
		throw new ModelFailure("aiInvalid");
	}
	const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
	if (
		hash.some(
			(value, i) =>
				value !== parseInt(file.sha256.slice(2 * i, 2 * i + 2), 16),
		)
	) {
		throw new ModelFailure("aiInvalid");
	}
	if (file.model === "bge") {
		// The file hash pins the exact tokenizer, architecture and quantization.
		if (new DataView(bytes).getUint32(0) !== 0x47475546) {
			throw new ModelFailure("aiInvalid");
		}
		return;
	}
	const decode = (start: number, end: number) =>
		JSON.parse(new TextDecoder().decode(bytes.slice(start, end))) as Record<
			string,
			unknown
		>;
	if (file.name === "tokenizer.json") {
		return;
	}
	if (file.name === "config.json") {
		const config = decode(0, bytes.byteLength);
		if (
			config.embedding_dtype !== "int8" ||
			config.normalize !== true ||
			config.max_length !== TOKEN_LIMIT
		) {
			throw new ModelFailure("aiInvalid");
		}
		return;
	}
	const length = Number(new DataView(bytes).getBigUint64(0, true));
	if (length !== bytes.byteLength - 8 - TABLE_BYTES) {
		throw new ModelFailure("aiInvalid");
	}
	const table = decode(8, 8 + length).embeddings as Record<string, unknown>;
	if (
		table.dtype !== "I8" ||
		JSON.stringify(table.shape) !==
			JSON.stringify([VOCABULARY, DIMENSIONS]) ||
		JSON.stringify(table.data_offsets) !== JSON.stringify([0, TABLE_BYTES])
	) {
		throw new ModelFailure("aiInvalid");
	}
}
