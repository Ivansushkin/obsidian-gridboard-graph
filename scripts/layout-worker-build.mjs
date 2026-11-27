import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

/** Embed an autonomous local worker and watch all of its bundled dependencies. */
export function layoutWorkerPlugin() {
	return {
		name: "gridboard-layout-worker",
		setup(builder) {
			builder.onLoad(
				{ filter: /[\\/]layout-client\.ts$/ },
				({ path }) => {
					const worker = buildSync({
						entryPoints: [resolve("src/layout-worker.ts")],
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
							'"__GRIDBOARD_LAYOUT_WORKER_SOURCE__"',
							() => JSON.stringify(worker.outputFiles[0].text),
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
