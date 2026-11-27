import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import test from "node:test";
import { Script } from "node:vm";

// Bundle production adapters together and substitute only the host APIs and graph surface.
const { text } = buildSync({
	stdin: {
		contents:
			'export { GridBoardView } from "./obsidian/graph-view"; export { VaultGraphSource } from "./obsidian/vault-graph-source"; export { SettingsController } from "./settings/controller";',
		resolveDir: process.cwd() + "/src",
	},
	bundle: true,
	write: false,
	format: "cjs",
	external: ["obsidian", "../renderer"],
}).outputFiles[0];
const adapterScript = new Script(text);

class TFile {
	constructor(path, parent) {
		this.path = path;
		this.name = path.split("/").at(-1);
		this.extension = "png";
		this.stat = { mtime: 10 };
		this.parent = parent;
	}
}

class TFolder {
	constructor(path, children = []) {
		this.path = path;
		this.children = children;
	}
}

function load(
	app,
	GraphRenderer,
	debounce = (callback) => Object.assign(callback, { cancel() {} }),
) {
	class ItemView {
		app = app;
		contentEl = { classList: { add() {}, remove() {} } };
		constructor(leaf) {
			this.leaf = leaf;
		}
		getState() {
			return {};
		}
		async setState() {}
		registerEvent() {}
	}
	class Scope {
		constructor(parent) {
			this.parent = parent;
		}
		register(modifiers, key, handler) {
			this.bindings = [{ modifiers: [...modifiers], key, handler }];
		}
	}
	const module = { exports: {} };
	adapterScript.runInNewContext({
		module,
		URL,
		require(id) {
			if (id === "../renderer") {
				return { GraphRenderer };
			}
			assert.equal(id, "obsidian");
			return {
				ItemView,
				Notice: class Notice {
					constructor(message) {
						app.notices?.push(message);
					}
				},
				Scope,
				TFile,
				TFolder,
				debounce,
			};
		},
	});
	return module.exports;
}

