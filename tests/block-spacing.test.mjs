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
const { LayoutEngine, layoutGraph } = module.exports;
const source = {
	folders: ["A", "B/Nested", "Empty"],
	notes: [
		{ id: "A/a.md", folder: "A", label: "a" },
		{ id: "B/Nested/b.md", folder: "B/Nested", label: "b" },
		{ id: "root.md", folder: "", label: "root" },
	],
	links: [],
};
const close = (actual, expected) =>
	assert.ok(
		Math.abs(actual - expected) < 1e-8,
		`${actual} differs from ${expected}`,
	);
const outerFrames = ({ folders }) =>
	folders.filter(({ parentId }) => parentId === null);

test("spacing equals the visible gap in both a row and a column", () => {
	for (const spacing of [0, 4, 112, 500]) {
		for (const [layoutBalance, axis, size] of [
			[100, "x", "width"],
			[-100, "y", "height"],
		]) {
			const graph = layoutGraph(source, {
				layoutBalance,
				blockSpacing: spacing,
			});
			const frames = outerFrames(graph).sort((a, b) => a[axis] - b[axis]);
			assert.equal(frames.length, 3);
			for (const frame of frames) {
				assert.ok(frame.x + frame.width <= graph.width);
				assert.ok(frame.y + frame.height <= graph.height);
			}
			for (let index = 1; index < frames.length; index++) {
				const previous = frames[index - 1];
				close(
					frames[index][axis] - previous[axis] - previous[size],
					spacing,
				);
			}
		}
	}
});

test("mixed packing keeps the requested visible clearance between outer frames", () => {
	const mixed = {
		folders: ["A", "A/One", "A/Two", "B", "C", "D", "E", "F"],
		notes: Array.from({ length: 8 }, (_, index) => ({
			id: `B/${index}.md`,
			folder: "B",
			label: `Note ${index}`,
		})),
		links: [],
	};
	for (const spacing of [0, 112, 500]) {
		const graph = layoutGraph(mixed, {
			layoutBalance: 0,
			blockSpacing: spacing,
		});
		const frames = outerFrames(graph);
		let nearestHorizontal = Infinity;
		let nearestVertical = Infinity;
		for (const [index, a] of frames.entries()) {
			for (const b of frames.slice(index + 1)) {
				const horizontal = Math.max(
					b.x - a.x - a.width,
					a.x - b.x - b.width,
				);
				const vertical = Math.max(
					b.y - a.y - a.height,
					a.y - b.y - b.height,
				);
				assert.ok(Math.max(horizontal, vertical) >= spacing - 1e-8);
				if (vertical < -1e-8) {
					nearestHorizontal = Math.min(nearestHorizontal, horizontal);
				}
				if (horizontal < -1e-8) {
					nearestVertical = Math.min(nearestVertical, vertical);
				}
			}
		}
		close(nearestHorizontal, spacing);
		close(nearestVertical, spacing);
	}
});

test("spacing changes preserve subtree geometry and the root column across cached layouts", () => {
	const engine = new LayoutEngine();
	const baseline = engine.layout(source, 0);
	const internals = (graph) =>
		[...graph.notes, ...graph.folders].map((item) => {
			const block = graph.blocks.find(
				({ id }) => id === item.id.split("/")[0],
			);
			return {
				...item,
				x: Number((item.x - (block?.x ?? 0)).toFixed(8)),
				y: Number((item.y - (block?.y ?? 0)).toFixed(8)),
			};
		});
	const expected = internals(baseline);
	for (const blockSpacing of [0, 500, 112]) {
		const cached = engine.layout(source, 0, blockSpacing);
		assert.deepEqual(internals(cached), expected);
		assert.deepEqual(cached, layoutGraph(source, { blockSpacing }));
	}
	assert.deepEqual(engine.layout(source, 0, 112), baseline);
});
