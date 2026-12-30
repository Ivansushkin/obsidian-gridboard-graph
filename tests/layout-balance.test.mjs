import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./fixtures/load-module.mjs";

const { LayoutEngine, layoutGraph, normalizeGraphData } =
	loadModule("src/layout.ts");

/** Build a packed scene from direct note counts per folder, including empty folders. */
function fixture(counts) {
	return {
		folders: Object.keys(counts),
		notes: Object.entries(counts).flatMap(([folder, count]) =>
			Array.from({ length: count }, (_, i) => ({
				id: `${folder}/${i}.md`,
				label: String(i),
				folder,
			})),
		),
		links: [],
	};
}

const outerFrames = (graph) =>
	graph.folders.filter((frame) => frame.parentId === null);
const ratio = (graph) => {
	const frames = outerFrames(graph);
	const left = Math.min(...frames.map((frame) => frame.x));
	const top = Math.min(...frames.map((frame) => frame.y));
	const right = Math.max(...frames.map((frame) => frame.x + frame.width));
	const bottom = Math.max(...frames.map((frame) => frame.y + frame.height));
	return (right - left) / (bottom - top);
};

const distinct = (graph, axis) =>
	new Set(graph.blocks.map((block) => block[axis])).size;

test("balance moves monotonically from a column through a compact midpoint to a row", () => {
	const engine = new LayoutEngine();
	const snapshot = normalizeGraphData(
		fixture({ A: 8, B: 2, C: 5, D: 1, E: 6, "F/Child": 3 }),
	);
	const layout = (balance) => engine.layoutSnapshot(snapshot, balance);
	const column = layout(-100);
	const square = layout(0);
	const row = layout(100);
	assert.equal(distinct(column, "x"), 1);
	assert.equal(distinct(row, "y"), 1);
	const skew = (graph) => Math.abs(Math.log(ratio(graph)));
	assert.ok(skew(square) < skew(column) && skew(square) < skew(row));

	let previous = 0;
	for (const balance of [-100, -99, -75, -50, -25, 0, 25, 50, 75, 99, 100]) {
		const current = ratio(layout(balance));
		assert.ok(current + 1e-12 >= previous, `ratio decreased at ${balance}`);
		previous = current;
	}
	assert.deepEqual(layout(0).blocks, square.blocks);
});

test("even folders wider than the full stack begin spreading before the midpoint", () => {
	const counts = {};
	for (let i = 0; i < 8; i++) {
		const folder = `Folder-${i}`;
		counts[folder] = 9;
		counts[`${folder}/Nested`] = 9;
		counts[`${folder}/Nested/Deep`] = 9;
	}
	const source = fixture(counts);
	const layout = (layoutBalance) =>
		layoutGraph(source, {
			grid: { enabled: true, exceptions: [], rootCollapsed: false },
			gridColumns: 9,
			layoutBalance,
		});
	assert.ok(ratio(layout(-100)) > 1);
	assert.ok(distinct(layout(-35), "x") > 1);
	const middle = layout(0);
	assert.ok(distinct(middle, "x") > 1 && distinct(middle, "y") > 1);
});

const close = (actual, expected) =>
	assert.ok(
		Math.abs(actual - expected) < 1e-8,
		`${actual} differs from ${expected}`,
	);

test("visible outer frames respect spacing in columns, rows and mixed layouts", () => {
	const source = fixture({
		"A/One": 0,
		"A/Two": 0,
		B: 8,
		C: 0,
		D: 0,
		E: 0,
		F: 0,
	});
	for (const [layoutBalance, blockSpacing] of [
		[-100, 0],
		[100, 112],
		[0, 24],
		[0, 500],
	]) {
		const frames = outerFrames(
			layoutGraph(source, { layoutBalance, blockSpacing }),
		);
		let nearest = Infinity;
		for (const [index, a] of frames.entries()) {
			for (const b of frames.slice(index + 1)) {
				const gap = Math.max(
					b.x - a.x - a.width,
					a.x - b.x - b.width,
					b.y - a.y - a.height,
					a.y - b.y - b.height,
				);
				nearest = Math.min(nearest, gap);
			}
		}
		close(nearest, blockSpacing);
	}
});

test("changing spacing invalidates cached packing without shifting the root column", () => {
	const source = fixture({ A: 1, "B/Nested": 1, Empty: 0 });
	source.notes.push({ id: "root.md", folder: "", label: "Root" });
	const engine = new LayoutEngine();
	const baseline = engine.layout(source, 0);
	for (const blockSpacing of [0, 500, 112]) {
		const cached = engine.layout(source, 0, blockSpacing);
		assert.deepEqual(cached.notes[0], baseline.notes[0]);
		assert.deepEqual(cached, layoutGraph(source, { blockSpacing }));
	}
});

test("small blocks fill a hole above an earlier wide block", () => {
	const source = fixture({ A: 9, B: 1, "C/Nested": 1, D: 1 });
	const [a, b, c, d] = layoutGraph(source, { layoutBalance: -35 }).blocks;
	assert.equal(a.y, b.y);
	assert.ok(b.x > a.x);
	assert.ok(c.y > a.y + a.height);
	assert.equal(d.x, b.x);
	assert.ok(d.y > b.y + b.height && d.y < c.y);
});

test("fractional heights do not skip the leftmost equally high packing space", () => {
	// Stacks A + F and C + E differ only by floating-point rounding.
	const source = fixture({ A: 3, B: 2, C: 2, D: 6, E: 2, F: 1, G: 5 });
	const graph = layoutGraph(source, { layoutBalance: 0, blockSpacing: 112 });
	const [right, left, last] = graph.blocks.slice(-3);
	const below = (block) => block.y + block.height + 112;
	assert.ok(left.x < right.x);
	close(below(left), below(right));
	assert.equal(last.x, left.x);
	close(last.y, below(left));
});