function splitFixture() {
	const boardGroup = { id: "board" };
	const otherGroup = { id: "other" };
	const container = {};
	const paths = ["A/Plan.md", "B/Plan.md", "A/Map.pdf", "A/View.png"];
	const files = new Map(paths.map((path) => [path, new TFile(path)]));
	const leaves = new Set();
	const splits = [];
	const existingOpens = [];
	const notices = [];
	const options = {};
	const settings = { splitOnOpen: true, layoutStateFor: () => ({}) };
	let actions;
	let active;
	let revealed;
	let nextLeafId = 0;
	class GraphRenderer {
		constructor(_container, graphActions) {
			actions = graphActions;
		}
		setColorOverrides() {}
		setSearchScope() {}
		setSplitOnOpen() {}
		setSettingsState() {}
		applyLayoutState() {}
		dispose() {}
	}
	function makeLeaf(parent, viewState = { type: "empty" }) {
		const leaf = {
			id: `leaf-${nextLeafId++}`,
			parent,
			view: {
				get navigation() {
					return viewState.type === "file";
				},
			},
			getContainer: () => container,
			getViewState: () => viewState,
			async openFile(file, { active: activate }) {
				await options.beforeOpen?.(file);
				viewState = { type: "file", state: { file: file.path } };
				if (activate) {
					active = leaf;
				}
			},
			detach: () => leaves.delete(leaf),
		};
		leaves.add(leaf);
		return leaf;
	}
	const board = makeLeaf(boardGroup, { type: "gridboard" });
	const other = makeLeaf(otherGroup, {
		type: "file",
		state: { file: "A/Plan.md" },
	});
	active = other;
	const app = {
		notices,
		vault: { getFileByPath: (path) => files.get(path) ?? null },
		workspace: {
			iterateAllLeaves: (callback) => leaves.forEach(callback),
			getLayout() {
				return {
					main: {
						type: "split",
						children: [boardGroup, otherGroup, ...splits].map(
							(group) => ({
								type: "tabs",
								id: group.id,
								children: [...leaves]
									.filter((leaf) => leaf.parent === group)
									.map(({ id }) => ({ type: "leaf", id })),
							}),
						),
					},
				};
			},
			getLeafById: (id) =>
				[...leaves].find((leaf) => leaf.id === id) ?? null,
			requestSaveLayout() {},
			createLeafBySplit(leaf, direction, before) {
				assert.equal(leaf.getViewState().type, "gridboard");
				assert.equal(direction, "vertical");
				assert.equal(before, false);
				const group = { id: `split-${splits.length}` };
				splits.push(group);
				return makeLeaf(group);
			},
			getLeaf(kind) {
				assert.equal(kind, "tab");
				return options.returnLeaf ?? makeLeaf(active.parent);
			},
			setActiveLeaf: (leaf) => {
				active = leaf;
			},
			revealLeaf: async (leaf) => {
				revealed = leaf;
			},
			openLinkText: async (path, source, newLeaf) => {
				existingOpens.push([path, source, newLeaf]);
			},
		},
	};
	const { GridBoardView } = load(app, GraphRenderer);
	const createView = (leaf = board) =>
		new GridBoardView(
			leaf,
			(key) => key,
			settings,
			{ subscribe: () => () => {} },
			"Grid Board",
		);
	return {
		view: createView(),
		async duplicateView(view) {
			const duplicate = createView(
				makeLeaf(boardGroup, { type: "gridboard" }),
			);
			await duplicate.setState(view.getState(), { history: false });
			await duplicate.onOpen();
			return duplicate;
		},
		async restoreView(view) {
			const state = JSON.parse(JSON.stringify(view.getState()));
			await view.onClose();
			for (const [index, group] of splits.entries()) {
				const restored = { ...group };
				splits[index] = restored;
				for (const leaf of leaves) {
					if (leaf.parent === group) {
						leaf.parent = restored;
					}
				}
			}
			const restoredView = createView();
			await restoredView.setState(state, { history: false });
			await restoredView.onOpen();
			return restoredView;
		},
		settings,
		paths,
		other,
		splits,
		existingOpens,
		notices,
		options,
		groupTabs: () =>
			[...leaves].filter((leaf) => leaf.parent === splits.at(-1)),
		addOutline: (path) =>
			makeLeaf(splits.at(-1), { type: "outline", state: { file: path } }),
		active: () => active,
		revealed: () => revealed,
		open: (path, mod = false) => {
			actions.open(path, mod);
			return new Promise((resolve) => setImmediate(resolve));
		},
	};
}

test("split opening adds distinct files to one right group and reselects existing tabs", async () => {
	const fixture = splitFixture();
	const {
		paths,
		view,
		open,
		groupTabs,
		addOutline,
		active,
		revealed,
		other,
		splits,
	} = fixture;
	await view.onOpen();
	const [first, second, pdf, image] = paths;
	await Promise.all([
		open(first),
		open(first),
		open(second),
		open(pdf),
		open(image),
	]);
	assert.equal(splits.length, 1);
	assert.deepEqual(
		groupTabs().map((leaf) => leaf.getViewState().state?.file),
		paths,
	);
	await open(first);
	assert.equal(revealed(), groupTabs()[0]);
	assert.equal(active(), groupTabs()[0]);
	assert.notEqual(active(), other);
	groupTabs()[0].detach();
	const outline = addOutline(first);
	await open(first);
	assert.notEqual(active(), outline);
	assert.deepEqual(active().getViewState(), {
		type: "file",
		state: { file: first },
	});
	for (const leaf of groupTabs()) {
		leaf.detach();
	}
	await open(pdf);
	assert.equal(splits.length, 2);
	assert.equal(active(), groupTabs()[0]);
	await view.onClose();
});

test("split opening restores its own group by workspace state after the original tab closes", async () => {
	const {
		view,
		paths,
		open,
		groupTabs,
		splits,
		revealed,
		active,
		restoreView,
	} = splitFixture();
	const [first, second, pdf] = paths;
	await view.onOpen();
	await open(second);
	await open(first);
	const [original, existing] = groupTabs();
	original.detach();
	const restoredView = await restoreView(view);
	await open(first);
	assert.equal(splits.length, 1);
	assert.equal(revealed(), existing);
	assert.equal(active(), existing);
	await open(pdf);
	assert.deepEqual(
		groupTabs().map((leaf) => leaf.getViewState().state.file),
		[first, pdf],
	);
	for (const leaf of groupTabs()) {
		leaf.detach();
	}
	const staleView = await restoreView(restoredView);
	await open(first);
	assert.equal(splits.length, 2);
	assert.equal(active(), groupTabs()[0]);
	await staleView.onClose();
});

