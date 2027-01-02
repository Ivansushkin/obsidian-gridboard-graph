import assert from "node:assert/strict";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import test from "node:test";
import { compileModule } from "./fixtures/load-module.mjs";

const storeBundle = compileModule("src/settings/store.ts");

function fixture(t) {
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
		create(vault = "/synthetic/first", onChange = () => {}) {
			const store = new SettingsStore(vault, onChange);
			stores.push(store);
			return store;
		},
	};
}

test("a stale picker cannot assign a disabled or replaced installation across shared vaults", async (t) => {
	const { create } = fixture(t);
	const first = create();
	const second = create("/synthetic/second");
	await first.write({ aiEnabledInstallId: "legacy" }, 0);
	await second.write({ aiBgeInstallId: "q8" }, 0);
	await first.assignAiModel("aiPropertiesModel", "bge", "q8", 0);
	assertFields(await second.read(), {
		aiEnabledInstallId: "legacy",
		aiSearchModel: undefined,
		aiPropertiesModel: "bge",
	});
	await assert.rejects(first.assignAiModel("aiSearchModel", "bge", "q8", 0));
	for (const id of [null, "new"]) {
		await second.write(
			{ aiBgeInstallId: id, aiPropertiesModel: "blink" },
			0,
		);
		await assert.rejects(
			first.assignAiModel("aiPropertiesModel", "bge", "q8", 0),
		);
		assert.equal((await second.read()).aiPropertiesModel, "blink");
	}
	await first.assignAiModel("aiPropertiesModel", "bge", "new", 0);
	await assert.rejects(
		first.assignAiModel("aiPropertiesModel", "blink", "new", 0),
	);
	await first.setShared(false, 0);
	await first.assignAiModel("aiPropertiesModel", "blink", "legacy", 1);
	assert.equal((await second.read()).aiPropertiesModel, "bge");
	assert.equal((await first.read()).aiPropertiesModel, "blink");
});

