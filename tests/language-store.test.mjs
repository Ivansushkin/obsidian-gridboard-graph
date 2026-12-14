import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import test from "node:test";
import { Script } from "node:vm";

const storeBundle = new Script(
	buildSync({
		entryPoints: ["src/settings/store.ts"],
		bundle: true,
		write: false,
		format: "cjs",
	}).outputFiles[0].text,
);

function fixture(t, onChange = () => {}) {
	const factory = new IDBFactory();
	const module = { exports: {} };
	storeBundle.runInNewContext({
		module,
		indexedDB: factory,
		BroadcastChannel,
		Error,
	});
	const { SettingsStore } = module.exports;
	const stores = [];
	t.after(() => stores.forEach((store) => store.dispose()));
	return {
		factory,
		create(callback = onChange, vault = "/synthetic/first") {
			const store = new SettingsStore(vault, callback);
			stores.push(store);
			return store;
		},
	};
}

function requestResult(request) {
	return new Promise((resolve, reject) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
		request.onblocked = () =>
			reject(new Error("Connection was not released"));
	});
}

async function openProfile(factory) {
	const request = factory.open("gridboard", 1);
	request.onupgradeneeded = () => {
		request.result.createObjectStore("settings");
	};
	return requestResult(request);
}

async function seedProfile(factory, entries) {
	const db = await openProfile(factory);
	try {
		const transaction = db.transaction("settings", "readwrite");
		const settings = transaction.objectStore("settings");
		for (const [key, value] of entries) {
			settings.put(value, key);
		}
		await new Promise((resolve, reject) => {
			transaction.oncomplete = resolve;
			transaction.onabort = () => reject(transaction.error);
		});
	} finally {
		db.close();
	}
}

async function readProfile(factory, key) {
	const db = await openProfile(factory);
	try {
		return await requestResult(
			db.transaction("settings").objectStore("settings").get(key),
		);
	} finally {
		db.close();
	}
}

/** Abort a transaction after the matching write request has succeeded. */
function abortAfterPut(t, targetKey) {
	const put = IDBObjectStore.prototype.put;
	return t.mock.method(
		IDBObjectStore.prototype,
		"put",
		function (value, key) {
			const request = put.call(this, value, key);
			if (key === targetKey) {
				request.addEventListener("success", () =>
					this.transaction.abort(),
				);
			}
			return request;
		},
	);
}

/** Compare only the fields exercised by a storage scenario. */
function assertFields(snapshot, expected) {
	for (const [key, value] of Object.entries(expected)) {
		assert.deepEqual(structuredClone(snapshot[key]), value, key);
	}
}

test("local settings seed once, promote together and reopen by full vault path", async (t) => {
	const { create } = fixture(t);
	const first = create();
	const secondPath = "/synthetic/other/first";
	const second = create(() => {}, secondPath);
	const initial = {
		language: "ru",
		layoutBalance: -24,
		blockSpacing: 500,
		colorOverrides: { light: {}, dark: { folder: "#224466" } },
		collapsedFolders: ["Projects"],
		foldedFolders: ["Archive"],
		searchScope: "folders",
		fileSortOrder: "name-desc",
		imagePreviews: false,
		showNoteProperties: true,
		splitOnOpen: true,
		dismissedReleaseNotesVersion: "1.1.0",
	};
	await first.write(initial, 0);
	await first.setShared(false, 0);
	assertFields(await second.read(), initial);

	const firstLocal = {
		...initial,
		layoutBalance: 100,
		blockSpacing: 0,
		colorOverrides: { light: { folder: "#335577" }, dark: {} },
		collapsedFolders: ["Projects/First"],
		foldedFolders: ["Projects/First"],
		searchScope: "files",
		fileSortOrder: "modified-desc",
		showNoteProperties: false,
		dismissedReleaseNotesVersion: "1.2.0",
	};
	const secondLocal = {
		...initial,
		layoutBalance: -100,
		blockSpacing: 56,
		colorOverrides: { light: {}, dark: { folder: "#446688" } },
		collapsedFolders: ["Projects/Second"],
		foldedFolders: ["Projects/Second"],
		searchScope: "notes",
		fileSortOrder: "extension-desc",
		imagePreviews: true,
		splitOnOpen: false,
	};
	await first.write(firstLocal, 1);
	await second.write(secondLocal, 1);
	assertFields(await first.read(), firstLocal);
	assertFields(await second.read(), secondLocal);

	await first.setShared(true, 1);
	assertFields(await second.read(), {
		...firstLocal,
		shared: true,
		scopeRevision: 2,
	});
	await first.write({ showNoteProperties: true, blockSpacing: 112 }, 2);
	await second.setShared(false, 2);
	first.dispose();
	second.dispose();
	assertFields(await create().read(), firstLocal);
	assertFields(await create(() => {}, secondPath).read(), {
		...secondLocal,
		shared: false,
		scopeRevision: 3,
	});
});