test("a duplicated graph opens files in its own group even when the source graph has a saved group", async () => {
	const { view, paths, open, active, splits, duplicateView } = splitFixture();
	await view.onOpen();
	await open(paths[0]);
	const originalTab = active();
	const duplicate = await duplicateView(view);
	await open(paths[0]);
	assert.equal(splits.length, 2);
	assert.notEqual(active(), originalTab);
	assert.equal(active().getViewState().state.file, paths[0]);
	await duplicate.onClose();
	await view.onClose();
});

test("split opening preserves normal and modified opens and recovers from a failed blank tab", async () => {
	const {
		view,
		settings,
		paths,
		open,
		splits,
		existingOpens,
		notices,
		options,
		groupTabs,
		other,
	} = splitFixture();
	await view.onOpen();
	settings.splitOnOpen = false;
	await open(paths[0]);
	settings.splitOnOpen = true;
	await open(paths[1], true);
	assert.deepEqual(existingOpens, [
		[paths[0], "", false],
		[paths[1], "", true],
	]);
	assert.equal(splits.length, 0);
	options.beforeOpen = () => {
		throw new Error("Cannot open file");
	};
	await open(paths[0]);
	assert.deepEqual(notices, ["splitOpenFailed"]);
	assert.equal(groupTabs().length, 0);
	delete options.beforeOpen;
	await open(paths[0]);
	options.returnLeaf = other;
	await open(paths[1]);
	assert.equal(other.getViewState().state.file, paths[0]);
	assert.equal(groupTabs().length, 1);
	assert.deepEqual(notices, ["splitOpenFailed", "splitOpenFailed"]);
	await view.onClose();
});

test("the view handles Mod+F through its local scope only when it can focus search", async () => {
	let available = true;
	let calls = 0;
	class GraphRenderer {
		setColorOverrides() {}
		setSearchScope() {}
		setSplitOnOpen() {}
		setSettingsState() {}
		applyLayoutState() {}
		dispose() {}
		focusSearch() {
			calls++;
			return available;
		}
	}
	const app = { scope: {} };
	const { GridBoardView } = load(app, GraphRenderer);
	const view = new GridBoardView(
		{},
		() => "",
		{ layoutStateFor: () => ({}) },
		{ subscribe: () => () => {} },
		"Grid Board",
	);
	assert.equal(view.getDisplayText(), "Grid Board");
	assert.equal(view.scope.parent, app.scope);
	const [{ modifiers, key, handler }] = view.scope.bindings;
	assert.deepEqual(modifiers, ["Mod"]);
	assert.equal(key, "f");
	assert.equal(handler(), undefined);
	await view.onOpen();
	assert.equal(handler(), false);
	available = false;
	assert.equal(handler(), undefined);
	await view.onClose();
	assert.equal(handler(), undefined);
	assert.equal(calls, 2);
});

