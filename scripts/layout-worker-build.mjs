import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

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
					const attribution =
						kind === "ai"
							? "/*! @huggingface/tokenizers (Apache-2.0)\n" +
								readFileSync(
									resolve(
										"node_modules/@huggingface/tokenizers/LICENSE",
									),
									"utf8",
								) +
								"\n*/\n"
							: "";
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
						contents: readFileSync(path, "utf8").replace(
							'"__GRIDBOARD_' +
								kind.toUpperCase() +
								'_WORKER_SOURCE__"',
							() =>
								JSON.stringify(
									attribution + worker.outputFiles[0].text,
								),
						),
						loader: "ts",
						resolveDir: dirname(path),
						watchFiles: Object.keys(worker.metafile.inputs).map(
							(input) => resolve(input),
						),
					};
				},
			);
		},
	};
}
