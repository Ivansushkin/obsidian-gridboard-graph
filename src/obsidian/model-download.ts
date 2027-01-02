import type { RequestUrlParam, RequestUrlResponse } from "obsidian";
import { MODEL_BUNDLES, ModelFailure, type ModelFile } from "../ai/manifest";

type Request = (
	params: RequestUrlParam,
) => Promise<Pick<RequestUrlResponse, "arrayBuffer" | "status" | "headers">>;
const CHUNK = 4 * 1024 * 1024;

/** Stop awaiting an Obsidian request immediately on cancellation. Its late response is discarded. */
async function read(
	request: Request,
	params: RequestUrlParam,
	signal: AbortSignal,
) {
	signal.throwIfAborted();
	let timer: number | undefined;
	let cancel: () => void = () => {};
	try {
		return await Promise.race([
			new Promise<never>((_, reject) => {
				cancel = () => reject(new ModelFailure("aiNetwork"));
				timer = window.setTimeout(cancel, 90000);
				signal.addEventListener("abort", cancel, { once: true });
			}),
			request(params),
		]);
	} catch {
		throw new ModelFailure("aiNetwork");
	} finally {
		window.clearTimeout(timer);
		signal.removeEventListener("abort", cancel);
	}
}

/** Read one pinned file, accepting a full response only for its very first range. */
export function createDownload(request: Request) {
	return async function download(
		file: ModelFile,
		signal: AbortSignal,
		onBytes: (received: number) => void,
	): Promise<ArrayBuffer> {
		const model = MODEL_BUNDLES[file.model];
		const url = model.url + "/resolve/" + model.revision + "/" + file.name;
		let buffer: Uint8Array<ArrayBuffer> | undefined;
		for (let start = 0; start < file.size; start += CHUNK) {
			const end = Math.min(start + CHUNK, file.size) - 1;
			const response = await read(
				request,
				{
					url,
					throw: false,
					headers:
						file.size > CHUNK
							? { Range: "bytes=" + start + "-" + end }
							: undefined,
				},
				signal,
			);
			signal.throwIfAborted();
			if (response.status === 404 || response.status === 403) {
				throw new ModelFailure("aiMissing");
			}
			if (response.status === 200) {
				if (
					start !== 0 ||
					response.arrayBuffer.byteLength !== file.size
				) {
					throw new ModelFailure("aiInvalid");
				}
				onBytes(file.size);
				return response.arrayBuffer;
			}
			if (response.status !== 206) {
				throw new ModelFailure("aiNetwork");
			}
			const range = Object.entries(response.headers).find(
				([name]) => name.toLowerCase() === "content-range",
			)?.[1];
			if (
				range !== "bytes " + start + "-" + end + "/" + file.size ||
				response.arrayBuffer.byteLength !== end - start + 1
			) {
				throw new ModelFailure("aiInvalid");
			}
			buffer ??= new Uint8Array(file.size);
			buffer.set(new Uint8Array(response.arrayBuffer), start);
			onBytes(end + 1);
		}
		return buffer!.buffer;
	};
}
