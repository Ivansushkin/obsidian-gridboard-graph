import assert from "node:assert/strict";
import test from "node:test";
import { clientFixture } from "./fixtures/layout-client.mjs";

const data = {
	folders: [],
	notes: ["A/one.md", "B/Nested/two.md", "C/three.md"].map((id) => ({
		id,
		label: id,
		folder: id.slice(0, id.lastIndexOf("/")),
	})),
	links: [],
};

test("the embedded worker calculates layouts and reuses its live instance", async () => {
	const { LayoutClient, instances, revoked } = clientFixture();
	const client = new LayoutClient();
	try {
		const column = await client.layout(data, -100);
		assert.equal(new Set(column.blocks.map((block) => block.x)).size, 1);
		const row = await client.layout(data, 100);
		const compact = await client.layout(data, 100, 0);
		const spacious = await client.layout(data, 100, 224);
		assert.equal(row.blocks[0].width - compact.blocks[0].width, 80);
		assert.equal(spacious.blocks[0].width - compact.blocks[0].width, 160);
		assert.equal(new Set(row.blocks.map((block) => block.y)).size, 1);
		assert.equal(row.notes.length, 3);
		assert.equal(instances.length, 1);
	} finally {
		client.dispose();
	}
	assert.equal(instances[0].closed, true);
	assert.equal(revoked.length, 1);
});

test("superseded requests reject and only the newest queued snapshot is calculated", async () => {
	const { LayoutClient, isLayoutCancelled, instances } = clientFixture();
	const client = new LayoutClient();
	try {
		const first = client.layout(data, -100);
		const firstRejected = assert.rejects(first, isLayoutCancelled);
		const middle = client.layout(data, 0);
		const middleRejected = assert.rejects(middle, isLayoutCancelled);
		const newest = client.layout(data, 100, 0);
		await Promise.all([firstRejected, middleRejected]);
		const result = await newest;
		assert.equal(new Set(result.blocks.map((block) => block.y)).size, 1);
		assert.equal(instances[0].sent, 2);
		assert.equal(result.blocks.find(({ id }) => id === "A").width, 236);
	} finally {
		client.dispose();
	}
});

test("disposal cancels pending work and prevents a later worker restart", async () => {
	const { LayoutClient, isLayoutCancelled, instances, revoked } =
		clientFixture();
	const client = new LayoutClient();
	const pending = client.layout(data, 0);
	const rejected = assert.rejects(pending, isLayoutCancelled);
	client.dispose();
	await rejected;
	await assert.rejects(client.layout(data, 0), isLayoutCancelled);
	assert.equal(instances.length, 1);
	assert.equal(instances[0].closed, true);
	assert.equal(revoked.length, 1);
});

test("queued requests retain their submitted data when caller objects change", async () => {
	const { LayoutClient, isLayoutCancelled } = clientFixture();
	const client = new LayoutClient();
	try {
		const active = client.layout(data, -100);
		const rejected = assert.rejects(active, isLayoutCancelled);
		const snapshot = structuredClone(data);
		const pending = client.layout(snapshot, 100);
		snapshot.notes[0].label = "Changed after submission";
		await rejected;
		const result = await pending;
		assert.equal(
			result.notes.find((note) => note.id === "A/one.md").label,
			"A/one.md",
		);
	} finally {
		client.dispose();
	}
});

test("worker failure is sanitized and the next request creates a fresh worker", async () => {
	const { LayoutClient, instances } = clientFixture();
	const client = new LayoutClient();
	try {
		const pending = client.layout(data, 0);
		const rejected = assert.rejects(pending, {
			message: "Could not calculate graph layout",
		});
		instances[0].onerror({ preventDefault() {} });
		await rejected;
		assert.equal(instances[0].closed, true);
		const result = await client.layout(data, 100);
		assert.equal(result.notes.length, 3);
		assert.equal(instances.length, 2);
	} finally {
		client.dispose();
	}
});

test("a failed obsolete calculation or crashed worker preserves the newest queued layout", async () => {
	for (const failure of ["response", "transport"]) {
		const { LayoutClient, isLayoutCancelled, instances } = clientFixture();
		const client = new LayoutClient();
		try {
			const old = assert.rejects(
				client.layout(data, 0),
				isLayoutCancelled,
			);
			const pending = client.layout(data, 100);
			const worker = instances[0];
			if (failure === "response") {
				worker.onmessage({
					data: { id: worker.messages[0].id, error: true },
				});
			} else {
				worker.onerror({ preventDefault() {} });
			}
			await old;
			const result = await pending;
			assert.equal(
				new Set(result.blocks.map((block) => block.y)).size,
				1,
			);
		} finally {
			client.dispose();
		}
	}
});

