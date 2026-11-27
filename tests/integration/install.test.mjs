import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";

const run = promisify(execFile);
const { id: pluginId } = JSON.parse(readFileSync("manifest.json", "utf8"));

/** Prepare a disposable checkout and vaults for one install scenario. */
function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), "gridboard-build-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	for (const input of [
		"esbuild.config.mjs",
		"manifest.json",
		"styles.css",
		"scripts",
		"src",
		"preview",
	]) {
		cpSync(input, join(root, input), { recursive: true });
	}
	symlinkSync(
		resolve("node_modules"),
		join(root, "node_modules"),
		"junction",
	);
	return root;
}

/** Run the real builder inside a synthetic checkout. */
function build(root, args = [], ci = "false") {
	return run(process.execPath, ["esbuild.config.mjs", ...args], {
		cwd: root,
		env: { CI: ci },
		encoding: "utf8",
	});
}

describe("plugin installation", { concurrency: 3 }, () => {
	it("build installs the three release assets into every configured target", async (t) => {
		const root = fixture(t);
		const dirs = ["first vault", "second vault"].map((name) =>
			join(root, name, ".obsidian", "plugins", pluginId),
		);
		writeFileSync(
			join(root, ".env"),
			`GRID_GRAPH_PLUGIN_PATHS="\n${dirs.join("\n")}\n"\n`,
		);
		mkdirSync(dirs[0], { recursive: true });
		writeFileSync(join(dirs[0], "keep.txt"), "unrelated fixture file");
		await build(root);
		const releaseFiles = ["main.js", "manifest.json", "styles.css"];
		assert.deepEqual(readdirSync(dirs[0]).sort(), [
			"keep.txt",
			...releaseFiles,
		]);
		assert.deepEqual(readdirSync(dirs[1]).sort(), releaseFiles);
		for (const dir of dirs) {
			for (const file of releaseFiles) {
				assert.deepEqual(
					readFileSync(join(dir, file)),
					readFileSync(join(root, "build", "release", file)),
				);
			}
		}
		assert.equal(
			readFileSync(join(dirs[0], "keep.txt"), "utf8"),
			"unrelated fixture file",
		);
	});

	it("explicit vault overrides local destinations and installs by plugin ID", async (t) => {
		const root = fixture(t);
		const vault = join(root, "explicit vault");
		mkdirSync(join(vault, ".obsidian"), { recursive: true });
		writeFileSync(
			join(root, ".env"),
			'GRID_GRAPH_PLUGIN_PATHS="invalid-relative-path"\n',
		);
		await build(root, ["--vault", vault]);
		assert.equal(
			existsSync(
				join(vault, ".obsidian", "plugins", pluginId, "main.js"),
			),
			true,
		);
	});

	it("no-install and CI ignore local configuration and leave vaults untouched", async (t) => {
		const root = fixture(t);
		const vault = join(root, "test vault");
		mkdirSync(join(vault, ".obsidian"), { recursive: true });
		writeFileSync(
			join(root, ".env"),
			'GRID_GRAPH_PLUGIN_PATHS="invalid-relative-path"\n',
		);
		await build(root, ["--no-install", "--vault", vault]);
		await build(root, [], "true");
		assert.equal(
			existsSync(join(root, "build", "release", "main.js")),
			true,
		);
		assert.equal(existsSync(join(root, "build", "index.html")), true);
		assert.equal(existsSync(join(vault, ".obsidian", "plugins")), false);
	});

	it("without local configuration build keeps the plugin release separate from the browser preview", async (t) => {
		const root = fixture(t);
		await build(root);
		assert.deepEqual(readdirSync(join(root, "build", "release")).sort(), [
			"main.js",
			"manifest.json",
			"styles.css",
		]);
		assert.deepEqual(readdirSync(join(root, "build")).sort(), [
			"index.html",
			"preview.js",
			"release",
			"styles.css",
		]);
		assert.deepEqual(
			readFileSync(join(root, "build", "styles.css")),
			readFileSync(join(root, "styles.css")),
		);
	});

	it("installation rejects a directory belonging to another plugin", async (t) => {
		const root = fixture(t);
		const wrong = join(root, "another-plugin");
		writeFileSync(
			join(root, ".env"),
			`GRID_GRAPH_PLUGIN_PATHS="${wrong}"\n`,
		);
		await assert.rejects(build(root), { code: 1 });
		assert.equal(existsSync(wrong), false);
	});

	it("a failed destination is reported while later destinations still receive the plugin", async (t) => {
		const root = fixture(t);
		const dirs = ["broken", "working"].map((name) =>
			join(root, name, pluginId),
		);
		mkdirSync(join(dirs[0], "manifest.json"), { recursive: true });
		writeFileSync(
			join(root, ".env"),
			`GRID_GRAPH_PLUGIN_PATHS="\n${dirs.join("\n")}\n"\n`,
		);
		await assert.rejects(build(root), {
			code: 1,
			stderr: /partially updated/u,
		});
		for (const file of ["main.js", "manifest.json", "styles.css"]) {
			assert.deepEqual(
				readFileSync(join(dirs[1], file)),
				readFileSync(join(root, "build", "release", file)),
			);
		}
	});
});
