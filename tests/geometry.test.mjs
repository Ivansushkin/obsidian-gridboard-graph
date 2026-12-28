import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./fixtures/load-module.mjs";

const { fitCamera: fit, zoomCamera, formatZoom } = loadModule("src/camera.ts");
const { routeLink } = loadModule("src/edges.ts");
const card = (x, y, width = 204, height = 48, mode = "list") => ({
	x,
	y,
	width,
	height,
	mode,
});
const centerY = (note) => note.y + note.height / 2;

function route(from, to, reciprocal = false) {
	const path = routeLink(from, to, reciprocal);
	const coords = path.match(/-?\d+(?:\.\d+)?/gu).map(Number);
	assert.equal(coords.length, 8, path);
	return coords;
}

test("links meet the facing sides of mixed cards at their vertical centers", () => {
	const compact = card(316, 80, 63, 63, "compact-grid");
	const aligned = card(948, centerY(compact) - 24);
	for (const other of [aligned, card(948, 400)]) {
		const forward = route(compact, other);
		const backward = route(other, compact);
		assert.equal(forward[0], compact.x + compact.width + 2);
		assert.equal(forward[6], other.x - 4);
		assert.equal(backward[0], other.x - 2);
		assert.equal(backward[6], compact.x + compact.width + 4);
		const start = centerY(compact);
		const end = centerY(other);
		assert.deepEqual(
			[forward[1], forward[3], forward[5], forward[7]],
			[start, start, end, end],
		);
	}
});

test("vertical links bend outside the cards and use distinct lanes by direction", () => {
	for (const top of [card(316, 80), card(316, 80, 88, 88, "grid")]) {
		const bottom = { ...top, y: 400 };
		const down = route(top, bottom);
		const up = route(bottom, top);
		assert.ok(
			down[0] > top.x + top.width && down[6] > bottom.x + bottom.width,
		);
		assert.ok(down[2] > down[0] && up[2] > down[2]);
		assert.equal(down[1], centerY(top));
		assert.equal(up[1], centerY(bottom));
	}
});

/** Project the distance between cubic midpoints onto the normal of the first curve. */
function laneDistance(forward, backward) {
	const midpoint = ([start, a, b, end]) => (start + 3 * a + 3 * b + end) / 8;
	const tangent = ([start, a, b, end]) => end + b - a - start;
	const xs = (path) => path.filter((_, index) => index % 2 === 0);
	const ys = (path) => path.filter((_, index) => index % 2 === 1);
	const dx = tangent(xs(forward));
	const dy = tangent(ys(forward));
	const gapX = midpoint(xs(backward)) - midpoint(xs(forward));
	const gapY = midpoint(ys(backward)) - midpoint(ys(forward));
	return Math.abs(gapX * dy - gapY * dx) / Math.hypot(dx, dy);
}

test("reciprocal links stay visibly separate at shallow and steep angles", () => {
	const left = card(316, 1040);
	for (const y of [1040, 1120, 80]) {
		const right = card(632, y);
		const distance = laneDistance(
			route(left, right, true),
			route(right, left, true),
		);
		assert.ok(
			distance >= 4,
			`opposing routes are only ${distance}px apart`,
		);
	}
});

test("fitting waits for measurable bounds and keeps the graph within the viewport", () => {
	const normal = { width: 1000, height: 600 };
	const graph = { width: 276, height: 80080 };
	assert.equal(fit({ ...graph, width: 0 }, normal), undefined);
	assert.equal(fit(graph, { ...normal, width: 0 }), undefined);
	assert.equal(fit({ width: 276, height: 160 }, normal).scale, 1);
	for (const [viewport, verticalMargin] of [
		[normal, 40],
		[{ width: 64, height: 32 }, 8],
	]) {
		const camera = fit(graph, viewport);
		assert.ok(camera.scale > 0 && camera.scale < 0.12);
		assert.ok(camera.offset.x >= 0);
		assert.ok(
			camera.offset.x + graph.width * camera.scale <= viewport.width,
		);
		assert.ok(camera.offset.y >= verticalMargin);
		assert.ok(
			camera.offset.y + graph.height * camera.scale <=
				viewport.height - verticalMargin + 1e-8,
		);
	}
});

test("zooming from a tiny fitted scale preserves the cursor anchor", () => {
	const current = fit(
		{ width: 276, height: 80080 },
		{ width: 1000, height: 600 },
	);
	const cursor = { x: 200, y: 250 };
	assert.ok(Number.parseFloat(formatZoom(current.scale)) > 0);
	const next = zoomCamera(current, 1.2, cursor, current.scale);
	assert.ok(Math.abs(next.scale - current.scale * 1.2) < 1e-12);
	assert.equal(
		zoomCamera(current, 0.5, cursor, current.scale).scale,
		current.scale,
	);
	assert.equal(zoomCamera(current, 1000, cursor, current.scale).scale, 2.5);
	for (const axis of ["x", "y"]) {
		const world = (cursor[axis] - current.offset[axis]) / current.scale;
		assert.ok(
			Math.abs(next.offset[axis] + world * next.scale - cursor[axis]) <
				1e-8,
		);
	}
});
