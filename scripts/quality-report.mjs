import { readFileSync } from "node:fs";

const [properties, search, previous] = process.argv.slice(2);
if (!properties || !search) {
	throw new Error(
		"Usage: node scripts/quality-report.mjs properties.json search.json [search-before.json] > report.html",
	);
}
const load = (file) => JSON.parse(readFileSync(file, "utf8"));
const p = load(properties),
	s = load(search);
if (
	![1, 2].includes(p.profile?.version) ||
	s.version !== 1 ||
	s.revision !== p.profile.revision
) {
	throw new Error("Expected matching synthetic evaluation snapshots");
}
if (previous) {
	const old = load(previous);
	for (const suite of s.suites) {
		const before = old.suites.find((entry) => entry.name === suite.name);
		if (
			old.version !== s.version ||
			before?.fingerprint !== suite.fingerprint
		) {
			throw new Error("Search labels or corpus changed");
		}
		for (const row of suite.cases) {
			const prior = before.cases.find((entry) => entry.id === row.id);
			for (const [mode, result] of Object.entries(row.results)) {
				result.before = prior.results[mode].hits.slice(0, 8);
			}
		}
	}
}
const template = readFileSync(
	new URL("./quality-report.html", import.meta.url),
	"utf8",
);
const json = JSON.stringify({ p, s }).replaceAll("<", "\\u003c");
const marker = "<!--SNAPSHOTS-->";
if (!template.includes(marker)) {
	throw new Error("Missing report placeholder");
}
process.stdout.write(template.replace(marker, () => json));
