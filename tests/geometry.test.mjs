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
const point = (id, level, row = 0) => ({
	id,
	level,
	row,
	x: level * 316,
	y: 80 + row * 80,
	height: 48,
});
const numbers = (path) => path.match(/-?\d+(?:\.\d+)?/gu).map(Number);

test("links join the centers of compact and expanded rows", () => {
	const compact = { ...point("A/compact", 1), height: 24 };
	const expanded = point("A/B/expanded", 2);
	assert.deepEqual(numbers(route(compact, expanded)).slice(0, 2), [522, 92]);
	assert.deepEqual(numbers(route(expanded, compact)).slice(-2), [524, 92]);
	assert.deepEqual(numbers(route(compact, expanded)).slice(-2), [628, 104]);
});

/** Read cubic segments so tests can inspect tangents at the former midpoint join. */
function cubicSegments(path) {
	assert.doesNotMatch(path, /NaN|Infinity/u);
	const coords = numbers(path);
	assert.ok(coords.every(Number.isFinite));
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

for (const count of [100, 1000]) {
	test(`fit includes all ${count} notes in a 1000 by 600 viewport`, () => {
		const camera = fit(
			{ width: 276, height: 80 + count * 80 },
			{ width: 1000, height: 600 },
		);
		assert.ok(camera.offset.y >= 40);
		assert.ok(
			camera.offset.y + (80 + count * 80) * camera.scale <= 560.000001,
		);
		assert.ok(camera.scale < 0.12);
	});
}

test("fit remains finite in a tiny viewport and waits for a hidden viewport", () => {
	const camera = fit({ width: 276, height: 8080 }, { width: 64, height: 32 });
	assert.ok(camera.offset.y + 8080 * camera.scale <= 32);
	assert.equal(
		fit({ width: 276, height: 8080 }, { width: 0, height: 600 }),
		undefined,
	);
});

test("zooming from a fitted large graph preserves the cursor anchor without jumping to 12 percent", () => {
	const size = { width: 276, height: 80080 };
	const viewport = { width: 1000, height: 600 };
	const initial = { scale: 0.0065, offset: { x: 499, y: 40 } };
	const state = initial;
	const cursor = { x: 200, y: 250 };
	const world = {
		x: (cursor.x - state.offset.x) / state.scale,
		y: (cursor.y - state.offset.y) / state.scale,
	};
	const next = zoomCamera(
		state,
		1.2,
		cursor,
		Math.min(0.12, fit(size, viewport).scale),
	);
	assert.ok(Math.abs(next.scale - initial.scale * 1.2) < 1e-12);
	assert.ok(Math.abs(next.offset.x + world.x * next.scale - cursor.x) < 1e-8);
	assert.ok(Math.abs(next.offset.y + world.y * next.scale - cursor.y) < 1e-8);
});

test("backward links leave the source on the left and enter the target on the right", () => {
	const coords = numbers(route(point("folder/note", 1), point("root", 0)));
	assert.deepEqual(coords.slice(0, 2), [314, 104]);
	assert.deepEqual(coords.slice(-2), [208, 104]);
	assert.ok(coords.at(-4) > coords.at(-2));
});

test("reciprocal horizontal links use separate straight parallel lanes", () => {
	const forward = numbers(
		route(point("root", 0), point("folder/note", 1), true),
	);
	const backward = numbers(
		route(point("folder/note", 1), point("root", 0), true),
	);
	assert.deepEqual(forward.slice(0, 2), [206, 108]);
	assert.deepEqual(forward.slice(-2), [312, 108]);
	assert.deepEqual(backward.slice(0, 2), [314, 100]);
	assert.deepEqual(backward.slice(-2), [208, 100]);
	assert.ok(
		forward.every((value, index) => index % 2 === 0 || value === 108),
	);
	assert.ok(
		backward.every((value, index) => index % 2 === 0 || value === 100),
	);
});

test("links within one column stay outside the cards in distinct lanes", () => {
	const a = point("a", 0);
	const b = point("b", 0, 1);
	const forward = numbers(route(a, b));
	const backward = numbers(route(b, a));
	assert.ok(forward[2] > 206);
	assert.notEqual(forward[2], backward[2]);
});

for (const { name, level, targetX } of [
	{ name: "short", level: 1, targetX: 312 },
	{ name: "long", level: 3, targetX: 944 },
]) {
	test(`${name} single same-row links stay centered and straight in either direction`, () => {
		const root = point("root", 0);
		const nested = point("nested/note", level);
		for (const path of [route(root, nested), route(nested, root)]) {
			assert.ok(
				numbers(path).every(
					(value, index) => index % 2 === 0 || value === 104,
				),
			);
		}
	});
	for (const row of [-12, -1, 1, 12]) {
		test(`${name} reciprocal diagonal links to row ${row} remain visibly separate`, () => {
			const root = point("root", 0);
			const nested = point("nested/note", level, row);
			const forward = cubicSegments(route(root, nested, true));
			const backward = cubicSegments(route(nested, root, true));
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
		});
		test(`${name} cross-column links to row ${row} never flatten between their endpoints`, () => {
			const root = point("root", 0);
			const nested = point("nested/note", level, row);
			for (const { from, to, start, end } of [
				{
					from: root,
					to: nested,
					start: [206, 104],
					end: [targetX, 104 + row * 80],
				},
				{
					from: nested,
					to: root,
					start: [targetX + 2, 104 + row * 80],
					end: [208, 104],
				},
			]) {
				const segments = cubicSegments(route(from, to));
				assert.deepEqual(segments[0].slice(0, 2), start);
				assert.deepEqual(segments.at(-1).slice(-2), end);
				assert.equal(segments[0][3], start[1]);
				assert.equal(segments.at(-1)[5], end[1]);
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
							dy * (end[1] - start[1]) > 0,
							`route flattens or reverses vertically at segment ${index}, t=${t}`,
						);
					}
				}
			}
		});
	}
}

