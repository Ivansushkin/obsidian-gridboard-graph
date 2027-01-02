import { Wllama } from "@wllama/wllama";
import { normalize, type EncodingRole, type TextEncoderModel } from "./encoder";
import { BGE_ENCODING, BGE_FILE } from "./manifest";
import type { Bundle } from "./store";

const SLOTS = 24;
const SHORT_INPUT = 180;
const MICRO_BATCH = 2048;
const CONTEXT = 8192;
type Input = { key: string; fingerprint?: string };

type Task = "search" | "classification" | "clustering";
type Vector = Float32Array;
interface Pass {
	vectors: Map<string, Vector>;
	missing?: Set<string>;
}

/** Exclude software adapters before loading a hardware backend. */
async function hasHardwareGpu() {
	const { gpu } = navigator as Navigator & {
		gpu?: {
			requestAdapter(): Promise<{
				info?: { isFallbackAdapter?: boolean };
				isFallbackAdapter?: boolean;
			} | null>;
		};
	};
	const adapter = await gpu?.requestAdapter();
	return (
		!!adapter &&
		!adapter.info?.isFallbackAdapter &&
		!adapter.isFallbackAdapter
	);
}

/** Unpack the pinned SIMD runtime in the worker without resolving a URL. */
async function unpack(packed: string) {
	const bytes = atob(packed);
	const data = new Uint8Array(bytes.length);
	for (let i = 0; i < bytes.length; i++) {
		data[i] = bytes.charCodeAt(i);
	}
	const stream = new Blob([data])
		.stream()
		.pipeThrough(new DecompressionStream("gzip"));
	return new Response(stream).arrayBuffer();
}

/** Use a local WASM blob only. The optional compatibility CDN and model
 * downloader must never run inside the plugin. */
async function createSession(model: Blob, wasm: Blob, gpu: boolean) {
	const url = URL.createObjectURL(wasm);
	let offloaded = false;
	const observe = (...args: unknown[]) => {
		if (
			args.some(
				(v) =>
					typeof v === "string" &&
					/offloaded [1-9]\d*\/\d+ layers to GPU/.test(v),
			)
		) {
			offloaded = true;
		}
	};
	const runtime = new Wllama(
		{ default: url },
		{
			logger: {
				log: observe,
				debug: observe,
				warn: observe,
				error: observe,
			},
		},
	);
	// Only the unused second argument is deprecated in 4.1.0. Passing null disables CDN code.
	// eslint-disable-next-line @typescript-eslint/no-deprecated
	runtime.setCompat(null);
	try {
		await runtime.loadModel([model], {
			embeddings: true,
			pooling_type: "cls",
			n_ctx: CONTEXT,
			n_threads: 1,
			n_gpu_layers: gpu ? 99999 : 0,
			token_embd_on_gpu: gpu,
			no_kv_offload: !gpu,
			n_batch: MICRO_BATCH,
			n_ubatch: MICRO_BATCH,
			n_parallel: SLOTS,
		});
		if (
			runtime.getModelMetadata().hparams.nEmbd !== BGE_ENCODING.dimensions
		) {
			throw new Error("Unexpected BGE-M3 dimensions");
		}
		return { runtime, accelerated: gpu && offloaded, gpu };
	} catch (error) {
		if (runtime.isModelLoaded()) {
			await runtime.exit().catch(() => {});
		}
		throw error;
	} finally {
		URL.revokeObjectURL(url);
	}
}

/** Dense CLS embeddings use the same unprefixed input for queries and notes. */
export class BgeEncoder implements TextEncoderModel {
	readonly adapter = "bge";
	readonly dimensions = BGE_ENCODING.dimensions;
	readonly maxPassageChars = 8192;
	private pass?: Pass;
	private query?: { key: string; vector: Vector };
	private tail = Promise.resolve();
	private readonly examples = new Map<string, Vector>();
	onBatch?: (size: number, gpu: boolean) => void;
	task: Task = "search";
	private constructor(
		private session: Awaited<ReturnType<typeof createSession>>,
		private readonly model: Blob,
		private readonly wasm: Blob,
	) {}

	static async open(bundle: Bundle, packed: string) {
		const model = bundle.get(BGE_FILE.name);
		if (!model) {
			throw new Error("Missing BGE-M3 weights");
		}
		const wasm = new Blob([await unpack(packed)], {
			type: "application/wasm",
		});
		const accelerated = (await hasHardwareGpu().catch(() => false))
			? await createSession(model, wasm, true).catch(() => undefined)
			: undefined;
		return new BgeEncoder(
			accelerated ?? (await createSession(model, wasm, false)),
			model,
			wasm,
		);
	}

	private async batch(run: () => Promise<boolean>) {
		const job = this.tail.then(run);
		this.tail = job.then(
			() => {},
			() => {},
		);
		return job;
	}

	private async fingerprint(data: BufferSource) {
		const digest = await crypto.subtle.digest("SHA-256", data);
		return String.fromCharCode(...new Uint8Array(digest));
	}
	encode(text: string, role: EncodingRole = "document") {
		if (!text.trim()) {
			return undefined;
		}
		const key = text.slice(0, 32768);
		if (this.query?.key === key) {
			this.pass?.vectors.set(key, this.query.vector);
			return this.query.vector;
		}
		const vector = this.pass?.vectors.get(key);
		if (!vector) {
			if (!this.pass?.missing) {
				throw new Error("Unprepared embedding");
			}
			this.pass.missing.add(key);
		} else if (role === "query" && this.task === "search") {
			this.query = { key, vector };
		}
		return vector;
	}