test("installation changes reconcile both IDs with the current assignment in one scope", async (t) => {
	const { create } = fixture(t);
	const first = create();
	const second = create("/synthetic/second");
	const blink = {
		key: "blink",
		id: "fast",
		expected: null,
		alternate: "deep",
		verifyAlternate: async (id) => id === "deep",
	};
	const disable = {
		key: "bge",
		id: null,
		expected: "deep",
		alternate: null,
		verifyAlternate: async (id) => id === "fast",
	};
	const enable = {
		...disable,
		id: "deep",
		expected: null,
		alternate: "fast",
	};
	const start = {
		aiBgeInstallId: "deep",
		aiEnabledInstallId: null,
		aiPropertiesModel: "bge",
	};
	for (const parallel of [false, true]) {
		for (const reverse of [false, true]) {
			await first.write(start, 0);
			const operations = [
				() => first.setAiEnabledInstallId(disable, 0),
				() => second.setAiEnabledInstallId(blink, 0),
			];
			if (reverse) {
				operations.reverse();
			}
			if (parallel) {
				await Promise.all(operations.map((run) => run()));
			} else {
				await operations[0]();
				await operations[1]();
			}
			assertFields(await second.read(), {
				aiEnabledInstallId: "fast",
				aiBgeInstallId: null,
				aiPropertiesModel: "blink",
			});
			assert.equal(
				(await first.setAiEnabledInstallId(enable, 0))
					.aiPropertiesModel,
				"blink",
			);
		}
	}
	await second.assignAiModel("aiPropertiesModel", "bge", "deep", 0);
	await first.write({ aiEnabledInstallId: null }, 0);
	assert.equal(
		(await first.setAiEnabledInstallId(blink, 0)).aiPropertiesModel,
		"bge",
	);
	await second.write({ aiBgeInstallId: "replacement" }, 0);
	await assert.rejects(first.setAiEnabledInstallId(disable, 0));
	assert.equal((await first.read()).aiBgeInstallId, "replacement");
	await first.write(start, 0);
	const checked = [];
	const replaced = await first.setAiEnabledInstallId(
		{
			...blink,
			async verifyAlternate(id) {
				checked.push(id);
				if (id === "deep") {
					await second.write({ aiBgeInstallId: "broken" }, 0);
					return true;
				}
				return false;
			},
		},
		0,
	);
	assert.deepEqual(checked, ["deep", "broken"]);
	assertFields(replaced, {
		aiBgeInstallId: "broken",
		aiPropertiesModel: "blink",
	});
	// Disabling and removing an installation both clear its ID, even if the other database fails.
	const both = { aiEnabledInstallId: "fast", aiBgeInstallId: "deep" };
	for (const [change, other, field] of [
		[blink, enable, "aiEnabledInstallId"],
		[enable, blink, "aiBgeInstallId"],
	]) {
		const { key, id } = change;
		const unavailable = {
			...change,
			async verifyAlternate() {
				throw new DOMException("Cannot read metadata", "UnknownError");
			},
		};
		await first.write({ ...both, aiPropertiesModel: key }, 0);
		await first.setAiEnabledInstallId(
			{ ...unavailable, expected: id, id: null },
			0,
		);
		assertFields(await second.read(), {
			...both,
			[field]: null,
			aiPropertiesModel: key,
		});
		await second.write({ aiPropertiesModel: other.key }, 0);
		await first.setAiEnabledInstallId(unavailable, 0);
		assertFields(await second.read(), { ...both, aiPropertiesModel: key });
	}
	await first.write(start, 0);
	await assert.rejects(
		first.setAiEnabledInstallId(
			{
				...blink,
				async verifyAlternate() {
					throw new DOMException("Cancelled", "AbortError");
				},
			},
			0,
		),
		{ name: "AbortError" },
	);
	assertFields(await second.read(), start);
	await assert.rejects(
		first.setAiEnabledInstallId(
			{
				...blink,
				async verifyAlternate() {
					await second.setShared(false, 0);
					return true;
				},
			},
			0,
		),
		/scope changed/iu,
	);
	await assert.rejects(first.setAiEnabledInstallId(disable, 0));
	await Promise.all([
		first.setAiEnabledInstallId(disable, 1),
		second.setAiEnabledInstallId(blink, 1),
	]);
	assertFields(await first.read(), {
		aiEnabledInstallId: null,
		aiBgeInstallId: null,
	});
	assertFields(await second.read(), {
		aiEnabledInstallId: "fast",
		aiBgeInstallId: "deep",
		aiPropertiesModel: "bge",
	});
});

test("retiring a model migrates both scopes and removes only its private database after commit", async (t) => {
	const { create, factory } = fixture(t);
	const store = create();
	const local = ["vault", "/synthetic/first"];
	const retired = "gridboard-ai-gemma";
	const remaining = ["gridboard-ai", "gridboard-ai-bge"];
	for (const name of [retired, ...remaining]) {
		(await requestResult(factory.open(name, 1))).close();
	}
	const previous = {
		...(await store.read()),
		aiSearchModel: "gemma",
		aiPropertiesModel: "bge",
		aiGemmaInstallId: "old",
		aiBgeInstallId: "q8",
		aiCardMode: "manual",
	};
	await seedProfile(factory, [
		["preferences", previous],
		[
			local,
			{
				...previous,
				aiEnabledInstallId: "fast",
				aiSearchModel: "bge",
				aiPropertiesModel: "gemma",
			},
		],
	]);
	const aborted = abortAfterPut(t, "preferences");
	await assert.rejects(store.read(), /aborted/iu);
	aborted.mock.restore();
	const names = async () => (await factory.databases()).map((db) => db.name);
	assert.ok((await names()).includes(retired));
	assertFields(await store.read(), {
		aiSearchModel: undefined,
		aiPropertiesModel: "bge",
		aiCardMode: "manual",
	});
	assertFields(await store.setShared(false, 0), {
		aiSearchModel: undefined,
		aiPropertiesModel: "blink",
		aiEnabledInstallId: "fast",
		aiCardMode: "manual",
	});
	for (const key of ["preferences", local]) {
		const fields = await readProfile(factory, key);
		assert.ok(!Object.hasOwn(fields, "aiSearchModel"));
		assert.ok(
			!Object.keys(fields).some((field) => field.startsWith("aiGemma")),
		);
	}
	assert.deepEqual(
		(await names()).sort(),
		["gridboard", ...remaining].sort(),
	);
});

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
	const second = create(secondPath);
	const initial = {
		language: "ru",
		gridColumns: 9,
		fullTextSearch: true,
		searchExcludedFolders: ["Archive"],
		grid: { enabled: true, exceptions: ["Archive"], rootCollapsed: true },
		collapsedFolders: ["Projects"],
		dismissedReleaseNotesVersion: "1.1.0",
	};
	await first.write(initial, 0);
	await first.setShared(false, 0);
	assertFields(await second.read(), initial);

	const firstLocal = {
		...initial,
		fullTextSearch: false,
		searchExcludedFolders: ["Private/First"],
		gridColumns: 6,
		grid: { enabled: false, exceptions: [], rootCollapsed: true },
		collapsedFolders: ["Projects/First"],
		dismissedReleaseNotesVersion: "1.2.0",
	};
	const secondLocal = {
		...initial,
		language: "ja",
		collapsedFolders: ["Projects/Second"],
	};
	await first.write(firstLocal, 1);
	await second.write(secondLocal, 1);

	await first.setShared(true, 1);
	assertFields(await second.read(), {
		...firstLocal,
		shared: true,
		scopeRevision: 2,
	});
	await first.write({ language: "en" }, 2);
	await second.setShared(false, 2);
	first.dispose();
	second.dispose();
	assertFields(await create().read(), firstLocal);
	assertFields(await create(secondPath).read(), {
		...secondLocal,
		shared: false,
		scopeRevision: 3,
	});
});

