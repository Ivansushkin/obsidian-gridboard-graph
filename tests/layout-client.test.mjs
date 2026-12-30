import assert from "node:assert/strict";
import test from "node:test";
import { clientFixture } from "./fixtures/layout-client.mjs";

const snapshot = {
	folders: ["A", "B", "B/Nested", "C"],
	notes: [
		{ id: "A/one.md", label: "One", folder: "A", hasNoteProperties: true },
		{ id: "B/Nested/photo.png", label: "Photo", folder: "B/Nested" },
		...["a", "b", "c", "d"].map((label) => ({
			id: `C/${label}.md`,
			label,
			folder: "C",
		})),
	],
	links: [{ source: "A/one.md", target: "C/a.md" }],
};
const emptySnapshot = { folders: [], notes: [], links: [] };

function openClient(t) {
	const { LayoutClient, ...fixture } = clientFixture();
	const client = new LayoutClient();
	t.after(() => client.dispose());
	client.setSnapshot(snapshot);
	return {
		client,
		...fixture,
		expectCancellation: (balance) =>
			assert.rejects(
				client.layoutSnapshot(balance, 112),
				fixture.isLayoutCancelled,
			),
	};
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
		{ enabled: false, exceptions: ["C"], rootCollapsed: false },
		4,
	);
	const notes = new Map(updated.notes.map((note) => [note.id, note]));
	const property = notes.get("A/one.md");
	const photo = notes.get("B/Nested/photo.png");
	const left = notes.get("C/d.md");
	const right = notes.get("C/a.md");
	assert.deepEqual(updated.links, snapshot.links);
	assert.equal(property.showsNoteProperties, true);
	assert.ok(property.height > original.notes[0].height);
	assert.ok(photo.height > original.notes[1].height);
	assert.equal(left.mode, "compact-grid");
	assert.equal(left.y, right.y);
	assert.ok(left.x < right.x);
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
	assert.deepEqual(folded.links, []);
	assert.ok(!folded.notes.some(({ folder }) => folder === "C"));

	client.setSnapshot(emptySnapshot);
	assert.equal((await client.layoutSnapshot(0, 112)).notes.length, 0);
	assert.equal(instances.length, 1);
	assert.deepEqual(
		instances[0].messages.map(({ data }) => data),
		[snapshot, undefined, undefined, emptySnapshot],
	);
});

test("the worker switches properties for one folder on the same snapshot", async (t) => {
	const { client, instances } = openClient(t);
	const select = (paths) =>
		client.layoutSnapshot(
			0,
			112,
			false,
			[],
			false,
			"name-asc",
			false,
			undefined,
			3,
			[],
			paths,
		);
	await select([]);
	const stale = assert.rejects(select(["B"]), (e) => e.name === "AbortError");
	const graph = await select(["A"]);
	await stale;
	assert.equal(graph.notes.find((n) => n.id === "A/one.md").width, 260);
	assert.equal(instances[0].messages.at(-1).data, undefined);
});

test("the worker repacks folded titles when font metrics change", async (t) => {
	const { client } = openClient(t);
	const run = async (wrapped) =>
		(
			await client.layoutSnapshot(
				0,
				112,
				false,
				[],
				false,
				"name-asc",
				false,
				undefined,
				3,
				["A"],
				[],
				wrapped,
			)
		).folders.find((f) => f.id === "A").height;
	assert.equal(await run([]), 73);
	assert.equal(await run(["A"]), 89);
});

test("only the newest request survives supersession, including an obsolete response failure or crash", async (t) => {
	for (const failure of ["none", "response", "transport"]) {
		const { client, expectCancellation, instances } = openClient(t);
		const active = expectCancellation(-100);
		const skipped = expectCancellation(0);
		const latest = client.layoutSnapshot(100, 112);
		const worker = instances[0];
		assert.equal(worker.messages.length, 1);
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

test("committing a preview reuses compatible work and preempts obsolete layouts", async (t) => {
	for (const change of ["balance", "spacing", "snapshot"]) {
		const { client, expectCancellation, instances } = openClient(t);
		const obsolete = expectCancellation(0);
		if (change === "snapshot") {
			client.setSnapshot(emptySnapshot);
		}
		// Commit spacing directly, or promote a preview that is already queued.
		const preview =
			change === "spacing"
				? client.layoutSnapshot(35, 116, true)
				: client.layoutSnapshot(35, 112);
		if (change !== "spacing") {
			client.prioritizePending();
		}
		assert.equal(instances[0].closed, change !== "balance", change);
		await obsolete;
		assert.deepEqual(
			(await preview).links,
			change === "snapshot" ? [] : snapshot.links,
			change,
		);
	}
});

test("cancellation allows a fresh layout, disposal releases the worker permanently", async (t) => {
	const { client, instances, revoked, expectCancellation } = openClient(t);
	const active = expectCancellation(0);
	const pending = expectCancellation(35);
	client.cancel();
	await Promise.all([active, pending]);
	assert.equal(instances[0].closed, true);
	assert.deepEqual(
		(await client.layoutSnapshot(100, 112)).links,
		snapshot.links,
	);

	const final = expectCancellation(0);
	client.dispose();
	await final;
	await expectCancellation(0);
	assert.equal(instances[1].closed, true);
	assert.equal(revoked.length, 2);
});