test("the view collects all vault files, preserving attachment names and resolved links", async () => {
	const files = [
		{
			path: "Root.md",
			basename: "Root",
			name: "Root.md",
			extension: "md",
			parent: { path: "/" },
		},
		{
			path: "A/Root.pdf",
			basename: "Root",
			name: "Root.pdf",
			extension: "pdf",
			parent: { path: "A" },
		},
		{
			path: "B/Root.pdf",
			basename: "Root",
			name: "Root.pdf",
			extension: "pdf",
			parent: { path: "B" },
		},
		{
			path: "A/UPPER.MD",
			basename: "UPPER",
			name: "UPPER.MD",
			extension: "MD",
			parent: { path: "A" },
		},
		{
			path: "README",
			basename: "README",
			name: "README",
			extension: "",
			parent: null,
		},
	];
	let scans = 0;
	const handlers = new Map();
	const events = {
		on(name, callback) {
			handlers.set(name, callback);
			return name;
		},
		offref(ref) {
			handlers.delete(ref);
		},
	};
	const app = {
		vault: {
			getAbstractFileByPath: (path) =>
				files.find((file) => file.path === path) ?? null,
			getFileByPath: (path) =>
				files.find((file) => file.path === path) ?? null,
			getResourcePath: (file) => `app://synthetic/${file.path}`,
			getFiles: () => {
				scans++;
				return files;
			},
			getMarkdownFiles: () =>
				files.filter((file) => file.extension.toLowerCase() === "md"),
			getAllFolders: () => [{ path: "A" }, { path: "B" }],
			...events,
		},
		metadataCache: {
			resolvedLinks: {
				"Root.md": { "A/Root.pdf": 1, "Root.md": 1, "Missing.md": 1 },
			},
			...events,
		},
	};
	let data;
	let coherentStates = 0;
	const snapshots = [];
	let searchScope;
	const imageChanges = [];
	let imageResource;

	class GraphRenderer {
		constructor(_container, actions) {
			imageResource = actions.imageResource;
		}
		applyLayoutState(
			committed,
			desired,
			phase,
			{ collapsedFolders, imagePreviews, fileSortOrder },
		) {
			assert.equal(committed.layoutBalance, 40);
			assert.equal(desired.layoutBalance, 80);
			assert.equal(phase, "preview");
			assert.deepEqual(collapsedFolders, ["B"]);
			assert.equal(imagePreviews, true);
			assert.equal(fileSortOrder, "modified-desc");
			coherentStates++;
		}
		refreshImagePreview(path) {
			imageChanges.push(path);
		}
		setSettingsState() {}
		dispose() {}
		setColorOverrides() {}
		setSplitOnOpen() {}
		setSearchScope(value) {
			searchScope = value;
		}
		setSnapshot(value) {
			data = value;
			snapshots.push(value);
		}
	}
	const { GridBoardView, VaultGraphSource } = load(app, GraphRenderer);
	const state = {
		layoutStateFor: () => ({
			committed: { layoutBalance: 40, blockSpacing: 112 },
			desired: { layoutBalance: 80, blockSpacing: 112 },
			phase: "preview",
		}),
		searchScope: "folders",
		collapsedFolders: ["B"],
		imagePreviews: true,
		fileSortOrder: "modified-desc",
	};
	const graphSource = new VaultGraphSource(app);
	const view = new GridBoardView(
		{},
		() => "",
		state,
		graphSource,
		"Grid Board",
	);
	const other = new GridBoardView(
		{},
		() => "",
		state,
		graphSource,
		"Grid Board",
	);
	await view.onOpen();
	await other.onOpen();
	assert.equal(scans, 1, "opening a second view reread the entire vault");
	assert.equal(
		coherentStates,
		2,
		"each new view receives committed and desired in one transition",
	);
	assert.equal(searchScope, "folders");
	assert.deepEqual(JSON.parse(JSON.stringify(data)), {
		folders: ["A", "B"],
		notes: [
			{
				id: "A/Root.pdf",
				basename: "Root",
				label: "Root.pdf",
				folder: "A",
			},
			{
				id: "A/UPPER.MD",
				basename: "UPPER",
				label: "UPPER",
				folder: "A",
			},
			{
				id: "B/Root.pdf",
				basename: "Root",
				label: "Root.pdf",
				folder: "B",
			},
			{ id: "README", basename: "README", label: "README", folder: "" },
			{ id: "Root.md", basename: "Root", label: "Root", folder: "" },
		],
		links: [{ source: "Root.md", target: "A/Root.pdf" }],
	});

	assert.equal(snapshots[0], snapshots[1]);
	handlers.get("resolved")();
	assert.equal(scans, 2);
	assert.equal(snapshots[2], snapshots[3]);
	assert.equal(
		snapshots[2],
		snapshots[0],
		"equivalent metadata should reuse the vault snapshot",
	);
	files[0].basename = "Renamed";
	delete app.metadataCache.resolvedLinks["Root.md"]["A/Root.pdf"];
	assert.equal(data.notes.at(-1).label, "Root");
	assert.equal(data.links.length, 1);
	await other.onClose();
	const picture = new TFile("B/Picture.png");
	files.push(picture);
	assert.equal(imageResource("A/Picture.png"), undefined);
	const previousResource = imageResource(picture.path);
	picture.stat.mtime++;
	handlers.get("modify")(picture);
	handlers.get("modify")(files[0]);
	assert.deepEqual(imageChanges, ["B/Picture.png"]);
	assert.notEqual(imageResource(picture.path), previousResource);
	assert.match(
		imageResource(picture.path),
		/^app:\/\/synthetic\/B\/Picture\.png/u,
	);
	files.pop();
	handlers.get("rename")(files[0], "Previous.md");
	assert.equal(scans, 5);
	assert.notEqual(data, snapshots[0]);
	assert.equal(data.notes.at(-1).label, "Renamed");
	assert.equal(data.links.length, 0);
	assert.equal(snapshots.length, 7);
	await view.onClose();
	assert.equal(handlers.size, 0);
	await view.onOpen();
	assert.equal(scans, 6);
	assert.notEqual(snapshots.at(-1), snapshots.at(-2));
	await view.onClose();
});

