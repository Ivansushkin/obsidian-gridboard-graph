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

const emptyOverrides = { light: {}, dark: {} };

test("theme palettes merge concurrent edits and reset only one theme", async (t) => {
	const { create, factory } = fixture(t);
	await seedProfile(factory, [
		[
			"preferences",
			{
				language: "ru",
				colorOverrides: {
					light: { markdown: "#345678" },
					dark: { markdown: "#123456" },
				},
			},
		],
		[
			["vault", "/synthetic/second"],
			{ colorOverrides: { light: { folder: "#224466" }, dark: {} } },
		],
	]);
	let notification;
	const first = create();
	const second = create(() => notification?.(), "/synthetic/second");
	const initial = await first.read();
	assert.deepEqual(structuredClone(initial.colorOverrides), {
		light: { markdown: "#345678" },
		dark: { markdown: "#123456" },
	});
	assert.equal(initial.language, "ru");
	await Promise.all([
		first.setPaletteColor("light", "script", "#a855f7", 0),
		second.setPaletteColor("light", "json", "#f97316", 0),
		first.setPaletteColor("dark", "folder", "#113355", 0),
	]);
	assert.deepEqual(structuredClone((await first.read()).colorOverrides), {
		light: { markdown: "#345678", script: "#a855f7", json: "#f97316" },
		dark: { markdown: "#123456", folder: "#113355" },
	});
	const changed = new Promise((resolve) => {
		notification = resolve;
	});
	await first.resetPalette("light", 0);
	await changed;
	assert.deepEqual(structuredClone((await second.read()).colorOverrides), {
		light: {},
		dark: { markdown: "#123456", folder: "#113355" },
	});
	await first.setShared(false, 0);
	assert.deepEqual(structuredClone((await second.read()).colorOverrides), {
		light: { folder: "#224466" },
		dark: {},
	});
	await first.setPaletteColor("dark", "script", "#22c55e", 1);
	await second.setPaletteColor("dark", "script", "#ef4444", 1);
	await first.setShared(true, 1);
	assert.equal((await second.read()).colorOverrides.dark.script, "#22c55e");
	await second.setShared(false, 2);
	await assert.rejects(second.resetPalette("dark", 2), /scope changed/u);
	await assert.rejects(
		second.setPaletteColor("light", "script", "#000000", 2),
		/scope changed/u,
	);
	second.dispose();
	const reopened = await create(() => {}, "/synthetic/second").read();
	assert.equal(reopened.colorOverrides.dark.script, "#ef4444");
	assert.equal(reopened.colorOverrides.light.folder, "#224466");
});

test("block spacing defaults when absent and follows shared and independent vault settings", async (t) => {
	const { create, factory } = fixture(t);
	await seedProfile(factory, [
		[
			"preferences",
			{
				language: "ru",
				layoutBalance: 24,
				colorOverrides: { light: {}, dark: { folder: "#22c55e" } },
			},
		],
	]);
	const first = create();
	const second = create(() => {}, "/synthetic/second");
	assert.equal((await first.read()).blockSpacing, 112);
	assert.equal((await readProfile(factory, "preferences")).blockSpacing, 112);
	await first.write({ blockSpacing: 500 }, 0);
	assert.equal((await second.read()).blockSpacing, 500);
	await first.setShared(false, 0);
	await first.write({ blockSpacing: 0 }, 1);
	await second.write({ blockSpacing: 56 }, 1);
	await first.setShared(true, 1);
	assert.equal((await second.read()).blockSpacing, 0);
	await second.setShared(false, 2);
	assert.equal((await first.read()).blockSpacing, 0);
	assert.equal((await second.read()).blockSpacing, 56);
	second.dispose();
	assert.equal(
		(await create(() => {}, "/synthetic/second").read()).blockSpacing,
		56,
	);
	const snapshot = await first.read();
	assert.equal(snapshot.language, "ru");
	assert.equal(snapshot.layoutBalance, 24);
	assert.equal(snapshot.colorOverrides.dark.folder, "#22c55e");
	for (const blockSpacing of [-4, 504, 1, 2.5, NaN, Infinity, "112", null]) {
		await assert.rejects(
			first.write({ blockSpacing }, 3),
			/Invalid blockSpacing/,
		);
	}
	assert.equal((await first.read()).blockSpacing, 0);
});

