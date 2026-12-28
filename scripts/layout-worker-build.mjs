import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

/** Embed an autonomous local worker and watch all of its bundled dependencies. */
export function layoutWorkerPlugin() {
	return {
		name: "gridboard-workers",
		setup(builder) {
			builder.onLoad(
				{ filter: /[\\/](?:layout-client|search[\\/]client)\.ts$/ },
				({ path }) => {
					const search = !path.endsWith("layout-client.ts");
					const worker = buildSync({
						entryPoints: [
							resolve(
								search
									? "src/search/worker.ts"
									: "src/layout-worker.ts",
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
							search
								? '"__GRIDBOARD_SEARCH_WORKER_SOURCE__"'
								: '"__GRIDBOARD_LAYOUT_WORKER_SOURCE__"',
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