test("a stale or missing scope revision cannot overwrite either scope", async (t) => {
	const { create, factory } = fixture(t);
	const first = create();
	const secondPath = "/synthetic/second";
	const second = create(() => {}, secondPath);
	await first.write({ language: "ru" }, 0);
	await second.read();
	await first.setShared(false, 0);
	await first.write({ language: "en" }, 1);

	await assert.rejects(
		second.write({ language: "ja" }),
		/invalid settings scope/iu,
	);
	await assert.rejects(
		second.setShared(true, "1"),
		/invalid settings scope/iu,
	);
	await assert.rejects(
		second.write({ language: "ja" }, 0),
		/scope changed/iu,
	);
	await assert.rejects(second.setShared(true, 0), /scope changed/iu);
	assert.equal((await readProfile(factory, "preferences")).language, "ru");
	assert.equal((await first.read()).language, "en");
	assert.equal((await second.read()).language, "ru");
});

test(
	"another vault rereads the committed scope and promoted preferences on notification",
	{ timeout: 2000 },
	async (t) => {
		const { create } = fixture(t);
		const writer = create();
		await writer.write({ language: "ru" }, 0);
		let receive;
		const reader = create(
			() => receive?.(reader.read()),
			"/synthetic/reader",
		);
		await reader.read();

		const local = new Promise((resolve) => {
			receive = resolve;
		});
		await writer.setShared(false, 0);
		assert.equal((await local).shared, false);
		const changed = new Promise((resolve) => {
			receive = resolve;
		});
		await writer.write({ language: "ja", layoutBalance: 6 }, 1);
		assert.equal((await changed).language, "ru");

		const promoted = new Promise((resolve) => {
			receive = resolve;
		});
		await writer.setShared(true, 1);
		assertFields(await promoted, {
			shared: true,
			scopeRevision: 2,
			language: "ja",
			layoutBalance: 6,
		});
	},
);

test("concurrent field writes preserve both changes", async (t) => {
	const { create } = fixture(t);
	const first = create();
	const second = create(() => {}, "/synthetic/second");
	await Promise.all([
		first.write({ language: "ja" }, 0),
		second.write({ layoutBalance: 4 }, 0),
	]);
	assertFields(await first.read(), {
		language: "ja",
		layoutBalance: 4,
	});
});

test("concurrent palette writes merge and a reset removes only the selected theme", async (t) => {
	const { create } = fixture(t);
	const first = create();
	const second = create(() => {}, "/synthetic/second");
	await Promise.all([
		first.setPaletteColor("light", "script", "#a855f7", 0),
		second.setPaletteColor("light", "json", "#f97316", 0),
		first.setPaletteColor("dark", "folder", "#113355", 0),
	]);
	assert.deepEqual(structuredClone((await first.read()).colorOverrides), {
		light: { script: "#a855f7", json: "#f97316" },
		dark: { folder: "#113355" },
	});
	await first.resetPalette("light", 0);
	assert.deepEqual(structuredClone((await second.read()).colorOverrides), {
		light: {},
		dark: { folder: "#113355" },
	});
	await first.setShared(false, 0);
	await assert.rejects(second.resetPalette("dark", 0), /scope changed/u);
	await assert.rejects(
		second.setPaletteColor("dark", "folder", "#000000", 0),
		/scope changed/u,
	);
	assert.equal((await second.read()).colorOverrides.dark.folder, "#113355");
});