test("search and sorting preferences default, follow settings scope and survive reopening", async (t) => {
	const { create, factory } = fixture(t);
	await seedProfile(factory, [
		["preferences", { language: "ru", layoutBalance: 24 }],
	]);
	const first = create();
	const second = create(() => {}, "/synthetic/second");
	assert.equal((await first.read()).searchScope, "all");
	assert.equal((await first.read()).fileSortOrder, "name-asc");
	assert.equal(
		(await readProfile(factory, "preferences")).searchScope,
		"all",
	);
	await first.write(
		{ searchScope: "folders", fileSortOrder: "name-desc" },
		0,
	);
	assert.equal((await second.read()).searchScope, "folders");
	assert.equal((await second.read()).fileSortOrder, "name-desc");
	await first.setShared(false, 0);
	await first.write(
		{ searchScope: "notes", fileSortOrder: "modified-desc" },
		1,
	);
	await second.write(
		{ searchScope: "files", fileSortOrder: "extension-desc" },
		1,
	);
	await first.setShared(true, 1);
	assert.equal((await second.read()).searchScope, "notes");
	assert.equal((await second.read()).fileSortOrder, "modified-desc");
	await second.setShared(false, 2);
	assert.equal((await first.read()).searchScope, "notes");
	assert.equal((await second.read()).searchScope, "files");
	second.dispose();
	const reopened = create(() => {}, "/synthetic/second");
	assert.equal((await reopened.read()).searchScope, "files");
	assert.equal((await reopened.read()).fileSortOrder, "extension-desc");
	assert.equal((await reopened.read()).language, "ru");
	for (const searchScope of ["invalid", "", null, 12]) {
		await assert.rejects(
			reopened.write({ searchScope }, 3),
			/searchScope/u,
		);
	}
	assert.equal((await reopened.read()).searchScope, "files");
	await assert.rejects(
		reopened.write({ fileSortOrder: "invalid" }, 3),
		/fileSortOrder/u,
	);
});

test("image previews default off and follow shared and local settings", async (t) => {
	const { create, factory } = fixture(t);
	await seedProfile(factory, [["preferences", { language: "ru" }]]);
	const first = create();
	const second = create(() => {}, "/synthetic/second");
	assert.equal((await first.read()).imagePreviews, false);
	await first.write({ imagePreviews: true }, 0);
	assert.equal((await second.read()).imagePreviews, true);
	await first.setShared(false, 0);
	await first.write({ imagePreviews: false }, 1);
	assert.equal((await second.read()).imagePreviews, true);
	await first.setShared(true, 1);
	assert.equal((await second.read()).imagePreviews, false);
	await second.setShared(false, 2);
	second.dispose();
	const reopened = create(() => {}, "/synthetic/second");
	assert.equal((await reopened.read()).imagePreviews, true);
	await assert.rejects(
		reopened.write({ imagePreviews: "true" }, 3),
		/imagePreviews/u,
	);
});

