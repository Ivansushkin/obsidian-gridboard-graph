import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { GraphSurface, load, TFile, TFolder } from "./fixtures/obsidian.mjs";

/** Provide the public vault and metadata methods used by the graph source. */
function syntheticVault(
	files,
	{ folders = [], resolvedLinks = {}, getFileCache = () => null } = {},
) {
	const handlers = new Map();
	const events = {
		on(name, callback) {
			handlers.set(name, callback);
			return name;
		},
		offref(name) {
			handlers.delete(name);
		},
	};
	const getFile = (path) => files.find((file) => file.path === path) ?? null;
	let scans = 0;
	const app = {
		vault: {
			getFiles() {
				scans++;
				return files;
			},
			getAllFolders: () => folders,
			getFileByPath: getFile,
			getAbstractFileByPath: (path) =>
				getFile(path) ??
				folders.find((folder) => folder.path === path) ??
				null,
			getResourcePath: (file) =>
				`app://synthetic/${file.path}?existing=original`,
			...events,
		},
		metadataCache: { resolvedLinks, getFileCache, ...events },
	};
	return {
		app,
		emit: (name, ...args) => handlers.get(name)(...args),
		get scans() {
			return scans;
		},
		get subscriptions() {
			return handlers.size;
		},
	};
}

/** Open two real views over one synthetic vault and control its refresh batch. */
async function openVaultViews(t, files, options) {
	const host = syntheticVault(files, options);
	const surfaces = [];
	class VaultSurface extends GraphSurface {
		snapshots = [];
		pathChanges = [];
		updates = [];
		constructor(container, actions) {
			super(container, actions);
			surfaces.push(this);
		}
		setSnapshot(data, _summaries, changes) {
			this.snapshots.push(data);
			this.pathChanges.push(structuredClone(changes));
		}
		refreshImagePreview(path) {
			this.updates.push({ path, url: this.resource(path) });
		}
		resource(path) {
			return this.actions.imageResource(path);
		}
	}
	let pending;
	const { GridBoardView, VaultGraphSource } = load(
		host.app,
		VaultSurface,
		(callback) =>
			Object.assign(
				() => {
					pending = callback;
				},
				{
					cancel: () => {
						pending = undefined;
					},
				},
			),
	);
	const source = new VaultGraphSource(host.app);
	const state = { imagePreviews: true, layoutStateFor: () => ({}) };
	const views = [0, 1].map(
		() => new GridBoardView({}, () => "", state, source, "Grid Board"),
	);
	t.after(async () => {
		for (const view of views) {
			await view.onClose();
		}
	});
	for (const view of views) {
		await view.onOpen();
	}
	return {
		host,
		views,
		surfaces,
		emit: host.emit,
		flush() {
			const callback = pending;
			pending = undefined;
			callback?.();
		},
	};
}

test("views share a vault snapshot by full file path until the last view closes", async (t) => {
	const root = new TFile("Root.MD", new TFolder("/"));
	const firstAttachment = new TFile("A/Root.pdf", new TFolder("A"));
	const secondAttachment = new TFile("B/Root.pdf", new TFolder("B"));
	const links = {
		[firstAttachment.path]: 1,
		[root.path]: 1,
		"Missing.md": 1,
	};
	const { host, views, surfaces, emit, flush } = await openVaultViews(
		t,
		[root, firstAttachment, secondAttachment, new TFile("README")],
		{ resolvedLinks: { [root.path]: links } },
	);
	const [first, second] = surfaces;
	const initial = first.snapshots[0];
	assert.equal(host.scans, 1);
	assert.equal(second.snapshots[0], initial);
	assert.deepEqual(
		Array.from(initial.notes, ({ id, label, folder }) => [
			id,
			label,
			folder,
		]),
		[
			["A/Root.pdf", "Root.pdf", "A"],
			["B/Root.pdf", "Root.pdf", "B"],
			["README", "README", ""],
			["Root.MD", "Root", ""],
		],
	);
	assert.deepEqual(structuredClone(initial.links), [
		{ source: root.path, target: firstAttachment.path },
	]);

	emit("resolved");
	flush();
	assert.equal(first.snapshots[1], initial);
	assert.equal(second.snapshots[1], initial);

	await views[1].onClose();
	const previousPath = root.path;
	root.path = "Renamed.MD";
	emit("rename", root, previousPath);
	flush();
	const changed = first.snapshots[2];
	assert.ok(!changed.notes.some(({ id }) => id === previousPath));
	assert.equal(
		changed.notes.find(({ id }) => id === root.path)?.label,
		"Renamed",
	);
	assert.equal(initial.links.length, 1);
	assert.equal(changed.links.length, 0);
	assert.equal(second.snapshots.length, 2);
	assert.deepEqual(first.pathChanges[2], [
		{ target: { kind: "file", path: previousPath }, newPath: root.path },
	]);
	emit("resolved");
	flush();
	assert.deepEqual(first.pathChanges[3], []);

	await views[0].onClose();
	assert.equal(host.subscriptions, 0);
	await views[0].onOpen();
	assert.notEqual(surfaces.at(-1).snapshots[0], changed);
});

