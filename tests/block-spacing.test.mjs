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
const plain = (value) => JSON.parse(JSON.stringify(value));
const close = (actual, expected) =>
	assert.ok(
		Math.abs(actual - expected) < 1e-8,
		`${actual} differs from ${expected}`,
	);

test("default block spacing keeps compact blocks without level header reservations", () => {
	const graph = layoutGraph(source, {
		layoutBalance: 100,
		blockSpacing: 112,
	});
	assert.deepEqual(
		plain(
			graph.blocks.map(({ id, x, y, width, height }) => ({
				id,
				x,
				y,
				width,
				height,
			})),
		),
		[
			{ id: "A", x: 988, y: 0, width: 316, height: 161.6 },
			{ id: "B", x: 316, y: 0, width: 640, height: 177.6 },
			{ id: "Empty", x: 1336, y: 0, width: 316, height: 104 },
		],
	);
	assert.deepEqual(
		plain(graph),
		plain(layoutGraph(source, { layoutBalance: 100 })),
	);
});

test("spacing controls horizontal backdrop clearance and vertical packing clearance", () => {
	for (const spacing of [0, 4, 112, 500]) {
		const row = layoutGraph(source, {
			layoutBalance: 100,
			blockSpacing: spacing,
		});
		const folders = row.folders
			.filter(({ parentId }) => parentId === null)
			.sort((a, b) => a.x - b.x);
		for (let index = 1; index < folders.length; index++) {
			close(
				folders[index].x -
					folders[index - 1].x -
					folders[index - 1].width,
				spacing,
			);
		}
		const column = layoutGraph(source, {
			layoutBalance: -100,
			blockSpacing: spacing,
		});
		const blocks = [...column.blocks].sort((a, b) => a.y - b.y);
		for (let index = 1; index < blocks.length; index++) {
			close(
				blocks[index].y -
					blocks[index - 1].y -
					blocks[index - 1].height,
				(spacing * 2) / 7,
			);
		}
	}
});

test("spacing changes preserve subtree geometry and the root column across cached layouts", () => {
	const engine = new LayoutEngine();
	const baseline = engine.layout(source, 0, 112);
	const internals = (graph) =>
		[...graph.notes, ...graph.folders].map((item) => {
			const block = graph.blocks.find(
				({ id }) => id === item.id.split("/")[0],
			);
			return {
				...item,
				x: Math.round((item.x - (block?.x ?? 0)) * 1e8) / 1e8,
				y: Math.round((item.y - (block?.y ?? 0)) * 1e8) / 1e8,
			};
		});
	for (const spacing of [0, 4, 500, 112]) {
		for (const balance of [-100, -50, 0, 50, 100]) {
			const graph = engine.layout(source, balance, spacing);
			assert.deepEqual(
				plain(internals(graph)),
				plain(internals(baseline)),
			);
			assert.deepEqual(
				plain(graph),
				plain(
					layoutGraph(source, {
						layoutBalance: balance,
						blockSpacing: spacing,
					}),
				),
			);
			for (let a = 0; a < graph.blocks.length; a++) {
				for (let b = a + 1; b < graph.blocks.length; b++) {
					const first = graph.blocks[a];
					const second = graph.blocks[b];
					assert.ok(
						first.x + first.width <= second.x + 1e-8 ||
							second.x + second.width <= first.x + 1e-8 ||
							first.y + first.height <= second.y + 1e-8 ||
							second.y + second.height <= first.y + 1e-8,
					);
				}
			}
		}
	}
	assert.deepEqual(plain(engine.layout(source, 0, 112)), plain(baseline));
});
