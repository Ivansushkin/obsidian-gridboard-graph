import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { GraphSurface, load, noSource, TFile } from "./fixtures/obsidian.mjs";

/** Open a board with a separate workspace group and controllable tab visibility. */
async function splitFixture(t) {
	const boardGroup = { id: "board" };
	const otherGroup = { id: "other" };
	const paths = ["A/Plan.md", "B/Plan.md", "A/Map.pdf", "A/View.png"];
	const files = new Map(paths.map((path) => [path, new TFile(path)]));
	const leaves = new Set();
	const splits = [];
	const existingOpens = [];
	const notices = [];
	const options = {};
	const settings = { splitOnOpen: true, layoutStateFor: () => ({}) };
	const listeners = new Set();
	const observers = new Set();
	const emit = (event, value) => {
		for (const { name, callback } of listeners) {
			if (name === event) {
				callback(value);
			}
		}
	};
	class IntersectionObserver {
		elements = new Set();
		constructor(callback) {
			this.callback = callback;
			observers.add(this);
		}
		observe(element) {
			this.elements.add(element);
		}
		unobserve(element) {
			this.elements.delete(element);
		}
		disconnect() {
			observers.delete(this);
		}
	}
	const container = { doc: { defaultView: { IntersectionObserver } } };
	class FileView {
		navigation = true;
		containerEl = { checkVisibility: () => true };
	}
	class MarkdownView extends FileView {
		constructor(file, editor) {
			super();
			this.file = file;
			this.editor = editor;
		}
		getMode() {
			return "source";
		}
	}
	let surface;
	let actions;
	let active;
	let focused;
	let revealed;
	let nextLeafId = 0;
	class GraphRenderer extends GraphSurface {
		constructor(container, callbacks) {
			super(container, callbacks);
			actions = callbacks;
			surface = this;
		}
		setSplitFile(path) {
			this.outlined = path;
		}
	}
	function makeLeaf(parent, viewState = { type: "empty" }) {
		const leaf = {
			id: `leaf-${nextLeafId++}`,
			parent,
			view: {
				containerEl: { checkVisibility: () => true },
				get navigation() {
					return viewState.type === "file";
				},
			},
			getContainer: () => container,
			getViewState: () => viewState,
			async openFile(file, { active: activate }) {
				await options.beforeOpen?.(file);
				if (options.stayEmpty) {
					return;
				}
				viewState = { type: "file", state: { file: file.path } };
				if (options.editor) {
					leaf.view = new MarkdownView(file, options.editor);
				}
				if (activate) {
					app.workspace.setActiveLeaf(leaf);
				}
				emit("file-open", file);
				options.afterOpen?.();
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
		obsidian: { FileView, MarkdownView },
		notices,
		vault: { getFileByPath: (path) => files.get(path) ?? null },
		workspace: {
			layoutReady: true,
			onLayoutReady: (callback) => callback(),
			getActiveFile: () => files.get(active.getViewState().state?.file),
			getActiveViewOfType: (type) =>
				active.view instanceof type ? active.view : null,
			getMostRecentLeaf: (group) => group.latest,
			on(name, callback) {
				const ref = { name, callback };
				listeners.add(ref);
				return ref;
			},
			offref: (ref) => listeners.delete(ref),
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
				assert.ok(kind === "tab" || typeof kind === "boolean");
				if (kind === false) {
					return other;
				}
				return options.returnLeaf ?? makeLeaf(active.parent);
			},
			setActiveLeaf: (leaf, { focus = true } = {}) => {
				active = leaf;
				if (focus) {
					focused = leaf;
				}
				leaf.parent.latest = leaf;
				emit("active-leaf-change", leaf);
			},
			revealLeaf: async (leaf) => {
				revealed = leaf;
			},
			openLinkText: async (path, source, newLeaf) => {
				existingOpens.push([path, source, newLeaf]);
				if (options.failLink) {
					throw new Error("Cannot open link");
				}
				if (options.linkTarget) {
					app.workspace.setActiveLeaf(options.linkTarget);
				}
			},
		},
	};
	const { GridBoardView } = load(app, GraphRenderer);
	const source = { ...noSource, pendingPathChanges: [] };
	const createView = (leaf = board) =>
		new GridBoardView(leaf, (key) => key, settings, source, "Grid Board");
	let view = createView();
	let duplicate;
	t.after(async () => {
		await duplicate?.onClose();
		await view.onClose();
		assert.equal(listeners.size, 0);
		assert.equal(observers.size, 0);
	});
	await view.onOpen();
	return {
		board,
		activate: app.workspace.setActiveLeaf,
		emit,
		outlined: () => surface.outlined,
		FileView,
		MarkdownView,
		showTabs(...tabs) {
			const visible = tabs.map((tab) => tab.view.containerEl);
			for (const observer of observers) {
				observer.callback(
					[...observer.elements].map((target) => ({
						target,
						isIntersecting: visible.includes(target),
						intersectionRatio: visible.includes(target) ? 1 : 0,
					})),
					observer,
				);
			}
		},
		async duplicateView() {
			duplicate = createView(makeLeaf(boardGroup, { type: "gridboard" }));
			await duplicate.setState(view.getState(), { history: false });
			await duplicate.onOpen();
		},
		async restoreView() {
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
			view = createView();
			await view.setState(state, { history: false });
			await view.onOpen();
		},
		files,
		pendingPathChanges: source.pendingPathChanges,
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
		focused: () => focused,
		revealed: () => revealed,
		async open(path, mod = false, match, search) {
			actions.open(path, mod, match, search);
			await nextTurn();
			return active;
		},
	};
}

test("release notes survive late settings and reopening until explicitly dismissed", async (t) => {
	const version = "1.2.0";
	const en = [{ title: "Cards", points: ["Show note properties."] }];
	const ru = [
		{ title: "Карточки", points: ["Показывайте свойства заметок."] },
	];
	let surface;
	class ReleaseSurface extends GraphSurface {
		constructor(container, actions) {
			super(container, actions);
			surface = this;
		}
		setReleaseNotes(notes, autoShow) {
			this.notice = { notes, autoShow };
		}
		closeUnfocusedPanel() {
			this.unfocusedClose = true;
			return true;
		}
	}
	const { GridBoardView } = load({}, ReleaseSurface);
	const settings = {
		language: "ru",
		layoutStateFor: () => ({}),
		async dismissReleaseNotes(dismissed) {
			this.dismissedReleaseNotesVersion = dismissed;
			view.updateSettings();
		},
	};
	const view = new GridBoardView(
		{},
		() => "",
		settings,
		noSource,
		"Grid Board",
		{
			version,
			en,
			ru,
		},
	);
	t.after(() => view.onClose());
	await view.onOpen();
	assert.deepEqual(structuredClone(surface.notice), {
		notes: { version, language: "ru", sections: ru },
		autoShow: false,
	});

	settings.dismissedReleaseNotesVersion = "1.1.0";
	view.updateSettings();
	assert.equal(surface.notice.autoShow, true);
	await view.onClose();
	settings.language = "ja";
	await view.onOpen();
	assert.deepEqual(structuredClone(surface.notice), {
		notes: { version, language: "en", sections: en },
		autoShow: true,
	});
	const escape = view.scope.bindings.find(
		({ key }) => key === "Escape",
	).handler;
	const body = {};
	view.contentEl.ownerDocument = { body };
	assert.equal(escape({ target: {} }), undefined);
	assert.equal(escape({ target: body, defaultPrevented: true }), undefined);
	assert.equal(surface.unfocusedClose, undefined);
	assert.equal(escape({ target: body }), false);
	assert.equal(surface.unfocusedClose, true);
	await surface.actions.dismissReleaseNotes();
	assert.equal(settings.dismissedReleaseNotesVersion, version);
	assert.equal(surface.notice.autoShow, false);

	const empty = new GridBoardView(
		{},
		() => "",
		settings,
		noSource,
		"Grid Board",
		{
			version: "1.2.1",
			en: [],
			ru: [],
		},
	);
	t.after(() => empty.onClose());
	await empty.onOpen();
	assert.deepEqual(surface.notice, { notes: undefined, autoShow: false });
});

test("split opening deduplicates rapid clicks and restores its group after the first tab closes", async (t) => {
	const {
		paths,
		open,
		groupTabs,
		splits,
		revealed,
		active,
		addOutline,
		restoreView,
	} = await splitFixture(t);
	const [first, second] = paths;
	await Promise.all([first, ...paths].map((path) => open(path)));
	assert.equal(splits.length, 1);
	assert.deepEqual(
		groupTabs().map((leaf) => leaf.getViewState().state.file),
		paths,
	);

	const [original, existing] = groupTabs();
	original.detach();
	const outline = addOutline(first);
	await restoreView();
	await open(second);
	assert.equal(revealed(), existing);
	assert.equal(active(), existing);
	await open(first);
	assert.equal(splits.length, 1);
	assert.notEqual(active(), outline);
	assert.deepEqual(active().getViewState(), {
		type: "file",
		state: { file: first },
	});

	for (const leaf of groupTabs()) {
		leaf.detach();
	}
	await restoreView();
	await open(first);
	assert.equal(splits.length, 2);
	assert.equal(active(), groupTabs()[0]);
});

test("old cards cannot open a replacement before the graph receives a path change", async (t) => {
	const {
		open,
		paths,
		files,
		settings,
		pendingPathChanges,
		existingOpens,
		groupTabs,
		notices,
	} = await splitFixture(t);
	const [path, neighbor] = paths;
	const search = { isCurrent: () => true, cardUnavailable: true };
	files.set(path, new TFile(path));
	for (const change of [
		{ target: { kind: "file", path } },
		{ target: { kind: "folder", path: "A" }, newPath: "Moved" },
	]) {
		pendingPathChanges.push(change);
		await open(path);
		await open(path, true, undefined, search);
		settings.splitOnOpen = false;
		await open(path);
		settings.splitOnOpen = true;
		await open(neighbor);
		assert.deepEqual(
			groupTabs().map((tab) => tab.getViewState().state.file),
			[neighbor],
		);
		assert.deepEqual(existingOpens, []);
		assert.deepEqual(notices, []);
		pendingPathChanges.length = 0;
	}
	await open(path);
	assert.deepEqual(
		groupTabs().map((tab) => tab.getViewState().state.file),
		[neighbor, path],
	);
});

test("queued split opens keep the original file and path while unrelated opens stay in order", async (t) => {
	const { open, options, paths, files, notices } = await splitFixture(t);
	const [first, replaced, moved, last] = paths;
	const pending = Promise.withResolvers();
	const opened = [];
	options.beforeOpen = (file) => {
		opened.push(file);
		return pending.promise;
	};
	await Promise.all(paths.map((path) => open(path)));
	const replacement = new TFile(replaced);
	files.set(replaced, replacement);
	const renamed = files.get(moved);
	files.delete(moved);
	renamed.path = "Moved/Map.pdf";
	files.set(renamed.path, renamed);
	pending.resolve();
	await nextTurn();
	assert.deepEqual(
		opened.map((file) => file.path),
		[first, last],
	);
	assert.deepEqual(notices, []);
	await open(replaced);
	assert.equal(opened.length, 3);
	assert.equal(opened.at(-1), replacement);
});

test("a deferred split tab cannot take focus after its file is replaced during loading", async (t) => {
	const { open, paths, files, activate, board, active, revealed, groupTabs } =
		await splitFixture(t);
	const [path] = paths;
	const tab = await open(path);
	activate(board);
	tab.isDeferred = true;
	tab.loadIfDeferred = async () => {
		tab.isDeferred = false;
		files.set(path, new TFile(path));
	};
	await open(path);
	assert.equal(active(), board);
	assert.equal(revealed(), undefined);
	assert.equal(groupTabs().length, 1);
});

test("the split reuses the visible file even when the saved path is stale", async (t) => {
	const {
		open,
		paths,
		active,
		FileView,
		files,
		emit,
		showTabs,
		outlined,
		groupTabs,
	} = await splitFixture(t);
	const tab = await open(paths[0]);
	tab.view = new FileView();
	tab.view.file = files.get(paths[1]);
	emit("layout-change");
	showTabs(tab);
	assert.equal(outlined(), paths[1]);
	await open(paths[1]);
	assert.equal(groupTabs().length, 1);
	files.set(paths[1], new TFile(paths[1]));
	await open(paths[1]);
	assert.notEqual(active(), tab);
	await open(paths[0]);
	assert.notEqual(active(), tab);
});

test("a restored split keeps a visible file outlined when the last active tab scrolls away", async (t) => {
	const { open, paths, groupTabs, restoreView, showTabs, outlined } =
		await splitFixture(t);
	for (const path of paths.slice(0, 3)) {
		await open(path);
	}
	const [first, second, third] = groupTabs();
	await restoreView();
	showTabs(first, second, third);
	assert.equal(outlined(), paths[2]);
	showTabs(first, second);
	assert.equal(outlined(), paths[0]);
	showTabs(second);
	showTabs(first, second);
	assert.equal(outlined(), paths[1]);
	showTabs(first, second, third);
	assert.equal(outlined(), paths[2]);
});

test("the split outline follows the most recent visible file in its own group", async (t) => {
	const {
		board,
		paths,
		open,
		activate,
		other,
		outlined,
		showTabs,
		emit,
		addOutline,
	} = await splitFixture(t);
	const first = await open(paths[0]);
	const second = await open(paths[1]);
	showTabs(first, second, other);
	assert.equal(outlined(), paths[1]);
	activate(first);
	activate(board);
	activate(other);
	assert.equal(outlined(), paths[0]);
	showTabs(second, other);
	assert.equal(outlined(), paths[1]);
	showTabs(first, second);
	assert.equal(outlined(), paths[0]);
	await first.openFile(new TFile(paths[2]), { active: false });
	assert.equal(outlined(), paths[2]);
	const outline = addOutline(paths[2]);
	activate(outline);
	showTabs(outline);
	assert.equal(outlined(), undefined);
	showTabs(first);
	assert.equal(outlined(), paths[2]);
	first.detach();
	emit("layout-change");
	assert.equal(outlined(), undefined);
});

test("a duplicated graph opens files in its own group even when the source graph has a saved group", async (t) => {
	const { paths, open, active, splits, duplicateView, showTabs, outlined } =
		await splitFixture(t);
	const originalTab = await open(paths[0]);
	await duplicateView();
	showTabs(originalTab);
	assert.equal(outlined(), undefined);
	await open(paths[0]);
	assert.equal(splits.length, 2);
	assert.notEqual(active(), originalTab);
	assert.equal(active().getViewState().state.file, paths[0]);
	await open(paths[1]);
	showTabs(originalTab, active());
	assert.equal(outlined(), paths[1]);
});

test("split opening preserves normal and modified opens and recovers from a failed blank tab", async (t) => {
	const {
		settings,
		paths,
		open,
		splits,
		existingOpens,
		notices,
		options,
		groupTabs,
		other,
	} = await splitFixture(t);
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
});

test("opening a search fragment relocates edited text only in the correct, unambiguous editor", async (t) => {
	const { open, paths, options, settings } = await splitFixture(t);
	const selections = [];
	let text = "added\nblue lake";
	options.editor = {
		getValue: () => text,
		offsetToPos: (offset) => offset,
		setSelection: (from, to) => selections.push([from, to]),
		scrollIntoView: ({ from, to }) =>
			assert.deepEqual([from, to], selections.at(-1)),
	};
	const match = {
		kind: "text",
		text: "blue lake",
		offset: 0,
		ranges: [[5, 9]],
	};
	await open(paths[0], false, match);
	assert.deepEqual(selections, [[11, 15]]);
	settings.splitOnOpen = false;
	await open(paths[1], true, match);
	assert.deepEqual(selections, [
		[11, 15],
		[11, 15],
	]);
	const semantic = { ...match, semantic: true, focusOffset: 5, ranges: [] };
	await open(paths[1], true, semantic);
	assert.deepEqual(selections.slice(2), [[11, 15]]);
	text += "\nblue lake";
	await open(paths[0], false, match);
	await open(paths[0], false, semantic);
	assert.equal(selections.length, 3);
});

test("an open finishing after a replacement cannot select text or report a stale search result", async (t) => {
	const { open, paths, files, settings, options, notices } =
		await splitFixture(t);
	const selected = [];
	options.editor = {
		getValue: () => "blue lake",
		offsetToPos: (offset) => offset,
		setSelection: () => selected.push("selection"),
		scrollIntoView: () => selected.push("scroll"),
	};
	const match = {
		kind: "text",
		text: "blue lake",
		offset: 0,
		ranges: [[0, 4]],
	};
	const search = { isCurrent: () => true, cardUnavailable: true };
	for (const [path, split, mod] of [
		[paths[0], true, false],
		[paths[1], false, false],
		[paths[1], true, true],
	]) {
		settings.splitOnOpen = split;
		options.afterOpen = () => files.set(path, new TFile(path));
		await open(path, mod, match, search);
	}
	assert.deepEqual(selected, []);
	assert.deepEqual(notices, []);
});

test("a new search tab never selects a copy activated while the file was loading", async (t) => {
	const {
		open,
		options,
		paths,
		activate,
		other,
		MarkdownView,
		settings,
		notices,
	} = await splitFixture(t);
	settings.splitOnOpen = false;
	const selected = [];
	options.editor = {
		getValue: () => "blue lake",
		offsetToPos: (offset) => offset,
		setSelection: () => selected.push("new"),
		scrollIntoView: () => selected.push("scroll"),
	};
	other.view = new MarkdownView(new TFile(paths[0]), {
		...options.editor,
		setSelection: () => selected.push("existing"),
	});
	options.afterOpen = () => activate(other);
	await open(paths[0], true, {
		kind: "text",
		text: "blue lake",
		offset: 0,
		ranges: [[0, 4]],
	});
	assert.deepEqual(selected, []);
	assert.deepEqual(notices, []);
});

test("search reveals the intended split tab and keeps keyboard focus on the board", async (t) => {
	const {
		board,
		activate,
		focused,
		groupTabs,
		open,
		options,
		paths,
		outlined,
		showTabs,
		notices,
		other,
		MarkdownView,
	} = await splitFixture(t);
	const search = {
		isCurrent: () => focused() === board,
		cardUnavailable: false,
	};
	const scroll = [];
	const select = [];
	options.editor = {
		getValue: () => "blue lake",
		offsetToPos: (offset) => offset,
		setSelection: (from, to) => select.push([from, to]),
		scrollIntoView: ({ from, to }) => scroll.push([from, to]),
	};
	other.view = new MarkdownView(new TFile(paths[0]), {
		...options.editor,
		setSelection: () => select.push("other"),
		scrollIntoView: () => scroll.push("other"),
	});
	const match = {
		kind: "text",
		text: "blue lake",
		offset: 0,
		ranges: [[5, 9]],
	};
	activate(board);
	assert.equal(await open(paths[0], false, match, search), board);
	assert.equal(focused(), board);
	assert.deepEqual(select, [[5, 9]]);
	assert.deepEqual(scroll, select);
	assert.equal(await open(paths[1], false, undefined, search), board);
	const [first, second] = groupTabs();
	showTabs(first, second);
	assert.equal(outlined(), paths[1]);
	assert.equal(await open(paths[0], false, undefined, search), board);
	assert.equal(focused(), board);
	assert.equal(groupTabs().length, 2);
	assert.equal(outlined(), paths[0]);
	assert.equal(select.length, 1);
	assert.deepEqual(scroll, select);
	await open(paths[0], false, { ...match, ranges: [[0, 4]] }, search);
	assert.deepEqual(select, [
		[5, 9],
		[0, 4],
	]);
	assert.deepEqual(scroll, select);
	assert.equal(focused(), board);
	assert.deepEqual(notices, []);
	assert.equal(await open(paths[0]), first);
	assert.equal(focused(), first);
});

test("a late split search cannot select text in another editor for the same file or restore the board", async (t) => {
	const {
		board,
		activate,
		active,
		focused,
		open,
		options,
		paths,
		other,
		MarkdownView,
		notices,
	} = await splitFixture(t);
	const selections = [];
	options.editor = {
		getValue: () => "blue lake",
		offsetToPos: (offset) => offset,
		setSelection: () => selections.push("target"),
		scrollIntoView: () => selections.push("target scroll"),
	};
	other.view = new MarkdownView(new TFile(paths[0]), {
		...options.editor,
		setSelection: () => selections.push("other"),
	});
	activate(board);
	options.beforeOpen = () => activate(other);
	await open(
		paths[0],
		false,
		{ kind: "text", text: "blue lake", offset: 0, ranges: [[0, 4]] },
		{ isCurrent: () => focused() === board, cardUnavailable: true },
	);
	assert.equal(active(), other);
	assert.equal(focused(), other);
	assert.deepEqual(selections, []);
	assert.deepEqual(notices, []);
});

test("changing the search selection cancels a queued split open and earlier feedback", async (t) => {
	const {
		board,
		activate,
		focused,
		open,
		options,
		paths,
		groupTabs,
		notices,
	} = await splitFixture(t);
	const pending = Promise.withResolvers();
	options.beforeOpen = () => pending.promise;
	let current = true;
	const search = { isCurrent: () => current, cardUnavailable: true };
	activate(board);
	await open(paths[0], false, undefined, search);
	await open(paths[1], false, undefined, search);
	current = false;
	pending.resolve();
	await nextTurn();
	assert.deepEqual(
		groupTabs().map((tab) => tab.getViewState().state.file),
		[paths[0]],
	);
	assert.equal(focused(), board);
	assert.deepEqual(notices, []);
});

test("the card failure notice requires a successful file open, including a reused tab", async (t) => {
	const {
		board,
		other,
		activate,
		focused,
		open,
		options,
		paths,
		groupTabs,
		notices,
	} = await splitFixture(t);
	activate(board);
	const search = {
		isCurrent: () => focused() === board,
		cardUnavailable: true,
	};
	await open(paths[0], false, undefined, search);
	assert.deepEqual(notices, ["searchCardUnavailable"]);
	await open(paths[0], false, undefined, search);
	assert.equal(groupTabs().length, 1);
	assert.deepEqual(notices, [
		"searchCardUnavailable",
		"searchCardUnavailable",
	]);
	notices.length = 0;
	options.stayEmpty = true;
	await open(paths[1], false, undefined, search);
	assert.deepEqual(notices, ["splitOpenFailed"]);
	assert.equal(groupTabs().length, 1);
	assert.equal(focused(), board);
	notices.length = 0;
	options.linkTarget = other;
	await open(paths[0], true, undefined, search);
	assert.equal(focused(), other);
	assert.deepEqual(notices, ["searchCardUnavailable"]);
	notices.length = 0;
	options.failLink = true;
	activate(board);
	await open(paths[0], true, undefined, search);
	assert.deepEqual(notices, ["fileOpenFailed"]);
});

test("Mod+F consumes the shortcut only when the active graph can focus search", async () => {
	let available = true;
	class SearchSurface extends GraphSurface {
		focusSearch() {
			return available;
		}
	}
	const app = { scope: {} };
	const { GridBoardView } = load(app, SearchSurface);
	const view = new GridBoardView(
		{},
		() => "",
		{ layoutStateFor: () => ({}) },
		noSource,
		"Grid Board",
	);
	assert.equal(view.scope.parent, app.scope);
	const { modifiers, handler } = view.scope.bindings.find(
		({ key }) => key === "f",
	);
	assert.deepEqual(modifiers, ["Mod"]);
	await view.onOpen();
	assert.equal(handler(), false);
	available = false;
	assert.equal(handler(), undefined);
	await view.onClose();
	available = true;
	assert.equal(handler(), undefined);
});

test("the graph view passes the preview and commit phases to the renderer during a pending settings write", async (t) => {
	const states = [];
	let actions;
	class LayoutSurface extends GraphSurface {
		constructor(container, callbacks) {
			super(container, callbacks);
			actions = callbacks;
		}
		applyLayoutState(committed, desired, phase, options) {
			states.push([
				phase,
				committed.layoutBalance,
				desired.layoutBalance,
				options,
			]);
		}
	}
	const { GridBoardView, SettingsController } = load({}, LayoutSurface);
	let view;
	const options = {
		collapsedFolders: ["A"],
		foldedFolders: ["B"],
		grid: { enabled: false, exceptions: [], rootCollapsed: false },
		imagePreviews: true,
		showNoteProperties: true,
		notePropertyExceptions: ["A"],
		fileSortOrder: "modified-desc",
	};
	let snapshot = {
		...options,
		language: "en",
		colorOverrides: { light: {}, dark: {} },
		fullTextSearch: true,
		searchExcludedFolders: [],
		splitOnOpen: false,
		shared: true,
		scopeRevision: 0,
		layoutBalance: 0,
		blockSpacing: 112,
		gridColumns: 3,
	};
	const write = Promise.withResolvers();
	let writes = 0;
	const settings = new SettingsController({
		openStore: () => ({
			read: async () => snapshot,
			write: async (patch) => {
				writes++;
				await write.promise;
				snapshot = { ...snapshot, ...patch };
				return snapshot;
			},
			dispose() {},
		}),
		update: () => view?.updateSettings(),
		localize() {},
	});
	await settings.refreshSettings();
	view = new GridBoardView({}, () => "", settings, noSource, "Grid Board");
	t.after(async () => {
		await view.onClose();
		settings.dispose();
	});
	await view.onOpen();
	const value = { layoutBalance: 80, blockSpacing: 112, gridColumns: 3 };
	actions.previewLayoutPreferences(value, "layoutBalance");
	const saving = actions.commitLayoutPreferences(value, "layoutBalance");
	assert.deepEqual(structuredClone(states.slice(1)), [
		["preview", 0, 80, options],
		["commit", 0, 80, options],
	]);
	write.resolve();
	await saving;
	assert.deepEqual(states.at(-1).slice(0, 3), ["idle", 80, 80]);
	assert.equal(writes, 1);
});