/** Capture each publication and let the test finish pending vault reads in any order. */
function propertyFixture(t, files, options) {
	const { app, emit } = syntheticVault(files, options);
	app.obsidian = {
		getFrontMatterInfo: (content) => ({
			frontmatter: content.split("---")[1],
		}),
	};
	const reads = [];
	app.vault.cachedRead = () => {
		const read = Promise.withResolvers();
		reads.push(read);
		return read.promise;
	};
	const { VaultGraphSource } = load(app);
	const source = new VaultGraphSource(app);
	let latest;
	t.after(
		source.subscribe(
			(data, summaries, _changes, recovered) => {
				latest = { data, summaries, recovered };
			},
			() => {},
		),
	);
	return { source, emit, reads, latest: () => latest };
}

test("only adding or removing visible properties changes the layout snapshot", (t) => {
	const note = new TFile("A/Plan.MD");
	const blank = new TFile("B/Plan.md");
	const attachment = new TFile("Image.png");
	const aliases = [];
	aliases.push(aliases);
	const cache = {
		frontmatter: {
			status: " Draft ",
			type: aliases,
			tags: [aliases, "#Plan", "plan", "road/map"],
		},
		tags: [{ tag: "#body-only" }],
	};
	const caches = new Map([
		[note, cache],
		[blank, { frontmatter: { status: " ", tags: [] } }],
		[attachment, { frontmatter: { status: "Hidden" } }],
	]);
	const { source, emit, latest } = propertyFixture(
		t,
		[note, blank, attachment],
		{
			resolvedLinks: { [note.path]: { [blank.path]: 1 } },
			getFileCache: (file) => caches.get(file),
		},
	);
	assert.equal(latest().summaries.size, 0);
	source.setNotePropertiesEnabled(true);
	const initial = latest();
	assert.deepEqual([...initial.summaries.keys()], [note.path]);
	assert.deepEqual(structuredClone(initial.summaries.get(note.path)), {
		status: "Draft",
		type: undefined,
		deadline: undefined,
		tags: ["#Plan", "#road/map"],
	});
	assert.deepEqual(structuredClone(initial.data.links), [
		{ source: note.path, target: blank.path },
	]);
	assert.ok(
		initial.data.notes.find(({ id }) => id === note.path).hasNoteProperties,
	);

	cache.frontmatter.due = "Ignored";
	emit("changed", note);
	assert.equal(latest().summaries, initial.summaries);

	cache.frontmatter = {
		Status: false,
		type: 0,
		Deadline: "До пятницы",
		tags: "one, #two TWO",
	};
	emit("changed", note);
	assert.equal(latest().data, initial.data);
	assert.equal(initial.summaries.get(note.path).status, "Draft");
	assert.deepEqual(structuredClone(latest().summaries.get(note.path)), {
		names: { status: "Status", deadline: "Deadline" },
		status: "false",
		type: "0",
		deadline: "До пятницы",
		tags: ["#one", "#two"],
	});

	cache.frontmatter = { ...cache.frontmatter, Tags: cache.frontmatter.tags };
	delete cache.frontmatter.tags;
	emit("changed", note);
	assert.equal(latest().summaries.get(note.path).names.tags, "Tags");

	cache.frontmatter = {
		status: ["Done"],
		type: { nested: true },
		tags: [null, 0, "#"],
	};
	emit("changed", note);
	assert.equal(latest().summaries.size, 0);
	assert.ok(latest().data.notes.every((file) => !file.hasNoteProperties));
});