test("split screen defaults on and preserves explicitly disabled vault settings", async (t) => {
	const { create, factory } = fixture(t);
	await seedProfile(factory, [["preferences", { language: "ru" }]]);
	const first = create();
	const secondVault = "/synthetic/second";
	const second = create(() => {}, secondVault);
	assert.equal((await first.read()).splitOnOpen, true);
	assert.equal((await second.read()).splitOnOpen, true);
	await first.setShared(false, 0);
	await first.write({ splitOnOpen: false }, 1);
	assert.equal((await second.read()).splitOnOpen, true);
	await first.setShared(true, 1);
	assert.equal((await second.read()).splitOnOpen, false);
	await assert.rejects(
		second.write({ splitOnOpen: true }, 1),
		/scope changed/u,
	);
	await second.setShared(false, 2);
	first.dispose();
	assert.equal((await create().read()).splitOnOpen, false);
	second.dispose();
	const reopened = create(() => {}, secondVault);
	assert.equal((await reopened.read()).splitOnOpen, true);
	await assert.rejects(
		reopened.write({ splitOnOpen: "false" }, 3),
		/Invalid splitOnOpen/u,
	);
	assert.equal((await reopened.read()).splitOnOpen, true);
});

test("aborted search scope writes preserve the committed scope and permit retry", async (t) => {
	const { create } = fixture(t);
	const store = create();
	await store.write({ searchScope: "folders" }, 0);
	const patch = t.mock.method(IDBObjectStore.prototype, "put", function () {
		this.transaction.abort();
		throw new Error("Synthetic storage failure");
	});
	await assert.rejects(store.write({ searchScope: "files" }, 0));
	patch.mock.restore();
	assert.equal((await store.read()).searchScope, "folders");
	await store.write({ searchScope: "notes" }, 0);
	assert.equal((await store.read()).searchScope, "notes");
});

