import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import test from "node:test";
import { runInNewContext } from "node:vm";

function load(entryPoint) {
	const module = { exports: {} };
	runInNewContext(
		buildSync({
			entryPoints: [entryPoint],
			bundle: true,
			write: false,
			format: "cjs",
		}).outputFiles[0].text,
		{ module },
	);
	return module.exports;
}
const { fitCamera: fit, zoomCamera, formatZoom } = load("src/camera.ts");
const { routeLink: route } = load("src/edges.ts");
const point = (id, level, x, y, height = 48) => ({
	id,
	level,
	row: 0,
	x,
	y,
	height,
	width: 204,
	mode: "list",
});
const width = 204;
const centerY = (note) => note.y + note.height / 2;
const numbers = (path) => path.match(/-?\d+(?:\.\d+)?/gu).map(Number);

test("same-row links use the facing sides and the centers of cards of different heights", () => {
	const compact = point("A/deep", 3, 316, 80, 24);
	const expanded = point("B/shallow", 1, 948, 68);
	const y = centerY(compact);
	const forward = numbers(route(compact, expanded));
	const backward = numbers(route(expanded, compact));
	assert.equal(forward[0], compact.x + width + 2);
	assert.equal(forward.at(-2), expanded.x - 4);
	assert.equal(backward[0], expanded.x - 2);
	assert.equal(backward.at(-2), compact.x + width + 4);
	for (const coords of [forward, backward]) {
		assert.ok(
			coords.every((value, index) => index % 2 === 0 || value === y),
		);
	}
});

test("reciprocal horizontal links use separate straight lanes", () => {
	const left = point("A/note", 1, 316, 80);
	const right = point("B/note", 1, 632, 80);
	const forward = numbers(route(left, right, true));
	const backward = numbers(route(right, left, true));
	assert.ok(forward[1] > centerY(left) && backward[1] < centerY(right));
	for (const coords of [forward, backward]) {
		assert.ok(
			coords.every(
				(value, index) => index % 2 === 0 || value === coords[1],
			),
		);
	}
});

test("same-column links use distinct outer lanes in actual vertical order", () => {
	const top = point("A/note", 1, 316, 100);
	const bottom = point("C/note", 1, 316, 400);
	const down = numbers(route(top, bottom));
	const up = numbers(route(bottom, top));
	assert.ok(down[0] > top.x + width);
	assert.ok(down[2] > down[0] && up[2] > down[2]);
	assert.equal(down[1], centerY(top));
	assert.equal(up[1], centerY(bottom));
	assert.deepEqual(down.slice(-2), [down[0], centerY(bottom)]);
	assert.deepEqual(up.slice(-2), [down[0], centerY(top)]);
});

/** Read cubic segments so tests can inspect tangents at the former midpoint join. */
function cubicSegments(path) {
	assert.doesNotMatch(path, /NaN|Infinity/u);
	const coords = numbers(path);
	assert.ok(coords.every(Number.isFinite));
	assert.ok(coords.length >= 8);
	assert.equal((coords.length - 2) % 6, 0);
	const segments = [];
	let start = coords.slice(0, 2);
	for (let index = 2; index < coords.length; index += 6) {
		const segment = [...start, ...coords.slice(index, index + 6)];
		segments.push(segment);
		start = segment.slice(-2);
	}
	return segments;
}

/** Evaluate an SVG cubic route independently of its control-point placement. */
function routePoint(segments, t) {
	const scaled = t * segments.length;
	const index = Math.min(Math.floor(scaled), segments.length - 1);
	const local = scaled - index;
	const segment = segments[index];
	return [0, 1].map(
		(axis) =>
			(1 - local) ** 3 * segment[axis] +
			3 * (1 - local) ** 2 * local * segment[axis + 2] +
			3 * (1 - local) * local ** 2 * segment[axis + 4] +
			local ** 3 * segment[axis + 6],
	);
}

test("single diagonal links smoothly join the actual card centers", () => {
	const left = point("A/a", 1, 316, 80);
	const right = point("B/b", 1, 948, 400);
	for (const [from, to] of [
		[left, right],
		[right, left],
	]) {
		const segments = cubicSegments(route(from, to));
		const start = centerY(from);
		const end = centerY(to);
		assert.equal(segments[0][1], start);
		assert.equal(segments[0][3], start);
		assert.equal(segments.at(-1)[5], end);
		assert.equal(segments.at(-1)[7], end);
		for (const [index, segment] of segments.entries()) {
			for (const t of [0, 0.25, 0.5, 0.75, 1]) {
				if (
					(index === 0 && t === 0) ||
					(index === segments.length - 1 && t === 1)
				) {
					continue;
				}
				const dy =
					3 * (1 - t) ** 2 * (segment[3] - segment[1]) +
					6 * (1 - t) * t * (segment[5] - segment[3]) +
					3 * t ** 2 * (segment[7] - segment[5]);
				assert.ok(
					dy * (end - start) > 0,
					`route flattens or reverses at segment ${index}, t=${t}`,
				);
			}
		}
	}
});

test("reciprocal diagonal routes remain visibly separate", () => {
	const left = point("A/a", 1, 316, 1040);
	for (const right of [
		point("B/near", 1, 632, 1120),
		point("C/steep", 1, 632, 80),
	]) {
		const forward = cubicSegments(route(left, right, true));
		const backward = cubicSegments(route(right, left, true));
		const a = routePoint(forward, 0.5);
		const b = routePoint(backward, 0.5);
		const before = routePoint(forward, 0.49);
		const after = routePoint(forward, 0.51);
		const dx = after[0] - before[0];
		const dy = after[1] - before[1];
		const distance =
			Math.abs((b[0] - a[0]) * dy - (b[1] - a[1]) * dx) /
			Math.hypot(dx, dy);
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
	assert.ok(current.scale < 0.12);
	const next = zoomCamera(current, 1.2, cursor, current.scale);
	assert.ok(Math.abs(next.scale - current.scale * 1.2) < 1e-12);
	for (const axis of ["x", "y"]) {
		const world = (cursor[axis] - current.offset[axis]) / current.scale;
		assert.ok(
			Math.abs(next.offset[axis] + world * next.scale - cursor[axis]) <
				1e-8,
		);
	}
});

test("overview percentages stay nonzero and zoom respects both limits", () => {
	assert.equal(formatZoom(0.0065), "0.65%");
	assert.equal(formatZoom(0.00000001), "0.000001%");
	const camera = { scale: 1, offset: { x: 0, y: 0 } };
	assert.equal(zoomCamera(camera, 100, { x: 0, y: 0 }, 0.01).scale, 2.5);
	assert.equal(zoomCamera(camera, 0.0001, { x: 0, y: 0 }, 0.01).scale, 0.01);
});

test("square vertical arrows preserve the wide arc and links use each card's width", () => {
	const top = { ...point("A/top", 1, 316, 80, 88), width: 88, mode: "grid" };
	const bottom = { ...top, id: "A/bottom", y: 185 };
	const compact = {
		...point("B/file", 1, 450, 80, 63),
		width: 63,
		mode: "compact-grid",
	};
	assert.deepEqual(
		numbers(route(top, bottom)),
		[406, 124, 450, 124, 450, 229, 408, 229],
	);
	assert.equal(numbers(route(bottom, top))[2], 460);
	assert.equal(numbers(route(compact, top))[0], 448);
	assert.equal(numbers(route(compact, top)).at(-2), 408);
	assert.equal(numbers(route(point("Left", 1, 0, 80), compact))[0], 206);
});
