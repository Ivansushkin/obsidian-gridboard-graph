import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import test from "node:test";
import { runInNewContext } from "node:vm";

const module = { exports: {} };
runInNewContext(
	buildSync({
		entryPoints: ["src/file-types.ts"],
		bundle: true,
		write: false,
		format: "cjs",
	}).outputFiles[0].text,
	{ module },
);
const { getFileType } = module.exports;

test("file types use the final filename extension regardless of case or parent folder", () => {
	for (const [path, expected] of [
		["Root.md", "markdown"],
		["A/UPPER.MD", "markdown"],
		["A/settings.json", "json"],
		["A/settings.backup.JSON", "json"],
		["A/report.PDF", "pdf"],
		["folder.md/image.svg", "image"],
		["folder.pdf/README", "other"],
		["folder.json/.hidden", "other"],
		["A/note.md.backup", "other"],
		["A/script.sh.backup", "other"],
		["A/board.canvas", "other"],
		["A/data.txt", "other"],
		["A/README", "other"],
		["A/trailing.", "other"],
	]) {
		assert.equal(getFileType(path).id, expected, path);
	}
});

test("shell, Windows and code extensions share one script type", () => {
	const script = getFileType("tools/start.sh");
	assert.equal(script.id, "script");
	for (const extension of [
		"sh",
		"bash",
		"zsh",
		"fish",
		"ksh",
		"js",
		"cjs",
		"mjs",
		"jsx",
		"ps1",
		"psm1",
		"bat",
		"cmd",
		"ts",
		"cts",
		"mts",
		"tsx",
		"py",
		"pyw",
		"rb",
		"pl",
		"pm",
		"php",
		"lua",
	]) {
		assert.equal(getFileType(`folder.md/build.local.${extension}`), script);
		assert.equal(
			getFileType(`folder.md/build.${extension.toUpperCase()}`),
			script,
		);
	}
});

test("all supported image extensions share one file type", () => {
	const imageType = getFileType("image.png");
	for (const extension of [
		"jpg",
		"jpeg",
		"png",
		"gif",
		"webp",
		"svg",
		"bmp",
		"avif",
		"apng",
		"ico",
		"tif",
		"tiff",
		"heic",
		"heif",
	]) {
		assert.equal(getFileType(`A/image.${extension}`).id, "image");
		assert.equal(
			getFileType(`A/image.${extension.toUpperCase()}`),
			imageType,
		);
	}
});
