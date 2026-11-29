import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import test from "node:test";
import { runInNewContext } from "node:vm";

const module = { exports: {} };
runInNewContext(
	buildSync({
		entryPoints: ["src/layout.ts"],
		bundle: true,
		write: false,
		format: "cjs",
	}).outputFiles[0].text,
	{ module },
);
const { LayoutEngine, normalizeGraphData } = module.exports;
const fixture = (count = 10) => ({
	folders: [],
	notes: Array.from({ length: count }, (_, index) => {
		const folder = `Folder-${String(index).padStart(2, "0")}/A/B/C/D`;
		return { id: `${folder}/Note.md`, label: "Note", folder };
	}),
	links: [],
});
const ratio = (graph) => {
	const frames = graph.folders.filter(({ parentId }) => parentId === null);
	const left = Math.min(...frames.map((frame) => frame.x));
	const top = Math.min(...frames.map((frame) => frame.y));
	const right = Math.max(...frames.map((frame) => frame.x + frame.width));
	const bottom = Math.max(...frames.map((frame) => frame.y + frame.height));
	return (right - left) / (bottom - top);
};

test("balance sweeps monotonically from a column through a compact midpoint to a row", () => {
	const engine = new LayoutEngine();
	const source = fixture(12);
	source.notes.push({ id: "Short/Note.md", label: "Note", folder: "Short" });
	const snapshot = normalizeGraphData(source);
	const column = engine.layoutSnapshot(snapshot, -100);
	const square = engine.layoutSnapshot(snapshot, 0);
	const row = engine.layoutSnapshot(snapshot, 100);
	assert.equal(new Set(column.blocks.map(({ x }) => x)).size, 1);
	assert.equal(new Set(row.blocks.map(({ y }) => y)).size, 1);
	assert.ok(
		Math.abs(Math.log(ratio(square))) < Math.abs(Math.log(ratio(column))),
	);
	assert.ok(
		Math.abs(Math.log(ratio(square))) < Math.abs(Math.log(ratio(row))),
	);

	let previous = 0;
	const scenes = new Map();
	for (let balance = -100; balance <= 100; balance++) {
		const graph = engine.layoutSnapshot(snapshot, balance);
		const current = ratio(graph);
		assert.ok(current + 1e-12 >= previous, `ratio decreased at ${balance}`);
		previous = current;
		scenes.set(balance, graph.blocks);
	}
	for (let balance = 100; balance >= -100; balance--) {
		assert.deepEqual(
			engine.layoutSnapshot(snapshot, balance).blocks,
			scenes.get(balance),
			`different positions when returning to ${balance}`,
		);
	}
});

test("root column, note labels and link changes do not alter balanced folder positions", () => {
	const engine = new LayoutEngine();
	const source = fixture();
	const first = engine.layout(source, 0);
	const changed = {
		folders: [...source.folders].reverse(),
		notes: [
			...source.notes
				.toReversed()
				.map((note) => ({ ...note, label: "Changed" })),
			...Array.from({ length: 64 }, (_, index) => ({
				id: `root-${index}.md`,
				label: "Root",
				folder: "",
			})),
		],
		links: [{ source: source.notes[0].id, target: source.notes[1].id }],
	};
	const second = engine.layout(changed, 0);
	assert.deepEqual(second.blocks, first.blocks);
	assert.equal(
		second.notes.find((note) => note.id === source.notes[0].id).label,
		"Changed",
	);
	assert.equal(second.links.length, 1);
	assert.ok(second.height > first.height);
});
