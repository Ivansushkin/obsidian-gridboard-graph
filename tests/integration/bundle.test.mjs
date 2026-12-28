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
	const changelog = readFileSync("CHANGELOG.md", "utf8");
	assert.equal(
		manifest.version,
		/^## (\d+\.\d+\.\d+)$/m.exec(changelog)?.[1],
	);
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
	const hasText = (value) => typeof value === "string" && value.trim();
	for (const sections of [notes.en, notes.ru]) {
		assert.ok(Array.isArray(sections));
		for (const { title, points } of sections) {
			assert.ok(hasText(title));
			assert.ok(Array.isArray(points) && points.length > 0);
			assert.ok(points.every(hasText));
		}
	}
	assert.deepEqual(
		notes.en.map((section) => section.points.length),
		notes.ru.map((section) => section.points.length),
	);
});