async function openImageViews(t, files, folders = []) {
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
	const app = {
		vault: {
			getFiles: () => files,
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
		metadataCache: { resolvedLinks: {}, ...events },
	};
	const surfaces = [];
	class Surface {
		snapshots = [];
		updates = [];
		constructor(_container, { imageResource }) {
			this.resource = imageResource;
			surfaces.push(this);
		}
		setColorOverrides() {}
		setSearchScope() {}
		setSplitOnOpen() {}
		setSettingsState() {}
		applyLayoutState() {}
		dispose() {}
		setSnapshot(data) {
			this.snapshots.push(data);
		}
		refreshImagePreview(path) {
			this.updates.push({ path, url: this.resource(path) });
		}
	}
	let pending;
	const { GridBoardView, VaultGraphSource } = load(app, Surface, (callback) =>
		Object.assign(
			() => {
				pending = callback;
			},
			{
				cancel() {
					pending = undefined;
				},
			},
		),
	);
	const source = new VaultGraphSource(app);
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
		views,
		surfaces,
		emit: (name, ...args) => handlers.get(name)(...args),
		flush() {
			const callback = pending;
			pending = undefined;
			callback?.();
		},
	};
}

test("a same-path replacement updates both views with one new URL and reuses the graph snapshot", async (t) => {
	const original = new TFile("image.png");
	const files = [original];
	const { surfaces, emit, flush } = await openImageViews(t, files);
	const [first, second] = surfaces;
	const url = first.resource(original.path);
	assert.equal(second.resource(original.path), url);

	files.pop();
	emit("delete", original);
	const replacement = new TFile(original.path);
	files.push(replacement);
	emit("create", replacement);
	flush();

	assert.equal(first.updates.length, 1);
	const updated = first.updates[0];
	assert.equal(updated.path, original.path);
	assert.notEqual(updated.url, url);
	assert.equal(new URL(updated.url).searchParams.get("existing"), "original");
	assert.deepEqual(second.updates, [updated]);
	for (const surface of surfaces) {
		assert.equal(surface.snapshots.length, 2);
		assert.equal(surface.snapshots[0], surface.snapshots[1]);
		assert.equal(surface.resource(original.path), updated.url);
	}
});

test("swapping image paths and renaming a folder refresh each affected image once", async (t) => {
	const first = new TFile("a.png");
	const second = new TFile("b.png");
	const root = new TFolder("A");
	const nested = new TFolder("A/Nested");
	const attachment = new TFile("A/Nested/nested.png", nested);
	const sibling = new TFile("A/Nested/sibling.png", nested);
	root.children.push(nested);
	nested.children.push(attachment, sibling);
	const {
		surfaces: [surface],
		emit,
		flush,
	} = await openImageViews(
		t,
		[first, second, attachment, sibling],
		[root, nested],
	);
	const before = new Map(
		[first, second].map(({ path }) => [path, surface.resource(path)]),
	);
	function rename(file, path) {
		const oldPath = file.path;
		file.path = path;
		file.name = path.split("/").at(-1);
		emit("rename", file, oldPath);
	}
	rename(first, "temp.png");
	rename(second, "a.png");
	rename(first, "b.png");
	flush();

	assert.deepEqual(surface.updates.map(({ path }) => path).sort(), [
		"a.png",
		"b.png",
	]);
	for (const { path, url } of surface.updates) {
		assert.notEqual(url, before.get(path));
	}
	assert.equal(surface.snapshots[0], surface.snapshots[1]);

	surface.updates.length = 0;
	attachment.path = "Moved/Nested/nested.png";
	sibling.path = "Moved/Nested/sibling.png";
	nested.path = "Moved/Nested";
	rename(root, "Moved");
	emit("create", attachment);
	flush();
	assert.deepEqual(
		surface.updates.toSorted((a, b) => a.path.localeCompare(b.path)),
		[attachment, sibling].map(({ path }) => ({
			path,
			url: surface.resource(path),
		})),
	);
	assert.notEqual(surface.snapshots[1], surface.snapshots[2]);
});

