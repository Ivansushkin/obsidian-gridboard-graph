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

test("root cards translate the packed folders without changing their relative positions", () => {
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
	const firstX = Math.min(...first.blocks.map(({ x }) => x));
	const secondX = Math.min(...second.blocks.map(({ x }) => x));
	assert.deepEqual(
		Array.from(second.blocks, (block) => ({
			...block,
			x: block.x - secondX + firstX,
		})),
		Array.from(first.blocks, (block) => ({ ...block })),
	);
	assert.equal(
		second.notes.find((note) => note.id === source.notes[0].id).label,
		"Changed",
	);
	assert.equal(second.links.length, 1);
	assert.ok(second.height > first.height);
});

test("wide nine-column folders begin spreading before the balance midpoint", () => {
	const folders = Array.from({ length: 8 }, (_, index) => {
		const root = `Folder-${index}`;
		return [root, `${root}/Nested`, `${root}/Nested/Deep`];
	}).flat();
	const snapshot = normalizeGraphData({
		folders,
		notes: folders.flatMap((folder) =>
			Array.from({ length: 9 }, (_, index) => {
				const label = `Note-${index}.md`;
				return { id: `${folder}/${label}`, label, folder };
			}),
		),
		links: [],
	});
	const grid = { enabled: true, exceptions: [], rootCollapsed: false };
	const engine = new LayoutEngine();
	const layout = (balance, gridColumns) =>
		engine.layoutSnapshot(
			snapshot,
			balance,
			112,
			[],
			false,
			"name-asc",
			false,
			grid,
			gridColumns,
		);
	const distinct = (value, axis) =>
		new Set(value.blocks.map((block) => block[axis])).size;
	const narrow = layout(-35, 3);
	const column = layout(-100, 9);
	const left = layout(-35, 9);
	const center = layout(0, 9);
	const row = layout(100, 9);
	assert.ok(
		ratio(column) > 1,
		"even the vertical stack is wider than it is tall",
	);
	assert.equal(distinct(column, "x"), 1);
	assert.ok(
		distinct(left, "x") > 1,
		"left side of the slider stayed vertical",
	);
	assert.ok(
		distinct(center, "x") > 1 && distinct(center, "y") > 1,
		"midpoint should use an intermediate arrangement",
	);
	assert.equal(distinct(row, "y"), 1);
	for (let i = -100; i < 100; i++) {
		assert.ok(ratio(layout(i, 9)) <= ratio(layout(i + 1, 9)) + 1e-12);
	}
	assert.deepEqual(layout(-35, 3), narrow);
});
