import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

test("the built plugin loads with only the public Obsidian module", () => {
	class Plugin {}
	class ItemView {}
	class PluginSettingTab {}
	const module = { exports: {} };
	runInNewContext(readFileSync("build/release/main.js", "utf8"), {
		module,
		exports: module.exports,
		require(id) {
			assert.equal(id, "obsidian");
			return { Plugin, ItemView, PluginSettingTab };
		},
	});
	assert.ok(module.exports.default.prototype instanceof Plugin);
});

test("the installable assets and version metadata match the source", () => {
	const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
	const pkg = JSON.parse(readFileSync("package.json", "utf8"));
	const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
	const versions = JSON.parse(readFileSync("versions.json", "utf8"));
	assert.equal(manifest.id, "gridboard");
	assert.equal(manifest.name, "Grid Board");
	assert.equal(manifest.version, "1.3.0");
	assert.equal(versions[manifest.version], manifest.minAppVersion);
	assert.equal(pkg.name, "obsidian-gridboard-graph");
	assert.equal(pkg.version, manifest.version);
	assert.equal(lock.version, manifest.version);
	assert.equal(lock.packages[""].version, manifest.version);
	assert.equal(lock.name, pkg.name);
	for (const file of ["manifest.json", "styles.css"]) {
		assert.deepEqual(
			readFileSync(`build/release/${file}`),
			readFileSync(file),
		);
	}
});

test("release notes have complete translations for the packaged version", () => {
	const manifest = JSON.parse(
		readFileSync("build/release/manifest.json", "utf8"),
	);
	const notes = JSON.parse(readFileSync("src/release-notes.json", "utf8"));
	assert.equal(notes.version, manifest.version);
	for (const points of [notes.en, notes.ru]) {
		assert.ok(Array.isArray(points));
		assert.ok(
			points.every((point) => typeof point === "string" && point.trim()),
		);
	}
	assert.equal(notes.en.length > 0, notes.ru.length > 0);
});