test("modify changes the URL even at the same mtime and a reopened view gets a fresh URL", async (t) => {
	const file = new TFile("image.png");
	const { surfaces, views, emit } = await openImageViews(t, [file]);
	const [first, second] = surfaces;
	const original = first.resource(file.path);
	emit("modify", file);
	assert.equal(first.updates.length, 1);
	const updated = first.updates[0];
	assert.notEqual(updated.url, original);
	assert.deepEqual(second.updates, [updated]);
	assert.equal(first.snapshots.length, 1);

	for (const view of views) {
		await view.onClose();
	}
	await views[0].onOpen();
	assert.notEqual(surfaces.at(-1).resource(file.path), updated.url);
	assert.equal(surfaces.at(-1).updates.length, 0);
});

test("modify refreshes file sort metadata for both views without a metadata cache event", async (t) => {
	const parent = new TFolder("A");
	const first = new TFile("A/10.md", parent);
	const second = new TFile("A/2.png", parent);
	parent.children.push(second, first);
	first.stat.ctime = 3;
	const { surfaces, emit, flush } = await openImageViews(t, [first, second]);
	first.stat.mtime = 40;
	emit("modify", first);
	flush();
	for (const { snapshots } of surfaces) {
		assert.equal(snapshots.length, 2);
		assert.equal(snapshots[0].notes[0].mtime, 10);
		assert.equal(snapshots[1].notes[0].mtime, 40);
		assert.equal(snapshots[1].notes[0].ctime, 3);
		assert.equal(snapshots[1].notes[0].siblingIndex, 1);
		assert.equal(snapshots[1].notes[1].siblingIndex, 0);
	}
});

test("releasing a graph slider publishes one desired layout while the profile write is pending", async () => {
	const states = [];
	let actions;
	class Surface {
		constructor(_element, callbacks) {
			actions = callbacks;
		}
		setSettingsState() {}
		setColorOverrides() {}
		setSearchScope() {}
		setSplitOnOpen() {}
		applyLayoutState(committed, desired, phase) {
			states.push([
				phase,
				committed.layoutBalance,
				desired.layoutBalance,
			]);
		}
	}
	const { GridBoardView, SettingsController } = load({}, Surface);
	let view;
	let snapshot = {
		language: "en",
		colorOverrides: { light: {}, dark: {} },
		searchScope: "all",
		collapsedFolders: [],
		imagePreviews: false,
		splitOnOpen: false,
		shared: true,
		scopeRevision: 0,
		layoutBalance: 0,
		blockSpacing: 112,
	};
	let writes = 0;
	const settings = new SettingsController({
		openStore: () => ({
			read: async () => snapshot,
			write: async (patch) => {
				writes++;
				snapshot = { ...snapshot, ...patch };
				return snapshot;
			},
		}),
		update: () => view?.updateSettings(),
		localize() {},
	});
	await settings.refreshSettings();
	view = new GridBoardView(
		{},
		() => "",
		settings,
		{ subscribe: () => () => {} },
		"Grid Board",
	);
	await view.onOpen();
	const value = { layoutBalance: 80, blockSpacing: 112 };
	actions.previewLayoutPreferences(value, "layoutBalance");
	states.length = 0;
	const saving = actions.commitLayoutPreferences(value, "layoutBalance");
	assert.deepEqual(states, [["commit", 0, 80]]);
	await saving;
	assert.deepEqual(states.at(-1), ["idle", 80, 80]);
	assert.equal(writes, 1);
});