test("folder actions merge full paths from concurrent windows and remain local after changing scope", async (t) => {
	const { create, factory } = fixture(t);
	await seedProfile(factory, [["preferences", { language: "ru" }]]);
	const first = create();
	const second = create(() => {}, "/synthetic/second");
	assert.deepEqual(Array.from((await first.read()).collapsedFolders), []);
	await Promise.all([
		first.setFoldersCollapsed(["B/history", "A", "A"], true, 0),
		second.setFoldersCollapsed(["A/history"], true, 0),
	]);
	assert.deepEqual(Array.from((await first.read()).collapsedFolders), [
		"A",
		"A/history",
		"B/history",
	]);
	await first.setShared(false, 0);
	await first.setFoldersCollapsed(["A", "B/history"], false, 1);
	await assert.rejects(
		second.setFoldersCollapsed(["A/history"], false, 0),
		/scope/iu,
	);
	assert.deepEqual(Array.from((await first.read()).collapsedFolders), [
		"A/history",
	]);
	assert.deepEqual(Array.from((await second.read()).collapsedFolders), [
		"A",
		"A/history",
		"B/history",
	]);
	await first.setShared(true, 1);
	assert.deepEqual(Array.from((await second.read()).collapsedFolders), [
		"A/history",
	]);
	await second.setShared(false, 2);
	second.dispose();
	assert.deepEqual(
		Array.from(
			(await create(() => {}, "/synthetic/second").read())
				.collapsedFolders,
		),
		["A", "A/history", "B/history"],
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

test("a profile defaults to system and persists its language across store instances", async (t) => {
	const { create, factory } = fixture(t);
	const first = create();
	assert.equal((await first.read()).language, "system");
	await first.write({ language: "zh-TW" }, 0);
	first.dispose();
	const second = create();
	assert.equal((await second.read()).language, "zh-TW");
	assert.deepEqual(await factory.databases(), [
		{ name: "gridboard", version: 1 },
	]);
});

test(
	"another vault is notified after the committed language is readable",
	{ timeout: 2000 },
	async (t) => {
		const { create } = fixture(t);
		const writer = create();
		let resolveChange;
		const changed = new Promise((resolve) => {
			resolveChange = resolve;
		});
		const reader = create(() => {
			void reader
				.read()
				.then((snapshot) => resolveChange(snapshot.language));
		});
		await reader.read();
		await writer.write({ language: "ja" }, 0);
		assert.equal(await changed, "ja");
	},
);

test("invalid saved values fall back to system and invalid writes are rejected", async (t) => {
	const { create, factory } = fixture(t);
	const store = create();
	await seedProfile(factory, [
		[
			"preferences",
			{ language: "unsupported", layoutBalance: 5, blockSpacing: 3 },
		],
	]);
	const snapshot = await store.read();
	assert.equal(snapshot.language, "system");
	assert.equal(snapshot.layoutBalance, 5);
	assert.equal(snapshot.blockSpacing, 112);
	await assert.rejects(
		store.write({ language: "unsupported" }, 0),
		/language/iu,
	);
	assert.equal((await store.read()).language, "system");
});

test("an aborted write preserves the previous committed language and permits retry", async (t) => {
	const { create } = fixture(t);
	const store = create();
	await store.write({ language: "ru" }, 0);
	const patch = t.mock.method(IDBObjectStore.prototype, "put", function () {
		this.transaction.abort();
		throw new Error("Synthetic storage failure");
	});
	await assert.rejects(store.write({ language: "en" }, 0));
	patch.mock.restore();
	assert.equal((await store.read()).language, "ru");
	await store.write({ language: "kk" }, 0);
	assert.equal((await store.read()).language, "kk");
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

test("disposing releases connections and refuses subsequent operations", async (t) => {
	const { create, factory } = fixture(t);
	const store = create();
	await store.read();
	store.dispose();
	store.dispose();
	await assert.rejects(store.read(), /closed/iu);
	await assert.rejects(store.write({ language: "ru" }, 0), /closed/iu);
	await requestResult(factory.deleteDatabase("gridboard"));
});

test("disposing during database startup closes the late connection", async (t) => {
	const { create, factory } = fixture(t);
	const store = create();
	const pending = store.read();
	store.dispose();
	await assert.rejects(pending, /closed/iu);
	await requestResult(factory.deleteDatabase("gridboard"));
});

test("request success followed by transaction abort never publishes a successful write", async (t) => {
	const { create } = fixture(t);
	const store = create();
	await store.write({ language: "ru" }, 0);
	const put = IDBObjectStore.prototype.put;
	const patch = t.mock.method(
		IDBObjectStore.prototype,
		"put",
		function (...args) {
			const request = put.apply(this, args);
			request.addEventListener("success", () => this.transaction.abort());
			return request;
		},
	);
	await assert.rejects(store.write({ language: "ja" }, 0));
	patch.mock.restore();
	assert.equal((await store.read()).language, "ru");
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

test("a later schema upgrade is not blocked by an existing store connection", async (t) => {
	const { create, factory } = fixture(t);
	const store = create();
	await store.read();
	const upgraded = await requestResult(factory.open("gridboard", 2));
	upgraded.close();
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

test("scope toggles preserve each full vault path and atomically promote all preferences", async (t) => {
	const { create } = fixture(t);
	const first = create();
	const second = create(() => {}, "/synthetic/other/first");
	assert.deepEqual(JSON.parse(JSON.stringify(await first.read())), {
		shared: true,
		scopeRevision: 0,
		language: "system",
		layoutBalance: 0,
		colorOverrides: emptyOverrides,
		searchScope: "all",
		fileSortOrder: "name-asc",
		imagePreviews: false,
		splitOnOpen: true,
		collapsedFolders: [],
		blockSpacing: 112,
	});
	await first.write({ language: "ru", layoutBalance: 3 }, 0);
	await first.setShared(false, 0);
	assert.equal((await second.read()).layoutBalance, 3);
	await first.write({ language: "ja", layoutBalance: 5 }, 1);
	assert.equal((await second.read()).language, "ru");
	await second.write({ language: "en", layoutBalance: 1 }, 1);
	await first.setShared(true, 1);
	assert.equal((await second.read()).layoutBalance, 5);
	assert.equal((await second.read()).language, "ja");
	await second.setShared(false, 2);
	assert.equal((await second.read()).layoutBalance, 1);
	assert.equal((await first.read()).layoutBalance, 5);
});

test("a stale scope write cannot modify either the local or shared preferences", async (t) => {
	const { create } = fixture(t);
	const first = create();
	const second = create(() => {}, "/synthetic/second");
	await first.read();
	await first.setShared(false, 0);
	await assert.rejects(
		second.write({ language: "ja", layoutBalance: 9 }, 0),
		/scope/iu,
	);
	await assert.rejects(second.setShared(true, 0), /scope/iu);
	assert.equal((await first.read()).layoutBalance, 0);
	assert.equal((await second.read()).language, "system");
});

test("balance writes reject invalid integers and preserve the committed value", async (t) => {
	const { create } = fixture(t);
	const store = create();
	await store.write({ layoutBalance: 4 }, 0);
	for (const value of [
		-101,
		101,
		1.2,
		Infinity,
		NaN,
		Number.MAX_SAFE_INTEGER + 1,
		"3",
		null,
	]) {
		await assert.rejects(
			store.write({ layoutBalance: value }, 0),
			/balance/iu,
		);
	}
	assert.equal((await store.read()).layoutBalance, 4);
});

test("the first read uses defaults and persists a complete preferences record", async (t) => {
	const { create, factory } = fixture(t);
	await seedProfile(factory, [["language", "ru"]]);
	const first = create();
	const snapshot = await first.read();
	assert.equal(snapshot.language, "system");
	assert.equal(snapshot.shared, true);
	assert.deepEqual(await readProfile(factory, "preferences"), {
		language: "system",
		layoutBalance: 0,
		colorOverrides: emptyOverrides,
		searchScope: "all",
		fileSortOrder: "name-asc",
		imagePreviews: false,
		splitOnOpen: true,
		collapsedFolders: [],
		blockSpacing: 112,
	});
	first.dispose();
	assert.equal((await create().read()).language, "system");
});

test("an aborted first read leaves shared and local records absent and can be retried", async (t) => {
	const { create, factory } = fixture(t);
	await seedProfile(factory, [["scope", { shared: false, revision: 4 }]]);
	const store = create();
	const put = IDBObjectStore.prototype.put;
	const patch = t.mock.method(
		IDBObjectStore.prototype,
		"put",
		function (value, key) {
			const request = put.call(this, value, key);
			if (key === "preferences") {
				request.addEventListener("success", () =>
					this.transaction.abort(),
				);
			}
			return request;
		},
	);
	await assert.rejects(store.read(), /aborted/iu);
	patch.mock.restore();
	const vaultKey = ["vault", "/synthetic/first"];
	assert.equal(await readProfile(factory, "preferences"), undefined);
	assert.equal(await readProfile(factory, vaultKey), undefined);
	const snapshot = await store.read();
	assert.equal(snapshot.shared, false);
	assert.equal(snapshot.scopeRevision, 4);
	assert.equal(snapshot.language, "system");
	assert.equal(snapshot.layoutBalance, 0);
	assert.deepEqual(await readProfile(factory, vaultKey), {
		language: "system",
		layoutBalance: 0,
		colorOverrides: emptyOverrides,
		searchScope: "all",
		fileSortOrder: "name-asc",
		imagePreviews: false,
		splitOnOpen: true,
		collapsedFolders: [],
		blockSpacing: 112,
	});
});

test("concurrent field writes preserve both changes", async (t) => {
	const { create, factory } = fixture(t);
	const first = create();
	const second = create(() => {}, "/synthetic/second");
	await Promise.all([
		first.write({ language: "ja" }, 0),
		second.write({ layoutBalance: 4 }, 0),
	]);
	const snapshot = await first.read();
	assert.equal(snapshot.language, "ja");
	assert.equal(snapshot.layoutBalance, 4);
	assert.deepEqual(await readProfile(factory, "preferences"), {
		language: "ja",
		layoutBalance: 4,
		colorOverrides: emptyOverrides,
		searchScope: "all",
		fileSortOrder: "name-asc",
		imagePreviews: false,
		splitOnOpen: true,
		collapsedFolders: [],
		blockSpacing: 112,
	});
});

test("an aborted promotion leaves scope and shared preferences unchanged", async (t) => {
	const { create } = fixture(t);
	const store = create();
	await store.write({ language: "ru", layoutBalance: 3 }, 0);
	await store.setShared(false, 0);
	await store.write({ language: "ja", layoutBalance: 6 }, 1);
	const patch = t.mock.method(IDBObjectStore.prototype, "put", function () {
		this.transaction.abort();
		throw new Error("Synthetic promotion failure");
	});
	await assert.rejects(store.setShared(true, 1));
	patch.mock.restore();
	assert.equal((await store.read()).shared, false);
	assert.equal((await store.read()).scopeRevision, 1);
	assert.equal((await store.read()).layoutBalance, 6);
	const second = create(() => {}, "/synthetic/second");
	assert.equal((await second.read()).layoutBalance, 3);
	assert.equal((await second.read()).language, "ru");
});

test("writes require an explicit valid scope revision", async (t) => {
	const { create } = fixture(t);
	const store = create();
	for (const revision of [undefined, null, -1, 1.5, NaN, Infinity, "0"]) {
		await assert.rejects(
			store.write({ layoutBalance: 4 }, revision),
			/scope/iu,
		);
		await assert.rejects(store.setShared(false, revision), /scope/iu);
	}
	assert.equal((await store.read()).layoutBalance, 0);
	assert.equal((await store.read()).shared, true);
});

test(
	"two independent vault callbacks observe committed scope and promoted preferences",
	{ timeout: 2000 },
	async (t) => {
		const { create } = fixture(t);
		const writer = create();
		let resolveFirst;
		let resolveSecond;
		const first = create(() => {
			void first.read().then(resolveFirst);
		}, "/synthetic/reader-a");
		const second = create(() => {
			void second.read().then(resolveSecond);
		}, "/synthetic/reader-b");
		await first.read();
		await second.read();
		async function observe(action) {
			const changes = [
				new Promise((resolve) => {
					resolveFirst = resolve;
				}),
				new Promise((resolve) => {
					resolveSecond = resolve;
				}),
			];
			await action();
			return Promise.all(changes);
		}
		const local = await observe(() => writer.setShared(false, 0));
		assert.equal(local[0].shared, false);
		assert.equal(local[1].scopeRevision, 1);
		await observe(() =>
			writer.write({ language: "ja", layoutBalance: 6 }, 1),
		);
		const shared = await observe(() => writer.setShared(true, 1));
		for (const snapshot of shared) {
			assert.equal(snapshot.shared, true);
			assert.equal(snapshot.scopeRevision, 2);
			assert.equal(snapshot.language, "ja");
			assert.equal(snapshot.layoutBalance, 6);
		}
	},
);

test("missing balance defaults to square in shared and local snapshots", async (t) => {
	const { create, factory } = fixture(t);
	const vaultKey = ["vault", "/synthetic/first"];
	await seedProfile(factory, [
		["scope", { shared: false, revision: 7 }],
		["preferences", { language: "ru" }],
		[vaultKey, { language: "ja" }],
	]);
	const snapshot = await create().read();
	assert.equal(snapshot.layoutBalance, 0);
	assert.equal(snapshot.language, "ja");
	assert.equal(snapshot.scopeRevision, 7);
	assert.equal(snapshot.shared, false);
	assert.deepEqual(await readProfile(factory, "preferences"), {
		language: "ru",
		layoutBalance: 0,
		colorOverrides: emptyOverrides,
		searchScope: "all",
		fileSortOrder: "name-asc",
		imagePreviews: false,
		splitOnOpen: true,
		collapsedFolders: [],
		blockSpacing: 112,
	});
	assert.deepEqual(await readProfile(factory, vaultKey), {
		language: "ja",
		layoutBalance: 0,
		colorOverrides: emptyOverrides,
		searchScope: "all",
		fileSortOrder: "name-asc",
		imagePreviews: false,
		splitOnOpen: true,
		collapsedFolders: [],
		blockSpacing: 112,
	});
});

test("balance persists negative and endpoint values", async (t) => {
	const { create, factory } = fixture(t);
	await seedProfile(factory, [
		["preferences", { language: "ru", layoutBalance: -75 }],
	]);
	const store = create();
	assert.equal((await store.read()).layoutBalance, -75);
	for (const layoutBalance of [-100, 0, 100]) {
		await store.write({ layoutBalance }, 0);
		assert.equal((await store.read()).layoutBalance, layoutBalance);
	}
	for (const layoutBalance of [-101, 101, 0.5, Infinity, NaN, "20", null]) {
		await assert.rejects(store.write({ layoutBalance }, 0), /balance/iu);
	}
	assert.equal((await store.read()).layoutBalance, 100);
});

test("an aborted normalization retains stored records and their scope revision", async (t) => {
	const { create, factory } = fixture(t);
	const vaultKey = ["vault", "/synthetic/first"];
	const common = { language: "ru" };
	const local = { language: "ja" };
	await seedProfile(factory, [
		["scope", { shared: false, revision: 7 }],
		["preferences", common],
		[vaultKey, local],
	]);
	const put = IDBObjectStore.prototype.put;
	const patch = t.mock.method(
		IDBObjectStore.prototype,
		"put",
		function (value, key) {
			const request = put.call(this, value, key);
			if (key === "preferences") {
				request.addEventListener("success", () =>
					this.transaction.abort(),
				);
			}
			return request;
		},
	);
	const store = create();
	await assert.rejects(store.read(), /aborted/iu);
	patch.mock.restore();
	assert.deepEqual(await readProfile(factory, "preferences"), common);
	assert.deepEqual(await readProfile(factory, vaultKey), local);
	assert.deepEqual(await readProfile(factory, "scope"), {
		shared: false,
		revision: 7,
	});
	const retried = await store.read();
	assert.equal(retried.layoutBalance, 0);
	assert.equal(retried.language, "ja");
	assert.equal(retried.scopeRevision, 7);
});

test("invalid color overrides fall back to the theme palette in both scopes", async (t) => {
	const { create, factory } = fixture(t);
	const vaultKey = ["vault", "/synthetic/first"];
	await seedProfile(factory, [
		["scope", { shared: false, revision: 7 }],
		[
			"preferences",
			{
				language: "ru",
				layoutBalance: -35,
				colorOverrides: { light: { markdown: "invalid" } },
			},
		],
		[
			vaultKey,
			{
				language: "ja",
				layoutBalance: 60,
				colorOverrides: { dark: { folder: "invalid" } },
			},
		],
	]);
	const snapshot = await create().read();
	assert.deepEqual(structuredClone(snapshot.colorOverrides), emptyOverrides);
	assert.equal(snapshot.language, "ja");
	assert.equal(snapshot.layoutBalance, 60);
	assert.equal(snapshot.scopeRevision, 7);
	assert.equal(snapshot.shared, false);
	assert.deepEqual(
		(await readProfile(factory, "preferences")).colorOverrides,
		emptyOverrides,
	);
	assert.deepEqual(
		(await readProfile(factory, vaultKey)).colorOverrides,
		emptyOverrides,
	);
});

test("palette writes reject invalid theme, slot and color", async (t) => {
	const store = fixture(t).create();
	await assert.rejects(store.resetPalette("auto", 0), /theme/u);
	await assert.rejects(
		store.setPaletteColor("light", "unknown", "#abcdef", 0),
		/slot/u,
	);
	for (const color of [
		"red",
		"#fff",
		"#12345678",
		"url(fake)",
		"",
		null,
		12,
	]) {
		await assert.rejects(
			store.setPaletteColor("dark", "folder", color, 0),
			/color/u,
		);
	}
	assert.deepEqual(
		structuredClone((await store.read()).colorOverrides),
		emptyOverrides,
	);
});
