import { build, context } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { parseArgs, parseEnv } from "node:util";
import { layoutWorkerPlugin } from "./scripts/layout-worker-build.mjs";

const { values } = parseArgs({
	options: {
		watch: { type: "boolean" },
		vault: { type: "string" },
		"no-install": { type: "boolean" },
	},
});
const output = resolve("build");
const release = join(output, "release");
const entry = resolve("src/main.ts");
const manifest = resolve("manifest.json");
const stylesheet = resolve("styles.css");
const preview = resolve("preview/index.html");
const { id, name } = JSON.parse(readFileSync(manifest, "utf8"));
if (typeof id !== "string" || !/^[a-z]+(?:-[a-z]+)*$/u.test(id)) {
	throw new Error("Invalid plugin ID in manifest.json.");
}

/** Read optional local destinations without exposing configuration contents. */
function readPluginDirs() {
	let source;
	try {
		source = readFileSync(".env", "utf8");
	} catch (error) {
		if (error.code === "ENOENT") {
			return [];
		}
		throw new Error("Could not read the local .env file.");
	}
	const dirs = (parseEnv(source).GRID_GRAPH_PLUGIN_PATHS ?? "")
		.split("\n")
		.map((path) => path.trim())
		.filter(Boolean);
	if (!dirs.every((path) => isAbsolute(path) && basename(path) === id)) {
		throw new Error(
			"Plugin destinations must be absolute directories ending in the plugin ID.",
		);
	}
	return [...new Set(dirs)];
}

const configDir =
	!values["no-install"] && values.vault
		? resolve(values.vault, ".obsidian")
		: undefined;
if (
	configDir &&
	!statSync(configDir, { throwIfNoEntry: false })?.isDirectory()
) {
	throw new Error(
		"Open the test vault in Obsidian before installing the plugin.",
	);
}
const pluginDirs = configDir
	? [join(configDir, "plugins", id)]
	: !values["no-install"] && process.env.CI !== "true"
		? readPluginDirs()
		: [];
if (
	process.env.npm_lifecycle_event === "install:dev" &&
	pluginDirs.length === 0
) {
	throw new Error(
		"Set GRID_GRAPH_PLUGIN_PATHS in .env or pass --vault with a test vault path.",
	);
}

const pluginAssets = {
	name: "gridboard-assets",
	setup(builder) {
		builder.onLoad({ filter: /[\\/]main\.ts$/ }, ({ path }) =>
			path === entry
				? {
						contents: readFileSync(path),
						loader: "ts",
						resolveDir: dirname(path),
						watchFiles: [manifest, stylesheet, preview],
					}
				: undefined,
		);
		builder.onEnd(({ errors }) => {
			if (errors.length > 0) {
				return;
			}
			copyFileSync(manifest, join(release, "manifest.json"));
			copyFileSync(stylesheet, join(release, "styles.css"));
			copyFileSync(stylesheet, join(output, "styles.css"));
			copyFileSync(preview, join(output, "index.html"));
			const installErrors = [];
			for (const pluginDir of pluginDirs) {
				try {
					mkdirSync(pluginDir, { recursive: true });
					for (const file of [
						"main.js",
						"manifest.json",
						"styles.css",
					]) {
						copyFileSync(
							join(release, file),
							join(pluginDir, file),
						);
					}
				} catch (error) {
					installErrors.push({
						text: `Could not install ${name} to ${pluginDir}. The destination may be partially updated. ${String(error)}`,
					});
					continue;
				}
				console.log(`Installed ${name} to ${pluginDir}`);
			}
			return { errors: installErrors };
		});
	},
};

const options = [
	{
		entryPoints: [entry],
		outfile: join(release, "main.js"),
		bundle: true,
		format: "cjs",
		platform: "browser",
		target: "es2022",
		external: ["obsidian"],
		banner: {
			js:
				"/*! yaml\n" +
				readFileSync(resolve("node_modules/yaml/LICENSE"), "utf8") +
				"\n*/",
		},
		logLevel: "info",
		minify: !values.watch,
		sourcemap: values.watch ? "inline" : false,
		plugins: [pluginAssets, layoutWorkerPlugin()],
	},
	{
		entryPoints: ["src/preview.ts"],
		outfile: join(output, "preview.js"),
		bundle: true,
		format: "iife",
		platform: "browser",
		target: "es2022",
		logLevel: "info",
		plugins: [layoutWorkerPlugin()],
	},
];

if (values.watch) {
	for (const option of options) {
		const watcher = await context(option);
		await watcher.watch();
	}
} else {
	const results = await Promise.allSettled(
		options.map((option) => build(option)),
	);
	const failures = results.filter((result) => result.status === "rejected");
	if (failures.length > 0) {
		throw new AggregateError(
			failures.map((result) => result.reason),
			"Grid Board build failed.",
		);
	}
}