test("concurrent folder actions merge full paths and reject a stale scope", async (t) => {
	const { create } = fixture(t);
	const first = create();
	const second = create(() => {}, "/synthetic/second");
	await Promise.all([
		first.setFoldersCollapsed(["B/history", "A", "A"], true, 0),
		second.setFoldersCollapsed(["A/history"], true, 0),
	]);
	const merged = ["A", "A/history", "B/history"];
	assert.deepEqual(Array.from((await first.read()).collapsedFolders), merged);
	await first.setShared(false, 0);
	await first.setFoldersCollapsed(["A", "B/history"], false, 1);
	await assert.rejects(
		second.setFoldersCollapsed(["A/history"], false, 0),
		/scope changed/u,
	);
	assert.deepEqual(Array.from((await first.read()).collapsedFolders), [
		"A/history",
	]);
	assert.deepEqual(
		Array.from((await second.read()).collapsedFolders),
		merged,
	);
});

test("aborting a bulk folder expansion retains all committed paths and allows a retry", async (t) => {
	const { create } = fixture(t);
	const store = create();
	await store.setFoldersCollapsed(["A", "B", "C"], true, 0);
	const patch = t.mock.method(IDBObjectStore.prototype, "put", function () {
		this.transaction.abort();
		throw new Error("Synthetic storage failure");
	});
	await assert.rejects(store.setFoldersCollapsed(["B", "A"], false, 0));
	patch.mock.restore();
	assert.deepEqual(Array.from((await store.read()).collapsedFolders), [
		"A",
		"B",
		"C",
	]);
	await store.setFoldersCollapsed(["B", "A"], false, 0);
	assert.deepEqual(Array.from((await store.read()).collapsedFolders), ["C"]);
});

test("folder display actions preserve legacy density while folded and update both path sets atomically", async (t) => {
	const { create, factory } = fixture(t);
	await seedProfile(factory, [["preferences", { collapsedFolders: ["A"] }]]);
	const first = create();
	const second = create(() => {}, "/synthetic/second");
	const old = await first.read();
	assert.deepEqual(Array.from(old.foldedFolders), []);
	assert.deepEqual(Array.from(old.collapsedFolders), ["A"]);
	await Promise.all([
		first.setFoldersDisplay(
			["A", "A/Child"],
			"folded",
			old.scopeRevision,
			true,
		),
		second.setFoldersDisplay(["B"], "folded", old.scopeRevision),
	]);
	const folded = await second.read();
	assert.deepEqual(Array.from(folded.foldedFolders), ["A", "A/Child", "B"]);
	assert.deepEqual(Array.from(folded.collapsedFolders), ["A"]);
	assert.equal(folded.grid.rootCollapsed, false);

	const patch = abortAfterPut(t, "preferences");
	await assert.rejects(
		first.setFoldersDisplay(["A", "B"], "compact", old.scopeRevision, true),
	);
	patch.mock.restore();
	assertFields(await second.read(), {
		foldedFolders: ["A", "A/Child", "B"],
		collapsedFolders: ["A"],
		grid: folded.grid,
	});
	const compact = await first.setFoldersDisplay(
		["A", "B"],
		"compact",
		old.scopeRevision,
		true,
	);
	assert.deepEqual(Array.from(compact.foldedFolders), ["A/Child"]);
	assert.deepEqual(Array.from(compact.collapsedFolders), ["A", "B"]);
	assert.equal(compact.grid.rootCollapsed, true);
});