	/** Replay read-only scoring until every requested input has a real vector.
	 * Operations that mutate examples must supply a separate read-only plan.
	 * No pass is active across an await, including concurrent index and query work. */
	async evaluate<T>(
		work: () => T,
		plan?: () => void,
		onBatch = this.onBatch,
	): Promise<T> {
		const vectors = new Map<string, Vector>();
		for (;;) {
			const missing = new Set<string>();
			this.pass = { vectors, missing };
			try {
				if (plan) {
					plan();
				} else {
					const result = work();
					if (!missing.size) {
						return result;
					}
				}
			} finally {
				this.pass = undefined;
			}
			await this.fill(missing, vectors, onBatch);
			if (plan) {
				this.pass = { vectors };
				try {
					return work();
				} finally {
					this.pass = undefined;
				}
			}
		}
	}

	private async fill(
		missing: Set<string>,
		vectors: Map<string, Float32Array>,
		onBatch: BgeEncoder["onBatch"],
	) {
		const pending: Input[] = [];
		const utf8 = new TextEncoder();
		for (const key of missing) {
			const fingerprint =
				this.task === "classification"
					? await this.fingerprint(utf8.encode(key))
					: undefined;
			const cached = fingerprint && this.examples.get(fingerprint);
			if (cached) {
				vectors.set(key, cached);
			} else {
				pending.push({ key, fingerprint });
			}
		}
		pending.sort((a, b) => a.key.length - b.key.length);
		for (let i = 0; i < pending.length;) {
			// Group short labels. Bound non-preemptible work for document windows.
			const short = pending[i]!.key.length <= SHORT_INPUT;
			let end = i + 1;
			while (
				end < pending.length &&
				end - i < (short ? SLOTS : 2) &&
				(!short || pending[end]!.key.length <= SHORT_INPUT)
			) {
				end++;
			}
			const inputs = pending.slice(i, end);
			const gpu = await this.batch(async () => {
				let output: Float32Array[];
				try {
					output = await this.infer(inputs);
				} catch (error) {
					if (!this.session.gpu) {
						throw error;
					}
					await this.session.runtime.exit().catch(() => {});
					this.session = await createSession(
						this.model,
						this.wasm,
						false,
					);
					output = await this.infer(inputs);
				}
				for (const [j, item] of inputs.entries()) {
					const vector = output[j]!;
					vectors.set(item.key, vector);
					if (item.fingerprint && this.examples.size < 3072) {
						this.examples.set(item.fingerprint, vector);
					}
				}
				return this.session.accelerated;
			});
			onBatch?.(inputs.length, gpu);
			i = end;
			if (i < pending.length) {
				await new Promise<void>((resolve) =>
					self.setTimeout(resolve, 0),
				);
			}
		}
	}

	private async infer(inputs: Input[]) {
		const { runtime } = this.session;
		// A non-causal sequence must fit a single microbatch including CLS and EOS.
		const text = inputs.map((item) => item.key);
		if (text.every((s) => s.length <= MICRO_BATCH / 3)) {
			return this.embeddings(text);
		}
		const rows: number[][] = [];
		for (const s of text) {
			rows.push(await runtime.tokenize(s, { addSpecial: true }));
		}
		if (rows.every((tokens) => tokens.length <= MICRO_BATCH)) {
			return this.embeddings(rows);
		}
		// Keep the tail of long property examples. Each window needs its own
		// CLS and EOS, and contributes in proportion to its content length.
		const output: Float32Array[] = [];
		for (const row of rows) {
			const limit = Math.min(row.length - 1, CONTEXT - 1);
			const sum = new Float32Array(this.dimensions);
			for (let start = 1; start < limit; start += MICRO_BATCH - 2) {
				const part = row.slice(
					start,
					Math.min(limit, start + MICRO_BATCH - 2),
				);
				const [v] = await this.embeddings([
					[row[0]!, ...part, row.at(-1)!],
				]);
				for (let j = 0; j < sum.length; j++) {
					sum[j] = sum[j]! + v![j]! * part.length;
				}
			}
			const vector = normalize(sum);
			if (!vector) {
				throw new Error("Invalid BGE-M3 window centroid");
			}
			output.push(vector);
		}
		return output;
	}

	private async embeddings(input: string[] | number[][]) {
		const { runtime } = this.session;
		const { data } = await runtime.createEmbedding({
			input,
			encoding_format: "float",
		});
		if (data.length !== input.length) {
			throw new Error("Missing BGE-M3 embedding");
		}
		return data.map(({ embedding, index }, i) => {
			if (
				index !== i ||
				typeof embedding === "string" ||
				embedding.length !== this.dimensions
			) {
				throw new Error("Unexpected BGE-M3 output");
			}
			const vector = normalize(Float32Array.from(embedding));
			if (!vector) {
				throw new Error("Invalid BGE-M3 vector");
			}
			return vector;
		});
	}
}
