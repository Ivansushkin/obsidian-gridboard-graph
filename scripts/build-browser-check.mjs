import { build } from "esbuild";
import { copyFileSync } from "node:fs";
import { layoutWorkerPlugin } from "./layout-worker-build.mjs";

// This harness serves synthetic fixtures only, without Obsidian or profile data.
await build({
	stdin: {
		contents: [
			'export { GraphRenderer } from "./src/renderer";',
			'export { getTranslator, LANGUAGE_NAMES } from "./src/i18n";',
			'export { SettingsStore } from "./src/settings/store";',
		].join("\n"),
		resolveDir: process.cwd(),
	},
	bundle: true,
	format: "esm",
	platform: "browser",
	target: "es2022",
	outfile: "build/localization-api.js",
	plugins: [layoutWorkerPlugin()],
});
copyFileSync(
	"tests/fixtures/localization.html",
	"build/localization-check.html",
);
await build({
	entryPoints: ["tests/renderer.performance.mjs"],
	bundle: true,
	format: "iife",
	platform: "browser",
	target: "es2022",
	outfile: "build/performance.js",
	plugins: [layoutWorkerPlugin()],
});
copyFileSync("tests/fixtures/performance.html", "build/performance.html");