test("local properties filter cache reads and discard a late deadline after a move", async (t) => {
	const a = new TFolder("A"),
		b = new TFolder("A/B");
	const file = new TFile("A/one.md", a);
	const cache = {
		frontmatter: {
			status: "Draft",
			deadline: new Date("2027-01-01T04:30:00Z"),
		},
	};
	const { source, emit, reads, latest } = propertyFixture(
		t,
		[file, new TFile("A/B/two.md", b), new TFile("root.md")],
		{ getFileCache: () => cache },
	);
	source.setNotePropertiesEnabled(false, ["A"]);
	assert.deepEqual([...latest().summaries.keys()], ["A/one.md"]);
	assert.equal(reads.length, 1);
	file.parent = b;
	file.path = "A/B/one.md";
	emit("rename", file, "A/one.md");
	reads[0].resolve("---\ndeadline: 2026-12-31T23:30:00-05:00\n---");
	await nextTurn();
	assert.equal(latest().summaries.size, 0);
	assert.equal(latest().recovered, false);
	cache.frontmatter = { status: "Done" };
	emit("changed", file, "", cache);
	source.setNotePropertiesEnabled(false, ["A/B"]);
	assert.equal(latest().summaries.get(file.path).status, "Done");
	source.setNotePropertiesEnabled(true, ["A/B"]);
	assert.deepEqual([...latest().summaries.keys()], ["root.md"]);
	source.setNotePropertiesEnabled(false);
	assert.equal(latest().summaries.size, 0);
});

function deadlineFixture(t, count = 1) {
	const files = Array.from({ length: count }, (_, i) => new TFile(i + ".md"));
	const cache = {
		frontmatter: { deadline: new Date("2027-01-01T04:30:00Z") },
	};
	const fixture = propertyFixture(t, files, { getFileCache: () => cache });
	fixture.source.setNotePropertiesEnabled(true);
	return { ...fixture, cache, note: files[0] };
}

test("a failed deadline read retries on refresh and restores the original offset once", async (t) => {
	const { emit, reads, latest, note } = deadlineFixture(t);
	reads[0].reject(new Error("Temporary failure"));
	await nextTurn();
	assert.equal(reads.length, 1);
	emit("resolved");
	emit("resolved");
	assert.equal(reads.length, 2);
	reads[1].resolve(
		"---\nextra:\n  deadline: 2020-01-01\nDeadline: 2026-12-31T23:30:00-05:00 # note\n---",
	);
	await nextTurn();
	assert.equal(
		latest().summaries.get(note.path).deadline,
		"2026-12-31T23:30:00-05:00",
	);
	assert.equal(latest().recovered, true);
});

test("late deadline reads cannot overwrite or evict newer metadata", async (t) => {
	const { emit, reads, latest, cache, note } = deadlineFixture(t);
	cache.frontmatter = { deadline: new Date("2027-01-02T03:00:00Z") };
	emit("resolved");
	emit(
		"changed",
		note,
		"---\ndeadline: 2027-01-02T08:30:00+05:30\n---",
		cache,
	);
	reads[0].resolve("---\ndeadline: 2027-01-02T03:00:00Z\n---");
	reads[1].reject(new Error("Superseded read"));
	await nextTurn();
	assert.equal(latest().recovered, false);
	emit("resolved");
	assert.equal(reads.length, 2);
	assert.equal(
		latest().summaries.get(note.path).deadline,
		"2027-01-02T08:30:00+05:30",
	);
});

test("deadline recovery limits concurrent reads and drops queued work on disable", async (t) => {
	const { source, reads, latest } = deadlineFixture(t, 6);
	const content = "---\ndeadline: 2026-12-31T23:30:00-05:00\n---";
	assert.equal(reads.length, 4);
	reads[0].resolve(content);
	await nextTurn();
	assert.equal(reads.length, 5);
	assert.equal(latest().summaries.size, 1);

	source.setNotePropertiesEnabled(false);
	for (const read of reads.slice(1)) {
		read.resolve(content);
	}
	await nextTurn();
	assert.equal(reads.length, 5);
	assert.equal(latest().summaries.size, 0);
});

