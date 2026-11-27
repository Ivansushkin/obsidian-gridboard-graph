import assert from "node:assert/strict";
import test from "node:test";
import { performanceFixture } from "./performance-fixture.mjs";

// A broken fixture can make a fast benchmark silently exercise a smaller graph.
for (const [count, links] of [
	[100, 108],
	[1000, 1098],
	[5000, 5498],
]) {
	test(`performance fixture represents ${count} unique files and its directed chain`, () => {
		const graph = performanceFixture(count);
		assert.equal(graph.notes.length, count);
		assert.equal(new Set(graph.notes.map(({ id }) => id)).size, count);
		assert.equal(graph.folders.length, 4);
		assert.deepEqual(
			[
				...new Set(
					graph.notes.map(({ folder }) => folder.split("/").length),
				),
			],
			[1, 2, 3, 4],
		);
		assert.equal(graph.links.length, links);
		const pairs = new Set(
			graph.links.map(({ source, target }) =>
				JSON.stringify([source, target]),
			),
		);
		for (let index = 1; index < count; index++) {
			assert.ok(
				pairs.has(
					JSON.stringify([
						graph.notes[index - 1].id,
						graph.notes[index].id,
					]),
				),
			);
		}
		assert.ok(
			pairs.has(JSON.stringify([graph.notes[10].id, graph.notes[9].id])),
		);
	});
}