test("an index invalidated while disabled stays obsolete when the original rules return", async (t) => {
	const { create } = fixture(t);
	const first = create();
	const initial = await first.read();
	const disabled = await first.write({ fullTextSearch: false }, 0);
	assert.notEqual(disabled.searchRevision, initial.searchRevision);
	const enabled = await first.write({ fullTextSearch: true }, 0);
	assert.notEqual(enabled.searchRevision, initial.searchRevision);
	await first.write({ splitOnOpen: false }, 0);
	first.dispose();

	const reopened = create();
	assert.equal(
		(await reopened.read()).searchRevision,
		enabled.searchRevision,
	);
	await reopened.setShared(false, 0);
	const second = create("/synthetic/other");
	const other = await second.read();
	const excluded = await reopened.write(
		{ searchExcludedFolders: ["Private"] },
		1,
	);
	assert.notEqual(excluded.searchRevision, enabled.searchRevision);
	assert.equal((await second.read()).searchRevision, other.searchRevision);
});

test("a stale or missing scope revision cannot overwrite either scope", async (t) => {
	const { create, factory } = fixture(t);
	const first = create();
	const second = create("/synthetic/second");
	await first.write({ language: "ru" }, 0);
	await second.read();
	await first.setShared(false, 0);
	await first.write({ language: "en" }, 1);

	await assert.rejects(
		second.write({ language: "ja" }),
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
		let change;
		const reader = create("/synthetic/reader", () =>
			change?.resolve(reader.read()),
		);
		await reader.read();

		async function notifiedSnapshot(save) {
			change = Promise.withResolvers();
			await save();
			return change.promise;
		}

		const local = await notifiedSnapshot(() => writer.setShared(false, 0));
		assert.equal(local.shared, false);
		const changed = await notifiedSnapshot(() =>
			writer.write({ language: "ja", layoutBalance: 6 }, 1),
		);
		assert.equal(changed.language, "ru");

		const promoted = await notifiedSnapshot(() =>
			writer.setShared(true, 1),
		);
		assertFields(promoted, {
			shared: true,
			scopeRevision: 2,
			language: "ja",
			layoutBalance: 6,
		});
	},
);

test("concurrent preferences and palette edits merge, and a reset affects one theme", async (t) => {
	const { create } = fixture(t);
	const first = create();
	const second = create("/synthetic/second");
	await Promise.all([
		first.setPaletteColor("light", "script", "#a855f7", 0),
		second.write({ language: "ja" }, 0),
		second.setPaletteColor("light", "json", "#f97316", 0),
		first.setPaletteColor("dark", "folder", "#113355", 0),
	]);
	const dark = { folder: "#113355" };
	assertFields(await first.read(), {
		language: "ja",
		colorOverrides: { light: { script: "#a855f7", json: "#f97316" }, dark },
	});
	await first.resetPalette("light", 0);
	assertFields(await second.read(), { colorOverrides: { light: {}, dark } });
});

test("concurrent folder actions merge full paths and reject a stale scope", async (t) => {
	const { create } = fixture(t);
	const first = create();
	const second = create("/synthetic/second");
	await Promise.all([
		first.setFoldersCollapsed(["B/history", "A", "A"], true, 0),
		second.setFoldersCollapsed(["A/history"], true, 0),
	]);
	const merged = ["A", "A/history", "B/history"];
	assertFields(await first.read(), { collapsedFolders: merged });
	await first.setShared(false, 0);
	await first.setFoldersCollapsed(["A", "B/history"], false, 1);
	await assert.rejects(
		second.setFoldersCollapsed(["A/history"], false, 0),
		/scope changed/u,
	);
	assertFields(await first.read(), { collapsedFolders: ["A/history"] });
	assertFields(await second.read(), { collapsedFolders: merged });
});

test("folder display actions preserve legacy density while folded and update both path sets atomically", async (t) => {
	const { create, factory } = fixture(t);
	await seedProfile(factory, [["preferences", { collapsedFolders: ["A"] }]]);
	const first = create();
	const second = create("/synthetic/second");
	await Promise.all([
		first.setFoldersDisplay(["A", "A/Child"], "folded", 0, true),
		second.setFoldersDisplay(["B"], "folded", 0),
	]);
	const folded = {
		foldedFolders: ["A", "A/Child", "B"],
		collapsedFolders: ["A"],
		grid: { enabled: false, exceptions: [], rootCollapsed: false },
	};
	assertFields(await second.read(), folded);

	const compact = () =>
		first.setFoldersDisplay(["A", "B"], "compact", 0, true);
	const published = t.mock.method(BroadcastChannel.prototype, "postMessage");
	const patch = abortAfterPut(t, "preferences");
	await assert.rejects(compact(), /transaction was aborted/iu);
	patch.mock.restore();
	assert.equal(published.mock.callCount(), 0);
	assertFields(await second.read(), folded);

	await compact();
	assert.equal(published.mock.callCount(), 1);
	assertFields(await second.read(), {
		foldedFolders: ["A/Child"],
		collapsedFolders: ["A", "B"],
		grid: { ...folded.grid, rootCollapsed: true },
	});
});

test("an aborted promotion leaves scope and shared preferences unchanged", async (t) => {
	const { create, factory } = fixture(t);
	const store = create();
	const shared = { language: "ru", layoutBalance: 3 };
	const local = { language: "ja", layoutBalance: 6 };
	await store.write(shared, 0);
	await store.setShared(false, 0);
	await store.write(local, 1);
	const patch = abortAfterPut(t, "scope");
	await assert.rejects(store.setShared(true, 1), /transaction was aborted/iu);
	patch.mock.restore();

	assertFields(await store.read(), {
		shared: false,
		scopeRevision: 1,
		...local,
	});
	assertFields(await readProfile(factory, "preferences"), shared);
	await store.setShared(true, 1);
	assertFields(await readProfile(factory, "preferences"), local);
});

test("the list, card and exact matches stay independent across scopes", async (t) => {
	const { create, factory } = fixture(t);
	const store = create();
	const local = {
		aiSearchMode: "hybrid",
		aiCardMode: "off",
		aiSearchPreferExact: true,
	};
	await seedProfile(factory, [
		[
			"preferences",
			{ aiSearchMode: "textOnly", aiSearchPreferExact: false },
		],
		[["vault", "/synthetic/first"], local],
	]);
	assertFields(await store.read(), {
		aiSearchMode: "textOnly",
		aiCardMode: "auto",
		aiSearchPreferExact: false,
	});
	await store.write({ aiCardMode: "manual" }, 0);
	await store.write({ aiSearchMode: "semantic" }, 0);
	assertFields(await store.setShared(false, 0), local);
	assertFields(await readProfile(factory, "preferences"), {
		aiSearchMode: "semantic",
		aiCardMode: "manual",
		aiSearchPreferExact: false,
	});
	await assert.rejects(store.write({ aiCardMode: "invalid" }, 1));
});

test("unsupported search fields are ignored on read and write without changing models", async (t) => {
	const { create, factory } = fixture(t);
	const store = create();
	const saved = {
		aiEnabledInstallId: "fast",
		aiBgeInstallId: "deep",
		aiPropertiesModel: "bge",
		aiSearchPreferExact: false,
	};
	const unknown = {
		aiBgeWeight: 0,
		aiBgeStrictness: "high",
		aiSearchWeight: 0,
		aiSearchStrictness: "low",
		aiSearchModel: "bge",
	};
	for (const aiSearchMode of ["fallback", "rerank"]) {
		await seedProfile(factory, [
			["preferences", { ...saved, ...unknown, aiSearchMode }],
		]);
		const snapshot = await store.read();
		assertFields(snapshot, {
			...saved,
			aiSearchMode: "hybrid",
			aiCardMode: "auto",
		});
		await assert.rejects(store.write({ aiSearchMode }, 0));
		await store.write({ ...unknown, aiCardMode: "manual" }, 0);
		const recorded = await readProfile(factory, "preferences");
		assertFields(recorded, { ...saved, aiCardMode: "manual" });
		for (const key of Object.keys(unknown)) {
			assert.ok(!Object.hasOwn(snapshot, key), key);
			assert.ok(!Object.hasOwn(recorded, key), key);
		}
	}
});

test("a failed migration preserves old records and retries without losing preferences", async (t) => {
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
		fullTextSearch: true,
		searchExcludedFolders: [],
		gridColumns: 3,
		showNoteProperties: true,
		notePropertyExceptions: [],
		dismissedReleaseNotesVersion: null,
	};
	assertFields(await store.read(), {
		...local,
		...added,
		shared: false,
		scopeRevision: 7,
	});
	assertFields(await readProfile(factory, "preferences"), {
		language: shared.language,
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

test("property exceptions merge by exact path and reset only on a global change", async (t) => {
	const { create, factory } = fixture(t);
	await seedProfile(factory, [
		["preferences", { showNoteProperties: false }],
	]);
	const a = create(),
		b = create("/other");
	assertFields(await a.read(), {
		showNoteProperties: false,
		notePropertyExceptions: [],
	});
	await Promise.all([
		a.setShowNoteProperties(true, "A", 0),
		b.setShowNoteProperties(true, "A/B", 0),
	]);
	assertFields(await b.read(), {
		showNoteProperties: false,
		notePropertyExceptions: ["A", "A/B"],
	});
	await a.setShowNoteProperties(false, "A", 0);
	assertFields(await b.read(), { notePropertyExceptions: ["A/B"] });
	await a.setShared(false, 0);
	await assert.rejects(
		b.setShowNoteProperties(false, "A/B", 0),
		/scope changed/u,
	);
	await a.setShowNoteProperties(true, undefined, 1);
	assertFields(await a.read(), {
		showNoteProperties: true,
		notePropertyExceptions: [],
	});
	await a.setShowNoteProperties(false, "B", 1);
	assertFields(await a.read(), {
		showNoteProperties: true,
		notePropertyExceptions: ["B"],
	});
	assertFields(await b.read(), {
		showNoteProperties: false,
		notePropertyExceptions: ["A/B"],
	});
});

test("concurrent grid exceptions merge and resetting the mode keeps root density", async (t) => {
	const { create } = fixture(t);
	const first = create();
	const second = create("/synthetic/second");
	await assert.rejects(
		first.write({ gridColumns: 3.5 }, 0),
		/Invalid gridColumns/u,
	);
	await first.setGridMode(true, undefined, 0);
	await Promise.all([
		first.setGridMode(false, "A", 0),
		second.setGridMode(false, "B/Nested", 0),
		first.setFoldersCollapsed(["A"], true, 0, true),
	]);
	assertFields(await second.read(), {
		grid: {
			enabled: true,
			exceptions: ["A", "B/Nested"],
			rootCollapsed: true,
		},
		collapsedFolders: ["A"],
	});
	await first.setGridMode(false, undefined, 0);
	assertFields(await second.read(), {
		grid: { enabled: false, exceptions: [], rootCollapsed: true },
		collapsedFolders: ["A"],
	});
});
