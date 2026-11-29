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

test("file classification uses the final extension of the basename", () => {
	for (const [path, expected] of [
		["folder.md/image.backup.JPEG", "image"],
		["folder.png/note.md.backup", "other"],
		["folder.png/README", "other"],
		["folder.md/.png", "other"],
	]) {
		assert.equal(getFileType(path).id, expected, path);
	}
});