test("a transaction abort after request success preserves the committed value and permits retry", async (t) => {
	const { create } = fixture(t);
	const store = create();
	await store.write({ dismissedReleaseNotesVersion: "1.1.0" }, 0);
	const published = t.mock.method(BroadcastChannel.prototype, "postMessage");
	const patch = abortAfterPut(t, "preferences");
	await assert.rejects(
		store.write({ dismissedReleaseNotesVersion: "1.2.0" }, 0),
		/transaction was aborted/iu,
	);
	patch.mock.restore();
	assert.equal(published.mock.callCount(), 0);
	assert.equal((await store.read()).dismissedReleaseNotesVersion, "1.1.0");
	await store.write({ dismissedReleaseNotesVersion: "1.2.0" }, 0);
	assert.equal((await store.read()).dismissedReleaseNotesVersion, "1.2.0");
	assert.equal(published.mock.callCount(), 1);
});

test("an aborted promotion leaves scope and shared preferences unchanged", async (t) => {
	const { create, factory } = fixture(t);
	const store = create();
	await store.write({ language: "ru", layoutBalance: 3 }, 0);
	await store.setShared(false, 0);
	await store.write({ language: "ja", layoutBalance: 6 }, 1);
	const patch = abortAfterPut(t, "scope");
	await assert.rejects(store.setShared(true, 1), /transaction was aborted/iu);
	patch.mock.restore();

	assertFields(await store.read(), {
		shared: false,
		scopeRevision: 1,
		language: "ja",
		layoutBalance: 6,
	});
	assertFields(await readProfile(factory, "preferences"), {
		language: "ru",
		layoutBalance: 3,
	});
	await store.setShared(true, 1);
	assertFields(await readProfile(factory, "preferences"), {
		language: "ja",
		layoutBalance: 6,
	});
});

test("an aborted first read leaves no half-initialized vault and can be retried", async (t) => {
	const { create, factory } = fixture(t);
	await seedProfile(factory, [["scope", { shared: false, revision: 4 }]]);
	const store = create();
	const patch = abortAfterPut(t, "preferences");
	await assert.rejects(store.read(), /aborted/iu);
	patch.mock.restore();
	const vaultKey = ["vault", "/synthetic/first"];
	assert.equal(await readProfile(factory, "preferences"), undefined);
	assert.equal(await readProfile(factory, vaultKey), undefined);
	assertFields(await store.read(), {
		shared: false,
		scopeRevision: 4,
	});
	assert.ok(await readProfile(factory, vaultKey));
});

test("old records gain new defaults without replacing existing preferences", async (t) => {
	const { create, factory } = fixture(t);
	const vaultKey = ["vault", "/synthetic/first"];
	const scope = { shared: false, revision: 7 };
	const shared = { language: "ru", searchScope: "folders" };
	const local = {
		language: "ja",
		layoutBalance: -35,
		imagePreviews: false,
		splitOnOpen: false,
	};
	await seedProfile(factory, [
		["scope", scope],
		["preferences", shared],
		[vaultKey, local],
	]);
	const patch = abortAfterPut(t, "preferences");
	const store = create();
	await assert.rejects(store.read(), /aborted/iu);
	patch.mock.restore();
	assert.deepEqual(await readProfile(factory, "preferences"), shared);
	assert.deepEqual(await readProfile(factory, vaultKey), local);
	assert.deepEqual(await readProfile(factory, "scope"), scope);

	const added = {
		showNoteProperties: true,
		dismissedReleaseNotesVersion: null,
	};
	assertFields(await store.read(), {
		...local,
		...added,
		shared: false,
		scopeRevision: 7,
	});
	assertFields(await readProfile(factory, "preferences"), {
		...shared,
		...added,
	});
	assertFields(await readProfile(factory, vaultKey), { ...local, ...added });
});

test("an unavailable database can be reopened on retry", async (t) => {
	const { create, factory } = fixture(t);
	const store = create();
	const patch = t.mock.method(factory, "open", () => {
		throw new Error("Synthetic database unavailable");
	});
	await assert.rejects(store.read());
	patch.mock.restore();
	assert.equal((await store.read()).language, "system");
});

test("disposing during database startup closes the late connection", async (t) => {
	const { create, factory } = fixture(t);
	const store = create();
	const pending = store.read();
	store.dispose();
	await assert.rejects(pending, /closed/iu);
	await requestResult(factory.deleteDatabase("gridboard"));
});