const canonical = { ...data, folders: ["A", "B", "B/Nested", "C"] };

test("the worker applies and restores folder geometry on the same data revision", async () => {
	const { LayoutClient, instances } = clientFixture();
	const client = new LayoutClient();
	try {
		client.setSnapshot(canonical);
		const expanded = await client.layoutSnapshot(0, 112);
		const compact = await client.layoutSnapshot(0, 112, true, ["A", "C"]);
		assert.deepEqual(
			compact.notes.map((note) => note.height),
			[24, 48, 24],
		);
		assert.ok(compact.blocks[0].height < expanded.blocks[0].height);
		assert.deepEqual(await client.layoutSnapshot(0, 112), expanded);
		assert.deepEqual(
			instances[0].messages.map((m) => Boolean(m.data)),
			[true, false, false],
		);
	} finally {
		client.dispose();
	}
});

test("slider changes send one graph snapshot and a new revision replaces it", async () => {
	const { LayoutClient, instances } = clientFixture();
	const client = new LayoutClient();
	try {
		client.setSnapshot(canonical);
		await client.layoutSnapshot(0, 112);
		const result = await client.layoutSnapshot(35, 112);
		assert.equal(result.notes.length, 3);
		client.setSnapshot({ folders: [], notes: [], links: [] });
		assert.equal((await client.layoutSnapshot(35, 112)).notes.length, 0);
		assert.deepEqual(
			instances[0].messages.map((m) => Boolean(m.data)),
			[true, false, true],
		);
	} finally {
		client.dispose();
	}
});

test("a final endpoint and changed spacing can bypass obsolete dense packing", async () => {
	for (const [balance, spacing] of [
		[100, 112],
		[0, 116],
	]) {
		const { LayoutClient, isLayoutCancelled, instances } = clientFixture();
		const client = new LayoutClient();
		try {
			client.setSnapshot(canonical);
			const obsolete = assert.rejects(
				client.layoutSnapshot(0, 112),
				isLayoutCancelled,
			);
			const final = client.layoutSnapshot(balance, spacing, true);
			assert.equal(instances[0].closed, true);
			await obsolete;
			assert.equal((await final).notes.length, 3);
		} finally {
			client.dispose();
		}
	}
});

test("returning to the displayed layout cancels work and retains the data for future preferences", async () => {
	const { LayoutClient, instances, isLayoutCancelled } = clientFixture();
	const client = new LayoutClient();
	try {
		client.setSnapshot(canonical);
		await client.layoutSnapshot(-100, 112);
		client.cancel();
		assert.equal(instances[0].closed, false);
		const obsolete = assert.rejects(
			client.layoutSnapshot(0, 116),
			isLayoutCancelled,
		);
		const pending = assert.rejects(
			client.layoutSnapshot(0, 120),
			isLayoutCancelled,
		);
		client.cancel();
		await Promise.all([obsolete, pending]);
		assert.equal(instances[0].closed, true);
		assert.equal((await client.layoutSnapshot(100, 112)).notes.length, 3);
	} finally {
		client.dispose();
	}
});

test("committing a queued request preserves its promise and reuses compatible in-flight packing", async () => {
	for (const scenario of ["new revision", "endpoint", "same bank"]) {
		const { LayoutClient, instances, isLayoutCancelled } = clientFixture();
		const client = new LayoutClient();
		try {
			client.setSnapshot(canonical);
			const obsolete = assert.rejects(
				client.layoutSnapshot(0, 112),
				isLayoutCancelled,
			);
			if (scenario === "new revision") {
				client.setSnapshot({
					folders: ["Replacement"],
					notes: [],
					links: [],
				});
			}
			const balance = scenario === "endpoint" ? 100 : 35;
			const result = Promise.allSettled([
				client.layoutSnapshot(balance, 112),
			]);
			assert.equal(instances[0].sent, 1);
			client.prioritizePending();
			client.prioritizePending();
			assert.equal(instances[0].closed, scenario !== "same bank");
			await obsolete;
			const [outcome] = await result;
			assert.equal(outcome.status, "fulfilled");
			assert.equal(
				outcome.value.blocks.length,
				scenario === "new revision" ? 1 : 3,
			);
			assert.deepEqual(
				instances.flatMap((worker) =>
					worker.messages.map((message) => message.balance),
				),
				[0, balance],
			);
		} finally {
			client.dispose();
		}
	}
});
