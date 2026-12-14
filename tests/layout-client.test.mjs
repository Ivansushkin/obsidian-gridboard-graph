import assert from "node:assert/strict";
import test from "node:test";
import { clientFixture } from "./fixtures/layout-client.mjs";

const snapshot = {
	folders: ["A", "B", "B/Nested", "C"],
	notes: [
		{ id: "A/one.md", label: "One", folder: "A", hasNoteProperties: true },
		{ id: "B/Nested/photo.png", label: "Photo", folder: "B/Nested" },
		{ id: "C/three.md", label: "Three", folder: "C" },
		{ id: "C/two.md", label: "Two", folder: "C" },
	],
	links: [{ source: "A/one.md", target: "C/three.md" }],
};
const emptySnapshot = { folders: [], notes: [], links: [] };

function openClient(t) {
	const { LayoutClient, ...fixture } = clientFixture();
	const client = new LayoutClient();
	t.after(() => client.dispose());
	client.setSnapshot(snapshot);
	return { client, ...fixture };
}

test("the embedded worker applies preferences without resending the snapshot until its revision changes", async (t) => {
	const { client, instances } = openClient(t);
	const original = await client.layoutSnapshot(0, 112);
	const updated = await client.layoutSnapshot(
		0,
		112,
		false,
		["C"],
		true,
		"name-desc",
		true,
	);
	const notes = new Map(updated.notes.map((note) => [note.id, note]));
	const property = notes.get("A/one.md");
	const photo = notes.get("B/Nested/photo.png");
	const three = notes.get("C/three.md");
	const two = notes.get("C/two.md");
	assert.deepEqual(updated.links, snapshot.links);
	assert.equal(property.showsNoteProperties, true);
	assert.ok(property.height > original.notes[0].height);
	assert.ok(photo.height > original.notes[1].height);
	assert.ok(three.height < original.notes[2].height);
	assert.ok(two.y < three.y);
	const folded = await client.layoutSnapshot(
		0,
		112,
		false,
		[],
		false,
		"name-asc",
		false,
		undefined,
		undefined,
		["C"],
	);
	assert.equal(folded.folders.find(({ id }) => id === "C").folded, true);
	assert.equal(
		folded.notes.some(({ folder }) => folder === "C"),
		false,
	);
	assert.deepEqual(folded.links, []);
	assert.deepEqual(await client.layoutSnapshot(0, 112), original);

	client.setSnapshot(emptySnapshot);
	assert.equal((await client.layoutSnapshot(0, 112)).notes.length, 0);
	assert.equal(instances.length, 1);
	assert.deepEqual(
		instances[0].messages.map(({ data }) => data),
		[snapshot, undefined, undefined, undefined, emptySnapshot],
	);
});

test("only the newest request survives supersession, including an obsolete response failure or crash", async (t) => {
	for (const failure of ["none", "response", "transport"]) {
		const { client, isLayoutCancelled, instances } = openClient(t);
		const active = assert.rejects(
			client.layoutSnapshot(-100, 112),
			isLayoutCancelled,
		);
		const skipped = assert.rejects(
			client.layoutSnapshot(0, 112),
			isLayoutCancelled,
		);
		const latest = client.layoutSnapshot(100, 112);
		const worker = instances[0];
		assert.equal(worker.sent, 1);
		if (failure === "response") {
			worker.onmessage({
				data: { id: worker.messages[0].id, error: true },
			});
		}
		if (failure === "transport") {
			worker.onerror({ preventDefault() {} });
		}
		await Promise.all([active, skipped]);
		const { blocks } = await latest;
		assert.equal(new Set(blocks.map(({ y }) => y)).size, 1, failure);
		assert.deepEqual(
			instances.flatMap(({ messages }) =>
				messages.map(({ balance }) => balance),
			),
			[-100, 100],
			failure,
		);
		assert.equal(instances.length, failure === "transport" ? 2 : 1);
	}
});

test("a crash rejects the current request and a retry restores the snapshot on a fresh worker", async (t) => {
	const { client, instances, revoked } = openClient(t);
	const detail = "synthetic worker detail";
	const failure = assert.rejects(
		client.layoutSnapshot(0, 112),
		(error) => error.name === "Error" && !error.message.includes(detail),
	);
	instances[0].onerror({ error: new Error(detail), preventDefault() {} });
	await failure;
	assert.equal(instances[0].closed, true);
	assert.equal(revoked.length, 1);

	assert.deepEqual(
		(await client.layoutSnapshot(100, 112)).links,
		snapshot.links,
	);
	assert.deepEqual(instances[1].messages[0].data, snapshot);
});