test("empty graphs defer fitting and small graphs are never enlarged", () => {
	assert.equal(
		fit({ width: 0, height: 80 }, { width: 1000, height: 600 }),
		undefined,
	);
	assert.equal(
		fit({ width: 276, height: 160 }, { width: 1000, height: 600 }).scale,
		1,
	);
});

test("overview percentages stay nonzero and zoom respects both limits", () => {
	assert.equal(formatZoom(0.0065), "0.65%");
	assert.equal(formatZoom(0.00000001), "0.000001%");
	const camera = { scale: 1, offset: { x: 0, y: 0 } };
	assert.equal(zoomCamera(camera, 100, { x: 0, y: 0 }, 0.01).scale, 2.5);
	assert.equal(zoomCamera(camera, 0.0001, { x: 0, y: 0 }, 0.01).scale, 0.01);
});

test("same-depth notes in different blocks connect to the actual target", () => {
	const from = { ...point("A/a", 1), x: 332, y: 112 };
	const to = { ...point("B/b", 1), x: 1000, y: 400 };
	const coords = numbers(route(from, to));
	assert.deepEqual(coords.slice(0, 2), [538, 136]);
	assert.deepEqual(coords.slice(-2), [996, 424]);
});

test("actual x coordinates determine direction even when folder depths disagree", () => {
	const from = { ...point("A/deep", 3), x: 332, y: 112 };
	const to = { ...point("B/shallow", 1), x: 1400, y: 112 };
	const coords = numbers(route(from, to));
	assert.deepEqual(coords.slice(0, 2), [538, 136]);
	assert.deepEqual(coords.slice(-2), [1396, 136]);
});

test("same-x links use actual vertical order across grid rows", () => {
	const from = { ...point("A/a", 1, 0), x: 332, y: 400 };
	const to = { ...point("C/c", 1, 0), x: 332, y: 100 };
	const coords = numbers(route(from, to));
	assert.equal(coords[2], 614);
	assert.deepEqual(coords.slice(-2), [538, 124]);
});