test("disposing during an active write aborts the transaction and releases its database", async (t) => {
	const { create, factory } = fixture(t);
	const store = create();
	const put = IDBObjectStore.prototype.put;
	const patch = t.mock.method(
		IDBObjectStore.prototype,
		"put",
		function (...args) {
			const request = put.apply(this, args);
			request.addEventListener("success", () => store.dispose());
			return request;
		},
	);
	await assert.rejects(store.write({ language: "ja" }, 0));
	patch.mock.restore();
	await requestResult(factory.deleteDatabase("gridboard"));
});

test("disposing after a transaction already aborted still releases the database", async (t) => {
	const { create, factory } = fixture(t);
	const store = create();
	await store.read();
	let disposalError;
	const patch = t.mock.method(IDBObjectStore.prototype, "put", function () {
		this.transaction.abort();
		try {
			store.dispose();
		} catch (error) {
			disposalError = error;
		}
		throw new Error("Synthetic aborted operation");
	});
	await assert.rejects(store.write({ language: "ja" }, 0));
	patch.mock.restore();
	assert.ifError(disposalError);
	await assert.rejects(store.read(), /closed/iu);
	await assert.rejects(store.write({ language: "ru" }, 0), /closed/iu);
	await requestResult(factory.deleteDatabase("gridboard"));
});

test("a later schema upgrade is not blocked by an existing store connection", async (t) => {
	const { create, factory } = fixture(t);
	const store = create();
	await store.read();
	const upgraded = await requestResult(factory.open("gridboard", 2));
	upgraded.close();
});

test("grid settings seed old profiles, merge folder changes, and follow the active scope", async (t) => {
	const { create, factory } = fixture(t);
	await seedProfile(factory, [
		["preferences", { collapsedFolders: ["Existing"] }],
	]);
	const first = create();
	const second = create(() => {}, "/synthetic/second");
	const initial = await first.read();
	assert.equal(initial.grid.enabled, false);
	assert.equal(initial.grid.rootCollapsed, false);
	assert.equal(initial.gridColumns, 3);
	for (const gridColumns of [2, 3.5, 10, "6"]) {
		await assert.rejects(
			first.write({ gridColumns }, initial.scopeRevision),
			/Invalid gridColumns/u,
		);
	}
	await first.write({ gridColumns: 9 }, initial.scopeRevision);
	assert.equal((await second.read()).gridColumns, 9);
	await first.setGridMode(true, undefined, initial.scopeRevision);
	await Promise.all([
		first.setGridMode(false, "A", initial.scopeRevision),
		second.setGridMode(false, "B/Nested", initial.scopeRevision),
	]);
	await first.setFoldersCollapsed(["A"], true, initial.scopeRevision, true);
	assert.deepEqual(Array.from((await second.read()).grid.exceptions), [
		"A",
		"B/Nested",
	]);
	assert.equal((await second.read()).grid.rootCollapsed, true);
	assert.deepEqual(Array.from((await first.read()).collapsedFolders), [
		"A",
		"Existing",
	]);
	const local = await first.setShared(false, initial.scopeRevision);
	await first.setGridMode(false, undefined, local.scopeRevision);
	await first.write({ gridColumns: 6 }, local.scopeRevision);
	assert.equal((await first.read()).gridColumns, 6);
	assert.equal((await second.read()).gridColumns, 9);
	assert.deepEqual(Array.from((await first.read()).grid.exceptions), []);
	assert.equal((await first.read()).grid.rootCollapsed, true);
	assert.equal((await second.read()).grid.enabled, true);
	await assert.rejects(
		second.setGridMode(false, "C", initial.scopeRevision),
		/scope changed/u,
	);
	const promoted = await first.setShared(true, local.scopeRevision);
	assert.equal(promoted.grid.enabled, false);
	assert.equal((await second.read()).gridColumns, 6);
	assert.deepEqual(Array.from((await second.read()).grid.exceptions), []);
});