test("a same-path replacement updates both views with one new URL and reuses the graph snapshot", async (t) => {
	const original = new TFile("image.png");
	const files = [original];
	const { surfaces, emit, flush } = await openVaultViews(t, files);
	const [first, second] = surfaces;
	const url = first.resource(original.path);
	assert.equal(second.resource(original.path), url);

	files.length = 0;
	emit("delete", original);
	files.push(new TFile(original.path));
	emit("create", files[0]);
	flush();

	assert.equal(first.updates.length, 1);
	assert.deepEqual(first.pathChanges[1], [
		{ target: { kind: "file", path: original.path }, newPath: undefined },
	]);
	const [updated] = first.updates;
	assert.notEqual(updated.url, url);
	assert.equal(new URL(updated.url).searchParams.get("existing"), "original");
	assert.deepEqual(second.updates, [
		{ path: original.path, url: updated.url },
	]);
	for (const surface of surfaces) {
		assert.equal(surface.snapshots[0], surface.snapshots[1]);
		assert.equal(surface.resource(original.path), updated.url);
	}
});

test("a folder rename refreshes each nested image once in the same event batch", async (t) => {
	const root = new TFolder("A");
	const nested = new TFolder("A/Nested");
	const files = ["one.png", "two.png"].map(
		(name) => new TFile(`${nested.path}/${name}`, nested),
	);
	root.children.push(nested);
	nested.children.push(...files);
	const {
		surfaces: [surface],
		emit,
		flush,
	} = await openVaultViews(t, files, {
		folders: [root, nested],
	});
	root.path = "Moved";
	nested.path = "Moved/Nested";
	for (const file of files) {
		file.path = `${nested.path}/${file.name}`;
	}
	emit("rename", root, "A");
	emit("create", files[0]);
	flush();
	assert.deepEqual(
		surface.updates.toSorted((a, b) => a.path.localeCompare(b.path)),
		files.map(({ path }) => ({ path, url: surface.resource(path) })),
	);
	assert.deepEqual(
		Array.from(surface.snapshots[1].notes, ({ id }) => id),
		files.map(({ path }) => path),
	);
});

test("modify refreshes only image previews even when mtime is unchanged", async (t) => {
	const file = new TFile("folder.md/image.backup.JPEG");
	const files = [
		file,
		new TFile("folder.png/README"),
		new TFile("folder.md/.png"),
		new TFile("image.png.backup"),
	];
	const { surfaces, views, emit } = await openVaultViews(t, files);
	const [first, second] = surfaces;
	const original = first.resource(file.path);
	for (const item of files) {
		emit("modify", item);
	}
	assert.deepEqual(
		first.updates.map(({ path }) => path),
		[file.path],
	);
	const [updated] = first.updates;
	assert.notEqual(updated.url, original);
	assert.deepEqual(first.updates, second.updates);

	for (const view of views) {
		await view.onClose();
	}
	await views[0].onOpen();
	assert.notEqual(surfaces.at(-1).resource(file.path), updated.url);
});

test("modify refreshes file sort metadata for both views without a metadata cache event", async (t) => {
	const parent = new TFolder("A");
	const first = new TFile("A/10.md", parent);
	const second = new TFile("A/2.png", parent);
	parent.children.push(second, first);
	first.stat.ctime = 3;
	const { surfaces, emit, flush } = await openVaultViews(t, [first, second]);
	first.stat.mtime = 40;
	emit("modify", first);
	flush();
	const [before, after] = surfaces[0].snapshots;
	assert.equal(surfaces[1].snapshots[1], after);
	assert.equal(before.notes[0].mtime, 10);
	assert.deepEqual(
		Array.from(after.notes, ({ mtime, ctime, siblingIndex }) => [
			mtime,
			ctime,
			siblingIndex,
		]),
		[
			[40, 3, 1],
			[10, undefined, 0],
		],
	);
});