test("a final request bypasses obsolete dense packing when it needs a different bank", async (t) => {
	for (const [balance, spacing] of [
		[100, 112],
		[0, 116],
	]) {
		const { client, isLayoutCancelled, instances } = openClient(t);
		const obsolete = assert.rejects(
			client.layoutSnapshot(0, 112),
			isLayoutCancelled,
		);
		const final = client.layoutSnapshot(balance, spacing, true);
		assert.equal(instances[0].closed, true);
		await obsolete;
		assert.deepEqual((await final).links, snapshot.links);
		assert.equal(instances[1].messages[0].blockSpacing, spacing);
	}
});

test("committing an already queued preview keeps its result and reuses compatible in-flight packing", async (t) => {
	for (const replaceSnapshot of [false, true]) {
		const { client, isLayoutCancelled, instances } = openClient(t);
		const obsolete = assert.rejects(
			client.layoutSnapshot(0, 112),
			isLayoutCancelled,
		);
		if (replaceSnapshot) {
			client.setSnapshot(emptySnapshot);
		}
		const preview = client.layoutSnapshot(35, 112);
		client.prioritizePending();
		client.prioritizePending();
		assert.equal(instances[0].closed, replaceSnapshot);
		await obsolete;
		assert.deepEqual(
			(await preview).links,
			replaceSnapshot ? [] : snapshot.links,
		);
		assert.deepEqual(
			instances.flatMap(({ messages }) =>
				messages.map(({ balance }) => balance),
			),
			[0, 35],
		);
	}
});

test("cancelling preserves an idle worker and keeps the snapshot for future requests", async (t) => {
	const { client, instances, isLayoutCancelled } = openClient(t);
	await client.layoutSnapshot(-100, 112);
	client.cancel();
	assert.equal(instances[0].closed, false);

	const active = assert.rejects(
		client.layoutSnapshot(0, 116),
		isLayoutCancelled,
	);
	const pending = assert.rejects(
		client.layoutSnapshot(0, 120),
		isLayoutCancelled,
	);
	client.cancel();
	await Promise.all([active, pending]);
	assert.equal(instances[0].closed, true);
	assert.deepEqual(
		(await client.layoutSnapshot(100, 112)).links,
		snapshot.links,
	);
});

test("disposal cancels outstanding requests, revokes the worker URL and prevents restart", async (t) => {
	const { client, isLayoutCancelled, instances, revoked } = openClient(t);
	const active = assert.rejects(
		client.layoutSnapshot(0, 112),
		isLayoutCancelled,
	);
	const pending = assert.rejects(
		client.layoutSnapshot(35, 112),
		isLayoutCancelled,
	);
	client.dispose();
	await Promise.all([active, pending]);
	await assert.rejects(client.layoutSnapshot(0, 112), isLayoutCancelled);
	assert.equal(instances.length, 1);
	assert.equal(instances[0].closed, true);
	assert.equal(revoked.length, 1);
});

test("grid column changes keep the snapshot and discard the obsolete width", async (t) => {
	const { client, isLayoutCancelled, instances } = openClient(t);
	client.setSnapshot({
		...snapshot,
		notes: [
			...snapshot.notes,
			{ id: "C/four.md", label: "Four", folder: "C" },
			{ id: "C/five.md", label: "Five", folder: "C" },
		],
	});
	await client.layoutSnapshot(0, 112);
	const grid = { enabled: false, exceptions: ["C"], rootCollapsed: false };
	const request = (gridColumns) =>
		client.layoutSnapshot(
			0,
			112,
			false,
			["C"],
			false,
			"name-asc",
			false,
			grid,
			gridColumns,
		);
	const obsolete = assert.rejects(request(3), isLayoutCancelled);
	const latest = request(4);
	await obsolete;
	const result = await latest;
	assert.equal(result.folders.find(({ id }) => id === "C").contentWidth, 288);
	assert.ok(
		result.notes
			.filter(({ folder }) => folder === "C")
			.every(
				({ mode, width }) => mode === "compact-grid" && width === 63,
			),
	);
	assert.equal(
		result.notes.find(({ folder }) => folder === "A").mode,
		"list",
	);
	assert.equal(instances.length, 1);
	assert.equal(instances[0].messages.filter(({ data }) => data).length, 1);
});
