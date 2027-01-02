import { buildSync } from "esbuild";
import { readFileSync, statSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { gzipSync } from "node:zlib";

const bgePath = resolve("node_modules/@wllama/wllama/esm/wasm/wllama.wasm");
const licenses = [
	resolve("node_modules/@huggingface/tokenizers/LICENSE"),
	resolve("node_modules/@wllama/wllama/LICENCE"),
	resolve("scripts/licenses/llama-cpp-LICENSE.txt"),
];

function attribution() {
	const [tokenizers, wllama, llama] = licenses.map((path) =>
		readFileSync(path, "utf8").replaceAll("*/", "* /"),
	);
	return (
		"/*! @huggingface/tokenizers (Apache-2.0)\n" +
		tokenizers +
		"\n@wllama/wllama (MIT)\n" +
		wllama +
		"\nllama.cpp (MIT)\n" +
		llama +
		"\n*/\n"
	);
}

let wasm;

/** Recompress the built-in wllama runtime only when the file changes. */
function runtime() {
	const time = statSync(bgePath).mtimeMs;
	if (wasm?.time !== time) {
		wasm = {
			time,
			data: gzipSync(readFileSync(bgePath)).toString("base64"),
		};
	}
	return wasm.data;
}

/** Embed an autonomous local worker and watch all of its bundled dependencies. */
export function layoutWorkerPlugin() {
	return {
		name: "gridboard-workers",
		setup(builder) {
			builder.onLoad(
				{
					filter: /[\\/](?:layout-client|(?:search|ai)[\\/]client)\.ts$/,
				},
				({ path }) => {
					const kind = path.endsWith("layout-client.ts")
						? "layout"
						: basename(dirname(path));
					const notices = kind === "ai" ? attribution() : "";
					const worker = buildSync({
						entryPoints: [
							resolve(
								kind === "layout"
									? "src/layout-worker.ts"
									: "src/" + kind + "/worker.ts",
							),
						],
						bundle: true,
						write: false,
						format: "iife",
						platform: "browser",
						target: "es2022",
						minify: true,
						metafile: true,
					});
					return {
						contents: readFileSync(path, "utf8")
							.replace('"__GRIDBOARD_BGE_WASM__"', () =>
								JSON.stringify(runtime()),
							)
							.replace(
								'"__GRIDBOARD_' +
									kind.toUpperCase() +
									'_WORKER_SOURCE__"',
								() =>
									JSON.stringify(
										notices + worker.outputFiles[0].text,
									),
							),
						loader: "ts",
						resolveDir: dirname(path),
						watchFiles: [
							...Object.keys(worker.metafile.inputs).map(
								(input) => resolve(input),
							),
							...(kind === "ai" ? [bgePath, ...licenses] : []),
						],
					};
				},
			);
		},
	};
}
