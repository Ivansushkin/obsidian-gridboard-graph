import assert from "node:assert/strict";
import { clientFixture } from "../tests/fixtures/layout-client.mjs";

/** Generate canonical paths at four depths with varied block sizes and empty folders. */
function manyRoots(count) {
	const folders = new Set();
	const notes = [];
	for (let index = 0; index < count; index++) {
		let folder = `Folder-${String(index).padStart(5, "0")}`;
		folders.add(folder);
		folders.add(`${folder}/Empty`);
		for (let depth = 0; depth < index % 4; depth++) {
			folder += "/Child";
			folders.add(folder);
		}
		for (let ordinal = 0; ordinal < 1 + (index % 9); ordinal++) {
			const label = `Note-${ordinal}`;
			notes.push({ id: `${folder}/${label}.md`, folder, label });
		}
	}
	return { folders: [...folders].sort(), notes, links: [] };
}

const count = Number(process.argv[2] ?? 1000);
if (!Number.isSafeInteger(count) || count < 1) {
	throw new Error("Expected a positive number of root folders");
}
const data = manyRoots(count);
const { LayoutClient, isLayoutCancelled } = clientFixture();
const client = new LayoutClient();
client.setSnapshot(data);

async function measure(operation, request) {
	const start = performance.now();
	const layout = await request();
	const elapsed = performance.now() - start;
	assert.equal(layout.notes.length, data.notes.length);
	assert.equal(layout.blocks.length, count);
	console.log(`${operation}: ${elapsed.toFixed(1)} ms`);
}

console.log(
	`Node ${process.version}, ${count} roots, ${data.notes.length} notes; bundled worker round trips, no SVG`,
);
try {
	await measure("Cold balance 0, spacing 112", () =>
		client.layoutSnapshot(0, 112),
	);
	await measure("Warm balance 35, spacing 112", () =>
		client.layoutSnapshot(35, 112),
	);
	await measure("Changed spacing 116", () => client.layoutSnapshot(35, 116));
	await measure(
		"Commit endpoint during obsolete spacing request",
		async () => {
			const obsolete = assert.rejects(
				client.layoutSnapshot(0, 120),
				isLayoutCancelled,
			);
			const result = await client.layoutSnapshot(100, 120, true);
			await obsolete;
			assert.equal(
				new Set(result.blocks.map((block) => block.y)).size,
				1,
			);
			return result;
		},
	);
} finally {
	client.dispose();
}
