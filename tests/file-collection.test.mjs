import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { posix } from "node:path";
import test from "node:test";
import { Script } from "node:vm";

// Bundle production adapters together and substitute only the host APIs and graph surface.
const { text } = buildSync({
	stdin: {
		contents: `
			export { GridBoardView } from "./obsidian/graph-view";
			export { MoveSelection } from "./layout/move-selection";
			export { FileTransfer } from "./obsidian/file-transfer";
			export { VaultGraphSource } from "./obsidian/vault-graph-source";
			export { SettingsController } from "./settings/controller";
			export { normalizeNotePropertyValue } from "./note-properties";
			export { getTranslator } from "./i18n";
		`,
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
		this.stat = { mtime: 10 };
		this.parent = parent;
	}
	get name() {
		return posix.basename(this.path);
	}
	get extension() {
		return posix.extname(this.name).slice(1);
	}
	get basename() {
		return posix.basename(this.path, posix.extname(this.path));
	}
}

class TFolder {
	constructor(path, children = []) {
		this.path = path;
		this.children = children;
	}
	get name() {
		return posix.basename(this.path);
	}
	isRoot() {
		return this.path === "/";
	}
}

class GraphSurface {
	constructor(_container, actions) {
		this.actions = actions;
	}
	applyLayoutState() {}
	setColorOverrides() {}
	setSearchScope() {}
	setSettingsState() {}
	setSplitOnOpen() {}
	dispose() {}
}

const noSource = { subscribe: () => () => {}, refreshAfterEdit() {} };

function load(
	app,
	GraphRenderer = GraphSurface,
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
			this.bindings ??= [];
			this.bindings.push({ modifiers: [...modifiers], key, handler });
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
					containerEl = {};
					messageEl = { createEl: () => (this.button = {}) };
					constructor(message) {
						app.notices?.push(message);
						app.notice = this;
					}
					hide() {
						this.hidden = true;
					}
				},
				Scope,
				TFile,
				TFolder,
				debounce,
				parseLinktext(link) {
					const hash = link.indexOf("#");
					return hash < 0
						? { path: link, subpath: "" }
						: {
								path: link.slice(0, hash),
								subpath: link.slice(hash),
							};
				},
				...app.obsidian,
			};
		},
	});
	return module.exports;
}

async function folderMenuFixture(
	t,
	{
		copyFails = false,
		atRoot = false,
		openFails = false,
		native = false,
		deferMenuHide = false,
	} = {},
) {
	const root = new TFolder("/");
	const folder = Object.assign(new TFolder("A"), { parent: root });
	const empty = Object.assign(new TFolder("A/Empty"), { parent: folder });
	const attachment = new TFile("A/image.png", folder);
	folder.children.push(empty, attachment);
	const entries = new Map(
		[
			root,
			folder,
			empty,
			attachment,
			new TFolder("A 1"),
			new TFile("A/Без названия 1.md", folder),
			new TFolder("A/Без названия 1"),
		].map((entry) => [entry.path, entry]),
	);
	const mutations = [];
	const events = [];
	const opened = [];
	const revealed = [];
	const onCreate = new Set();
	const onOpen = new Set();
	let actions;
	let menu;
	let dialog;
	let dialogsOpened = 0;
	class Menu {
		items = new Map();
		setUseNativeMenu() {
			return this;
		}
		addItem(build) {
			let title;
			build({
				setTitle(value) {
					title = value;
					return this;
				},
				setSection() {
					return this;
				},
				setIcon() {
					return this;
				},
				setWarning() {
					return this;
				},
				onClick: (run) => this.items.set(title, run),
			});
		}
		onHide(run) {
			this.finished = run;
		}
		hide() {
			if (!deferMenuHide) {
				this.finished();
			}
		}
		showAtPosition() {
			menu = this;
		}
	}
	class Element {
		createEl(tag, options) {
			const element = new Element();
			if (tag === "form" || tag === "input") {
				dialog[tag] = element;
			}
			if (tag === "button") {
				element.type = options?.attr?.type ?? "submit";
				dialog.buttons.push(element);
			}
			element.textContent = options?.text ?? "";
			(this.children ??= []).push(element);
			return element;
		}
		addEventListener(event, listener) {
			this[event] = listener;
		}
		focus() {}
		select() {}
	}
	class Modal {
		modalEl = { addClass() {} };
		contentEl = new Element();
		buttons = [];
		constructor() {
			dialog = this;
			dialogsOpened++;
		}
		setTitle() {}
		setCloseCallback(run) {
			this.onClose = run;
		}
		open() {}
		close() {
			dialog = undefined;
			this.onClose();
		}
	}
	const notices = [];
	const app = {
		notices,
		obsidian: { Menu, Modal },
		metadataCache: { getFirstLinkpathDest: () => null },
		workspace: {
			trigger(name, eventMenu, target, source) {
				events.push([name, eventMenu, target, source]);
				if (native) {
					for (const [extension, icon] of [
						["canvas", "lucide-layout-dashboard"],
						["base", "lucide-layout-list"],
					]) {
						eventMenu.addItem((item) =>
							item
								.setSection("action-primary")
								.setIcon(icon)
								.setTitle(extension)
								.onClick(async () => {
									const background = new TFile(
										`A/background.${extension}`,
										folder,
									);
									const created = new TFile(
										`A/created.${extension}`,
										folder,
									);
									for (const listener of onCreate) {
										listener(background);
										listener(created);
									}
									for (const listener of onOpen) {
										listener(created);
									}
								}),
						);
					}
				}
			},
			on(_event, listener) {
				onOpen.add(listener);
				return listener;
			},
			offref: (listener) => onOpen.delete(listener),
			getActiveFile: () => null,
			getLeaf() {
				return {
					openFile: async (file) => {
						if (openFails) {
							throw new Error("opening failed");
						}
						opened.push(file.path);
					},
				};
			},
		},
		fileManager: {
			async renameFile(target, path) {
				mutations.push(["rename", target.path, path]);
			},
		},
		vault: {
			configDir: "Config",
			on(_event, listener) {
				onCreate.add(listener);
				return listener;
			},
			offref: (listener) => onCreate.delete(listener),
			getRoot: () => root,
			getAbstractFileByPath: (path) => entries.get(path),
			getFileByPath: (path) => entries.get(path),
			getFolderByPath: (path) => entries.get(path),
			async createBinary(path, bytes) {
				assert.ok(!entries.has(path));
				mutations.push(["binary", path, new Uint8Array(bytes)[0]]);
				const file = new TFile(path, entries.get(posix.dirname(path)));
				entries.set(path, file);
				return file;
			},
			async create(path, data) {
				assert.ok(!entries.has(path));
				mutations.push(["create", path, data]);
				const created = new TFile(
					path,
					entries.get(posix.dirname(path)),
				);
				entries.set(path, created);
				return created;
			},
			async createFolder(path) {
				assert.ok(!entries.has(path));
				mutations.push(["mkdir", path]);
				const created = new TFolder(path);
				entries.set(path, created);
				return created;
			},
			async copy(source, destination) {
				if (copyFails) {
					throw new Error("copy failed");
				}
				assert.ok(entries.has(source.path));
				assert.ok(!entries.has(destination));
				mutations.push(["copy", source.path, destination]);
				const copy = new TFile(
					destination,
					entries.get(posix.dirname(destination)),
				);
				entries.set(destination, copy);
				return copy;
			},
			adapter: {
				exists: async (path) => entries.has(path),
			},
		},
	};
	const { GridBoardView, getTranslator, FileTransfer, MoveSelection } = load(
		app,
		class extends GraphSurface {
			constructor(container, callbacks) {
				super(container, callbacks);
				actions = callbacks;
			}
			captureCreationReveal(refresh) {
				return (target) => {
					refresh();
					revealed.push({ ...target, after: mutations.length });
				};
			}
			capturePanReveal(refresh) {
				return (targets) => {
					refresh();
					revealed.push({
						targets: Array.from(targets, (target) => ({
							...target,
						})),
						after: mutations.length,
					});
				};
			}
		},
	);
	const russian = getTranslator("ru", "en");
	const transfers = new FileTransfer(app, (key, params) =>
		params ? JSON.stringify(params) : key,
	);
	t.after(() => transfers.dispose());
	const pendingPathChanges = [];
	const view = new GridBoardView(
		{},
		(key) =>
			key === "untitledGraphNote" || key === "untitledGraphFolder"
				? russian(key)
				: key,
		{ layoutStateFor: () => ({}) },
		{ ...noSource, pendingPathChanges },
		"Grid Board",
		undefined,
		transfers,
	);
	t.after(() => view.onClose());
	await view.onOpen();
	const openMenu = (
		anchor = { x: 10, y: 20 },
		target = atRoot
			? { kind: "root" }
			: { kind: "folder", path: folder.path },
	) => {
		actions.contextMenu(target, anchor);
		return menu;
	};
	openMenu();
	return {
		app,
		actions,
		entries,
		transfers,
		MoveSelection,
		pendingPathChanges,
		selection: (...targets) => new MoveSelection(targets[0], targets),
		report: () =>
			dialog?.contentEl.children
				.slice(0, -1)
				.map((item) => item.textContent),
		details: () =>
			dialog?.contentEl.children
				.at(-1)
				.children.map((item) => item.textContent),
		folder,
		root,
		menu,
		openMenu,
		closeView: () => view.onClose(),
		events,
		mutations,
		notices,
		opened,
		revealed,
		observerCount: () => onCreate.size + onOpen.size,
		dialogsOpened: () => dialogsOpened,
		cancel: () => dialog.close(),
		async submit(name) {
			dialog.input.value = name;
			dialog.form.submit({ preventDefault() {} });
			await new Promise((resolve) => setImmediate(resolve));
		},
		async pressEnter(name) {
			dialog.input.value = name;
			const button = dialog.buttons.find(
				(item) => item.type === "submit",
			);
			button?.click?.();
			if (button && dialog) {
				dialog.form.submit({ preventDefault() {} });
			}
			await new Promise((resolve) => setImmediate(resolve));
		},
	};
}

test("hover ownership follows asynchronous Obsidian menu dismissal and view teardown", async (t) => {
	const { openMenu, closeView } = await folderMenuFixture(t, {
		deferMenuHide: true,
	});
	const events = [];
	const openHover = (name) =>
		openMenu({
			x: 10,
			y: 20,
			holdHover() {
				events.push(`hold ${name}`);
				return () => events.push(`release ${name}`);
			},
		});
	const first = openHover("first");
	first.hide();
	assert.deepEqual(events, ["hold first"]);
	const second = openHover("second");
	first.finished();
	assert.deepEqual(events, ["hold first", "release first", "hold second"]);
	second.finished();
	const third = openHover("third");
	await closeView();
	third.finished();
	assert.deepEqual(events, [
		"hold first",
		"release first",
		"hold second",
		"release second",
		"hold third",
		"release third",
	]);
});

test("the folder menu immediately creates and opens notes and numbers both kinds of entries", async (t) => {
	const { menu, events, folder, mutations, opened, dialogsOpened } =
		await folderMenuFixture(t);
	assert.ok(menu.items.has("deleteGraphItem"));
	assert.deepEqual(events, [
		["file-menu", menu, folder, "file-explorer-context-menu"],
	]);
	const createNote = menu.items.get("newFolderNote");
	const createFolder = menu.items.get("newSubfolder");
	await Promise.all([
		createNote(),
		createNote(),
		createFolder(),
		createFolder(),
	]);
	assert.deepEqual(mutations, [
		["create", "A/Без названия.md", ""],
		["create", "A/Без названия 2.md", ""],
		["mkdir", "A/Без названия"],
		["mkdir", "A/Без названия 2"],
	]);
	assert.deepEqual(opened, ["A/Без названия.md", "A/Без названия 2.md"]);
	assert.equal(dialogsOpened(), 0);
});

test("deletion reveals the original parent only after the selected file or folder disappears", async (t) => {
	const { app, openMenu, entries, revealed } = await folderMenuFixture(t);
	for (const [kind, path] of [
		["file", "A/image.png"],
		["folder", "A/Empty"],
	]) {
		const remove = openMenu(undefined, { kind, path }).items.get(
			"deleteGraphItem",
		);
		const before = revealed.length;
		app.fileManager.promptForDeletion = async () => false;
		await remove();
		app.fileManager.promptForDeletion = async () => true;
		await remove();
		assert.equal(revealed.length, before);
		app.fileManager.promptForDeletion = async (target) => {
			entries.delete(path);
			target.parent = null;
			return true;
		};
		await remove();
		assert.equal(revealed.length, before + 1);
		assert.deepEqual(revealed.at(-1).targets, [
			{ kind: "folder", path: "A" },
		]);
	}
});

test("a failed deletion or replacement parent cannot move the camera", async (t) => {
	const { app, openMenu, entries, revealed, notices } =
		await folderMenuFixture(t);
	const path = "A/image.png";
	const remove = openMenu(undefined, { kind: "file", path }).items.get(
		"deleteGraphItem",
	);
	app.fileManager.promptForDeletion = async () => {
		throw new Error("failed");
	};
	await remove();
	assert.deepEqual(notices, ["graphItemDeletionFailed"]);
	app.fileManager.promptForDeletion = async () => {
		entries.delete(path);
		entries.set("A", new TFolder("A"));
		return true;
	};
	await remove();
	assert.deepEqual(revealed, []);
});

test("the root menu creates at the vault root and offers no operations on the root itself", async (t) => {
	const { menu, root, events, mutations, dialogsOpened } =
		await folderMenuFixture(t, { atRoot: true });
	assert.ok(menu, "the canvas did not open a menu");
	assert.deepEqual([...menu.items.keys()], ["newFolderNote", "newSubfolder"]);
	assert.deepEqual(events, [
		["file-menu", menu, root, "file-explorer-context-menu"],
	]);
	await menu.items.get("newFolderNote")();
	await menu.items.get("newSubfolder")();
	assert.deepEqual(mutations, [
		["create", "Без названия.md", ""],
		["mkdir", "Без названия"],
	]);
	assert.equal(dialogsOpened(), 0);
});

test("failed opening keeps the new note and reports the error", async (t) => {
	const { menu, mutations, notices } = await folderMenuFixture(t, {
		openFails: true,
	});
	await menu.items.get("newFolderNote")();
	assert.deepEqual(mutations, [["create", "A/Без названия.md", ""]]);
	assert.deepEqual(notices, ["folderItemActionFailed"]);
});

test("folder rename leaves the original intact on cancellation or a name collision", async (t) => {
	const { menu, mutations, cancel, submit, notices } =
		await folderMenuFixture(t);
	menu.items.get("renameGraphFolder")();
	cancel();
	assert.deepEqual(mutations, []);
	menu.items.get("renameGraphFolder")();
	await submit(".Hidden");
	assert.deepEqual(mutations, []);
	await submit("A 1");
	assert.deepEqual(mutations, []);
	assert.deepEqual(notices, ["invalidFolderItemName", "folderItemNameTaken"]);
	await submit("Renamed");
	assert.deepEqual(mutations, [["rename", "A", "Renamed"]]);
});

test("Enter in the folder name field confirms the rename", async (t) => {
	const { menu, mutations, pressEnter } = await folderMenuFixture(t);
	menu.items.get("renameGraphFolder")();
	await pressEnter("Renamed");
	assert.deepEqual(mutations, [["rename", "A", "Renamed"]]);
});

test("folder duplication reveals the first free sibling after copying its empty child and attachment", async (t) => {
	const { menu, mutations, revealed } = await folderMenuFixture(t);
	await menu.items.get("duplicateGraphFolder")();
	assert.deepEqual(mutations, [
		["mkdir", "A 2"],
		["mkdir", "A 2/Empty"],
		["copy", "A/image.png", "A 2/image.png"],
	]);
	assert.deepEqual(revealed, [{ kind: "folder", path: "A 2", after: 3 }]);
});

test("native creation reveals only the matching created and opened Canvas or Base", async (t) => {
	const { menu, revealed, observerCount } = await folderMenuFixture(t, {
		native: true,
	});
	assert.equal(observerCount(), 0);
	await menu.items.get("canvas")();
	await menu.items.get("base")();
	assert.deepEqual(revealed, [
		{ kind: "file", path: "A/created.canvas", after: 0 },
		{ kind: "file", path: "A/created.base", after: 0 },
	]);
	assert.equal(observerCount(), 0);
});

test("simultaneous duplication reserves distinct sibling folders", async (t) => {
	const { menu, mutations } = await folderMenuFixture(t);
	const duplicate = menu.items.get("duplicateGraphFolder");
	await Promise.all([duplicate(), duplicate()]);
	assert.deepEqual(
		mutations.filter(([action]) => action === "copy"),
		[
			["copy", "A/image.png", "A 2/image.png"],
			["copy", "A/image.png", "A 3/image.png"],
		],
	);
});

test("a failed folder copy preserves completed descendants and reports the partial copy", async (t) => {
	const { menu, mutations, notices, revealed } = await folderMenuFixture(t, {
		copyFails: true,
	});
	await menu.items.get("duplicateGraphFolder")();
	assert.deepEqual(mutations, [
		["mkdir", "A 2"],
		["mkdir", "A 2/Empty"],
	]);
	assert.deepEqual(notices, ["incompleteFolderCopy"]);
	assert.deepEqual(revealed, []);
});

function droppedFile(name, value = 0) {
	return { name, arrayBuffer: async () => Uint8Array.of(value).buffer };
}

function droppedDirectory(name, ...batches) {
	return {
		name,
		isDirectory: true,
		createReader() {
			let page = 0;
			return {
				readEntries(resolve, reject) {
					const batch = batches[page++];
					if (batch instanceof Error) {
						reject(batch);
					} else {
						resolve(batch ?? []);
					}
				},
			};
		},
	};
}

function droppedItems(...entries) {
	return {
		items: entries.map((entry) => ({
			kind: "file",
			webkitGetAsEntry: () => entry,
		})),
	};
}

test("a dropped tree snapshots every directory page, skips hidden branches and keeps empty folders after the tab closes", async (t) => {
	const { app, actions, mutations, notices, closeView, entries, report } =
		await folderMenuFixture(t);
	let hiddenOpened = false;
	const hidden = droppedDirectory(".private");
	hidden.createReader = () => {
		hiddenOpened = true;
	};
	const files = Array.from({ length: 100 }, (_, i) =>
		droppedFile(String(i), i),
	);
	const data = droppedItems(
		droppedDirectory("A", files, [
			hidden,
			droppedFile("THUMBS.DB"),
			droppedFile("desktop.ini"),
			droppedDirectory("Empty", [droppedFile(".ignored")]),
			{
				name: "last.xyz",
				isFile: true,
				isDirectory: false,
				file: (resolve) => resolve(droppedFile("last.xyz", 255)),
			},
		]),
		droppedDirectory("Config"),
		droppedFile("other"),
	);
	const finished = Promise.withResolvers();
	const original = app.vault.createBinary;
	app.vault.createBinary = async (path, bytes) => {
		const file = await original(path, bytes);
		if (path === "other") {
			finished.resolve();
		}
		return file;
	};
	actions.importFiles(data, "/");
	data.items.length = 0;
	await closeView();
	await finished.promise;
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(hiddenOpened, false);
	assert.ok(entries.has("A 2/Empty"));
	assert.deepEqual(mutations.slice(-2), [
		["binary", "A 2/last.xyz", 255],
		["binary", "other", 0],
	]);
	assert.equal(mutations.length, 104);
	assert.deepEqual(notices, ["transferCopied"]);
	app.notice.button.onclick({ stopPropagation() {} });
	assert.equal(report()[1], "transferLinks");
	assert.deepEqual(JSON.parse(report()[0]), {
		path: "/",
		files: 102,
		folders: 2,
		skipped: 5,
		errors: 0,
	});
});

test("a later directory read failure keeps earlier pages and reports the incomplete folder", async (t) => {
	const { app, transfers, mutations, notices, details } =
		await folderMenuFixture(t);
	await transfers.importFiles(
		droppedItems(
			droppedDirectory("Partial", [droppedFile("first", 7)], new Error()),
			droppedDirectory("Empty"),
			droppedFile("last", 8),
		),
		"/",
	);
	assert.deepEqual(mutations, [
		["mkdir", "Partial"],
		["binary", "Partial/first", 7],
		["mkdir", "Empty"],
		["binary", "last", 8],
	]);
	assert.deepEqual(notices, ["transferPartial"]);
	app.notice.button.onclick({ stopPropagation() {} });
	assert.deepEqual(details(), ["Partial — transferReadError"]);
});

test("a fully filtered drop reports immediately while an earlier clean import waits", async (t) => {
	const { app, transfers, notices, mutations } = await folderMenuFixture(t);
	const started = Promise.withResolvers();
	const pending = Promise.withResolvers();
	const visible = droppedFile("visible.md");
	visible.arrayBuffer = () => {
		started.resolve();
		return pending.promise;
	};
	const writing = transfers.importFiles(droppedItems(visible), "A");
	await started.promise;
	const filtered = transfers.importFiles(
		droppedItems(droppedFile(".hidden")),
		"A",
	);
	try {
		await new Promise((resolve) => setImmediate(resolve));
		assert.deepEqual(mutations, []);
		assert.deepEqual(notices, ["transferEmpty"]);
		assert.ok(app.notice.button);
	} finally {
		pending.resolve(Uint8Array.of(0).buffer);
		await Promise.all([writing, filtered]);
	}
	assert.deepEqual(mutations, [["binary", "A/visible.md", 0]]);
	assert.equal(notices.at(-1), "transferCopied");
	assert.equal(app.notice.button, undefined);
});

test("an empty import reports lost destinations but stays silent after unload", async (t) => {
	for (const unload of [false, true]) {
		const { app, entries, transfers, notices, details } =
			await folderMenuFixture(t);
		const drop = transfers.importFiles(
			droppedItems(droppedFile(".hidden")),
			"A",
		);
		if (unload) {
			transfers.dispose();
		} else {
			entries.delete("A");
		}
		await drop;
		assert.deepEqual(notices, unload ? [] : ["transferFailed"]);
		if (!unload) {
			app.notice.button.onclick({ stopPropagation() {} });
			assert.ok(details().includes("A — transferDestinationLost"));
		}
	}
});

test("import details use the language at opening for both issues and renames", async (t) => {
	const { app, details, report, notices } = await folderMenuFixture(t);
	const { FileTransfer, getTranslator } = load(app);
	let translate = getTranslator("ru", "ru");
	const transfers = new FileTransfer(app, (...args) => translate(...args));
	t.after(() => transfers.dispose());
	await transfers.importFiles(
		droppedItems(droppedFile(".hidden"), droppedFile("image.png")),
		"A",
	);
	assert.deepEqual(notices, [translate("transferCopied")]);
	translate = getTranslator("en", "en");
	app.notice.button.onclick({ stopPropagation() {} });
	assert.equal(report()[1], translate("transferLinks"));
	assert.deepEqual(details(), [
		`.hidden — ${translate("transferSkipped")}`,
		`image.png — ${translate("transferRenamed", { path: "A/image 1.png" })}`,
	]);
});

test("one failed move and one numbered move among existing pins both have details", async (t) => {
	const { app, entries, selection, transfers, notices, details } =
		await folderMenuFixture(t);
	const source = { kind: "file", path: "A/image.png" };
	const sibling = { kind: "file", path: "image.png" };
	entries.set(sibling.path, new TFile(sibling.path, entries.get("/")));
	await transfers.captureMove(selection(source, sibling))("/");
	assert.deepEqual(notices, ["transferMoved"]);
	app.notice.button.onclick({ stopPropagation() {} });
	assert.deepEqual(details(), ['A/image.png — {"path":"image 1.png"}']);

	const move = transfers.captureMove(selection(sibling));
	entries.delete(sibling.path);
	await move("A");
	assert.equal(notices.at(-1), "transferMoveError");
	app.notice.button.onclick({ stopPropagation() {} });
	assert.deepEqual(details(), ["image.png — transferMoveError"]);
});

test("numbering keeps other original names free and preserves binary contents and extension case across simultaneous imports", async (t) => {
	const { folder, transfers, mutations, entries, menu } =
		await folderMenuFixture(t);
	folder.children.push(new TFile("A/é.v2.PDF", folder));
	entries.set("A/e\u0301.v2 2.PDF", new TFolder("A/e\u0301.v2 2.PDF"));
	await Promise.all([
		transfers.importFiles(
			{
				items: [],
				files: [
					droppedFile("e\u0301.v2.PDF", 50),
					droppedFile("é.v2 1.PDF", 5),
				],
			},
			"A",
		),
		transfers.importFiles(
			droppedItems(droppedFile("Без названия.md", 8)),
			"A",
		),
		menu.items.get("newFolderNote")(),
	]);
	assert.ok(
		mutations.some(
			([, path, value]) => path === "A/e\u0301.v2 3.PDF" && value === 50,
		),
	);
	assert.ok(
		mutations.some(
			([, path, value]) => path === "A/é.v2 1.PDF" && value === 5,
		),
	);
	assert.ok(
		entries.has("A/Без названия.md") && entries.has("A/Без названия 2.md"),
	);
});

test("failed reads, writes and unreadable folders leave their siblings and one actionable report", async (t) => {
	const { app, transfers, notices, mutations, report, details, entries } =
		await folderMenuFixture(t);
	const failed = new Error("raw error with absolute path");
	const broken = droppedFile("broken");
	broken.arrayBuffer = () => Promise.reject(failed);
	const write = app.vault.createBinary;
	app.vault.createBinary = (path, bytes) =>
		path === "A/busy" ? Promise.reject(failed) : write(path, bytes);
	const lookup = app.vault.getFileByPath;
	app.vault.getFileByPath = (path) =>
		path === "A/last" ? null : lookup(path);
	await transfers.importFiles(
		droppedItems(
			broken,
			droppedFile("busy"),
			droppedDirectory("bad", failed),
			droppedFile("../invalid"),
			droppedFile("last"),
		),
		"A",
	);
	assert.deepEqual(mutations, [["binary", "A/last", 0]]);
	assert.ok(entries.has("A/last"));
	assert.deepEqual(notices, ["transferPartial"]);
	app.notice.button.onclick({ stopPropagation() {} });
	assert.ok(app.notice.hidden);
	assert.deepEqual(JSON.parse(report()[0]), {
		path: "A",
		files: 1,
		folders: 0,
		skipped: 0,
		errors: 4,
	});
	assert.deepEqual(details().sort(), [
		"? — transferInvalid",
		"A/last — transferNotIndexed",
		"bad — transferReadError",
		"broken — transferReadError",
		"busy — transferWriteError",
	]);
	transfers.dispose();
	assert.equal(details(), undefined);
});

test("replacing the destination during a read or unloading cancels pending writes", async (t) => {
	for (const unload of [false, true]) {
		const { transfers, entries, mutations, notices } =
			await folderMenuFixture(t);
		const first = droppedFile("first");
		first.arrayBuffer = async () => {
			if (unload) {
				transfers.dispose();
			} else {
				entries.set("A", new TFolder("A"));
			}
			return new ArrayBuffer(0);
		};
		await transfers.importFiles(
			droppedItems(first, droppedFile("next")),
			"A",
		);
		assert.deepEqual(mutations, []);
		assert.deepEqual(notices, unload ? [] : ["transferFailed"]);
	}
});

test("a mixed drop reveals only successful top-level paths after the last write", async (t) => {
	const { actions, revealed } = await folderMenuFixture(t);
	actions.importFiles(
		droppedItems(
			droppedDirectory("A", [droppedFile("inside.md")]),
			droppedDirectory("unreadable", new Error()),
			droppedFile(".hidden"),
			droppedFile("new.md"),
		),
		"/",
	);
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(revealed, [
		{
			targets: [
				{ kind: "folder", path: "A 2" },
				{ kind: "file", path: "new.md" },
			],
			after: 3,
		},
	]);
});

test("note drops reveal the receiving folder once, including a numbered move and an imported group", async (t) => {
	const { actions, entries, selection, revealed, mutations } =
		await folderMenuFixture(t);
	const note = { kind: "file", path: "Plan.md" };
	entries.set(note.path, new TFile(note.path, entries.get("/")));
	entries.set("A/Plan.md", new TFile("A/Plan.md", entries.get("A")));
	actions.beginMove(selection(note))("A");
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(mutations, [["rename", "Plan.md", "A/Plan 1.md"]]);
	actions.importFiles(
		droppedItems(droppedFile("One.md"), droppedFile("Two.MD")),
		"A/Empty",
	);
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(revealed, [
		{ targets: [{ kind: "folder", path: "A" }], after: 1 },
		{ targets: [{ kind: "folder", path: "A/Empty" }], after: 3 },
	]);
});

test("pending scene and vault changes exclude replaced and missing pins before a drag", async (t) => {
	const {
		app,
		actions,
		MoveSelection,
		pendingPathChanges,
		mutations,
		notices,
		details,
	} = await folderMenuFixture(t);
	const source = { kind: "file", path: "A/image.png" };
	const renamed = { kind: "folder", path: "A/Empty" };
	const replaced = { kind: "file", path: "A/Без названия 1.md" };
	const missing = { kind: "file", path: "A/gone.md" };
	const group = new MoveSelection(
		source,
		[source, renamed, replaced, missing],
		[{ target: renamed, newPath: "Elsewhere" }],
	);
	pendingPathChanges.push({ target: replaced });
	actions.beginMove(group)("/");
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(mutations, [["rename", source.path, "image.png"]]);
	assert.deepEqual(notices, ["transferMovePartial"]);
	app.notice.button.onclick({ stopPropagation() {} });
	assert.deepEqual(details(), [
		"A/Empty — transferMoveError",
		"A/Без названия 1.md — transferMoveError",
		"A/gone.md — transferMoveError",
	]);
});

test("a stale dragged pin or its carrying branch cannot start a move of other pins", async (t) => {
	const { app, actions, selection, pendingPathChanges, notices, details } =
		await folderMenuFixture(t);
	const source = { kind: "file", path: "A/image.png" };
	const parent = { kind: "folder", path: "A" };
	const other = { kind: "folder", path: "A 1" };
	pendingPathChanges.push({ target: source });
	assert.equal(actions.beginMove(selection(source, other)), undefined);
	assert.equal(
		actions.beginMove(selection(source, parent, other)),
		undefined,
	);
	assert.deepEqual(notices, ["transferMoveError", "transferMoveError"]);
	app.notice.button.onclick({ stopPropagation() {} });
	assert.deepEqual(details(), ["A — transferMoveError"]);
});

test("a nested pin replaced during name selection prevents moving only its outermost branch", async (t) => {
	const { app, entries, selection, transfers, mutations, notices } =
		await folderMenuFixture(t);
	const nested = { kind: "file", path: "A/Empty/pin.md" };
	const child = entries.get("A/Empty");
	entries.set(nested.path, new TFile(nested.path, child));
	entries.set("B", new TFolder("B"));
	const move = transfers.captureMove(
		selection(
			{ kind: "folder", path: "A 1" },
			nested,
			{ kind: "folder", path: child.path },
			{ kind: "folder", path: "A" },
		),
	);
	app.vault.adapter.exists = async (path) => {
		if (path === "B/A") {
			entries.set(nested.path, new TFile(nested.path, child));
		}
		return false;
	};
	await move("B");
	assert.deepEqual(mutations, [["rename", "A 1", "B/A 1"]]);
	assert.deepEqual(notices, ["transferMovePartial"]);
});

test("a failed note in a pinned group does not redirect the camera away from a moved attachment", async (t) => {
	const { actions, entries, selection, revealed } =
		await folderMenuFixture(t);
	const note = { kind: "file", path: "A/Plan.md" };
	entries.set(note.path, new TFile(note.path, entries.get("A")));
	const move = actions.beginMove(
		selection(note, { kind: "file", path: "A/image.png" }),
	);
	entries.delete(note.path);
	move("A/Empty");
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(revealed, [
		{ targets: [{ kind: "file", path: "A/Empty/image.png" }], after: 1 },
	]);
});

test("an internal move uses the original object and ignores no-ops, descendants and replaced files", async (t) => {
	const {
		actions,
		entries,
		folder,
		transfers,
		selection,
		mutations,
		notices,
		revealed,
	} = await folderMenuFixture(t);
	const target = { kind: "file", path: "A/image.png" };
	const folderMove = transfers.captureMove(
		selection({ kind: "folder", path: "A" }),
	);
	await folderMove("/");
	await folderMove("A");
	await folderMove("A/Empty");
	await transfers.captureMove(selection(target))("A");
	const stale = transfers.captureMove(selection(target));
	entries.set(target.path, new TFile(target.path, folder));
	await stale("/");
	assert.deepEqual(mutations, []);
	assert.deepEqual(notices, ["transferMoveError"]);
	entries.set("image.png", new TFolder("image.png"));
	actions.beginMove(selection(target))("/");
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(mutations, [["rename", "A/image.png", "image 1.png"]]);
	assert.deepEqual(revealed, [
		{
			targets: [{ kind: "file", path: "image 1.png" }],
			after: 1,
		},
	]);
	assert.deepEqual(JSON.parse(notices.at(-1)), { name: "image 1.png" });
});

test("a folder move numbers a newly claimed name and stops if the target is replaced during lookup", async (t) => {
	const { app, entries, transfers, selection, mutations } =
		await folderMenuFixture(t);
	const move = transfers.captureMove(
		selection({ kind: "folder", path: "A" }),
	);
	entries.set("B", new TFolder("B"));
	app.vault.adapter.exists = async (path) => {
		if (path === "B/A") {
			entries.set(path, new TFolder(path));
		}
		return false;
	};
	const moved = await move("B");
	assert.deepEqual({ ...moved[0] }, { kind: "folder", path: "B/A 1" });
	assert.deepEqual(mutations, [["rename", "A", "B/A 1"]]);
	const moveFile = transfers.captureMove(
		selection({
			kind: "file",
			path: "A/image.png",
		}),
	);
	app.vault.adapter.exists = async () => {
		entries.set("B", new TFolder("B"));
		return false;
	};
	assert.equal((await moveFile("B")).length, 0);
	assert.equal(mutations.length, 1);
});

test("moving pins keeps nested pins inside their folder and reveals the group once", async (t) => {
	const {
		actions,
		entries,
		transfers,
		selection,
		mutations,
		notices,
		revealed,
	} = await folderMenuFixture(t);
	const group = selection(
		{ kind: "file", path: "A/image.png" },
		{ kind: "folder", path: "A/Empty" },
		{ kind: "folder", path: "A" },
		{ kind: "folder", path: "A 1" },
	);
	await transfers.captureMove(group)("A/Empty");
	await transfers.captureMove(group)("A 1");
	assert.deepEqual(mutations, []);
	entries.set("B", new TFolder("B"));
	actions.beginMove(group)("B");
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(mutations, [
		["rename", "A", "B/A"],
		["rename", "A 1", "B/A 1"],
	]);
	assert.deepEqual(revealed, [
		{
			targets: [
				{ kind: "folder", path: "B/A" },
				{ kind: "folder", path: "B/A 1" },
			],
			after: 2,
		},
	]);
	assert.deepEqual(notices, ["transferMoved"]);
});

test("gathering pins skips existing siblings, reserves names and continues past a replaced file", async (t) => {
	const { app, entries, transfers, selection, mutations, notices, details } =
		await folderMenuFixture(t);
	const paths = [
		"image.png",
		"A/image.png",
		"A/old.md",
		"A/Empty/image.png",
		"A/image 1.png",
	];
	for (const path of paths) {
		entries.set(
			path,
			new TFile(
				path,
				entries.get(path.includes("/") ? posix.dirname(path) : "/"),
			),
		);
	}
	const move = transfers.captureMove(
		selection(...paths.map((path) => ({ kind: "file", path }))),
	);
	entries.set("A/old.md", new TFile("A/old.md", entries.get("A")));
	const result = await move("/");
	assert.deepEqual(mutations, [
		["rename", "A/image.png", "image 2.png"],
		["rename", "A/Empty/image.png", "image 3.png"],
		["rename", "A/image 1.png", "image 1.png"],
	]);
	assert.deepEqual(
		Array.from(result, (item) => item.path),
		["image 2.png", "image 3.png", "image 1.png"],
	);
	assert.deepEqual(notices, ["transferMovePartial"]);
	app.notice.button.onclick({ stopPropagation() {} });
	assert.deepEqual(details(), [
		"A/old.md — transferMoveError",
		'A/image.png — {"path":"image 2.png"}',
		'A/Empty/image.png — {"path":"image 3.png"}',
	]);
});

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
	class GraphRenderer extends GraphSurface {
		constructor(container, callbacks) {
			super(container, callbacks);
			actions = callbacks;
		}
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
			subpaths: [],
			async openFile(file, { active: activate, eState }) {
				await options.beforeOpen?.(file);
				viewState = { type: "file", state: { file: file.path } };
				if (eState?.subpath) {
					leaf.subpaths.push(eState.subpath);
				}
				if (activate) {
					active = leaf;
				}
			},
			setEphemeralState({ subpath }) {
				leaf.subpaths.push(subpath);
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
		metadataCache: {
			getFirstLinkpathDest(link, source) {
				const path = link
					? posix.join(posix.dirname(source), link)
					: source;
				return files.get(path) ?? files.get(`${path}.md`) ?? null;
			},
		},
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
		new GridBoardView(leaf, (key) => key, settings, noSource, "Grid Board");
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
		openProperty: (target, source, mod = false) => {
			actions.openPropertyLink(target, source, mod);
			return new Promise((resolve) => setImmediate(resolve));
		},
	};
}

test("release notes survive late settings and reopening until explicitly dismissed", async (t) => {
	const version = "1.2.0";
	const en = ["Show note properties."];
	const ru = ["Показывайте свойства заметок."];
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
		settingsReady: false,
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
		notes: { version, language: "ru", points: ru },
		autoShow: false,
	});

	Object.assign(settings, {
		settingsReady: true,
		dismissedReleaseNotesVersion: "1.1.0",
	});
	view.updateSettings();
	assert.equal(surface.notice.notes.points, ru);
	await view.onClose();
	settings.language = "ja";
	await view.onOpen();
	assert.deepEqual(structuredClone(surface.notice), {
		notes: { version, language: "en", points: en },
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
	assert.deepEqual(structuredClone(surface.notice), {
		notes: { version, language: "en", points: en },
		autoShow: false,
	});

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

test("split opening deduplicates rapid clicks and restores its group after the first tab closes", async () => {
	const {
		view,
		paths,
		open,
		groupTabs,
		splits,
		revealed,
		active,
		addOutline,
		restoreView,
	} = splitFixture();
	const [first, second, pdf, image] = paths;
	await view.onOpen();
	await Promise.all([
		open(first),
		open(first),
		open(second),
		open(pdf),
		open(image),
	]);
	assert.equal(splits.length, 1);
	assert.deepEqual(
		groupTabs().map((leaf) => leaf.getViewState().state.file),
		paths,
	);

	const [original, existing] = groupTabs();
	original.detach();
	const outline = addOutline(first);
	const restoredView = await restoreView(view);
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
	const staleView = await restoreView(restoredView);
	await open(first);
	assert.equal(splits.length, 2);
	assert.equal(active(), groupTabs()[0]);
	await staleView.onClose();
});

test("property links reuse the right group and keep native navigation when appropriate", async (t) => {
	const {
		view,
		openProperty,
		groupTabs,
		active,
		splits,
		existingOpens,
		settings,
	} = splitFixture();
	t.after(() => view.onClose());
	await view.onOpen();
	const source = "B/Plan.md";
	await Promise.all([
		openProperty("../A/Plan#Sprint", source),
		openProperty("../A/Plan#^decision", source),
	]);
	assert.equal(splits.length, 1);
	assert.equal(groupTabs().length, 1);
	const [target] = groupTabs();
	assert.equal(target.getViewState().state.file, "A/Plan.md");
	assert.deepEqual(target.subpaths, ["#Sprint", "#^decision"]);
	assert.equal(active(), target);

	await openProperty("#Summary", source);
	await openProperty("#^local-block", source);
	const local = groupTabs()[1];
	assert.equal(local.getViewState().state.file, source);
	assert.deepEqual(local.subpaths, ["#Summary", "#^local-block"]);
	assert.equal(active(), local);

	await openProperty("../A/Plan#Sprint", source, true);
	await openProperty("Missing#Heading", source);
	settings.splitOnOpen = false;
	await openProperty("#^decision", source);
	assert.deepEqual(existingOpens, [
		["../A/Plan#Sprint", source, true],
		["Missing#Heading", source, false],
		["#^decision", source, false],
	]);
	assert.equal(splits.length, 1);
	assert.equal(groupTabs().length, 2);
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
	const [{ modifiers, key, handler }] = view.scope.bindings;
	assert.deepEqual([modifiers, key], [["Mod"], "f"]);
	await view.onOpen();
	assert.equal(handler(), false);
	available = false;
	assert.equal(handler(), undefined);
	await view.onClose();
	available = true;
	assert.equal(handler(), undefined);
});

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

test("cached Markdown properties update summaries independently from the layout snapshot", (t) => {
	const note = new TFile("A/Plan.MD");
	const blank = new TFile("B/Plan.md");
	const attachment = new TFile("Image.png");
	const position = {
		start: { line: 0, col: 0, offset: 0 },
		end: { line: 4, col: 3, offset: 58 },
	};
	const cache = {
		frontmatter: {
			position,
			status: " Draft ",
			type: "Research",
			tags: ["#Plan", "plan", "road/map"],
			confirmed: false,
			count: 0,
			due: "2026-12-05",
			links: ["[[Other|Source]]"],
		},
		tags: [{ tag: "#body-only" }],
		frontmatterLinks: [
			{
				key: "links.0",
				original: "[[Other|Source]]",
				link: "Other",
				displayText: "Source",
			},
		],
	};
	const caches = new Map([
		[note, cache],
		[blank, { frontmatter: { extras: { nested: [null, " "] }, tags: [] } }],
		[attachment, { frontmatter: { status: "Hidden" } }],
	]);
	let cacheReads = 0;
	const { app, emit } = syntheticVault([note, blank, attachment], {
		getFileCache(file) {
			cacheReads++;
			return caches.get(file);
		},
	});
	const { VaultGraphSource } = load(app);
	const source = new VaultGraphSource(app);
	let latest;
	t.after(
		source.subscribe(
			(data, summaries) => {
				latest = { data, summaries };
			},
			() => {},
		),
	);
	assert.equal(cacheReads, 0);
	assert.equal(latest.summaries.size, 0);

	source.setNotePropertiesEnabled(true);
	const initial = latest;
	assert.deepEqual([...initial.summaries.keys()], [note.path]);
	assert.deepEqual(structuredClone(initial.summaries.get(note.path)), {
		status: "Draft",
		type: "Research",
		tags: ["#Plan", "#road/map"],
	});
	assert.deepEqual(
		Array.from(
			initial.data.notes.filter(
				({ hasNoteProperties }) => hasNoteProperties,
			),
			({ id }) => id,
		),
		[note.path],
	);
	assert.equal(source.getNoteProperties(blank.path), undefined);
	assert.equal(source.getNoteProperties(attachment.path), undefined);

	const properties = () =>
		new Map(
			source
				.getNoteProperties(note.path)
				.entries.map((entry) => [entry.key, entry]),
		);
	const entries = properties();
	assert.equal(source.getNoteProperties(note.path).title, "Plan");
	assert.equal(entries.has("position"), false);
	assert.equal(entries.get("confirmed").value, false);
	assert.equal(entries.get("count").value, 0);
	assert.deepEqual(structuredClone(entries.get("links").links), [
		{ original: "[[Other|Source]]", target: "Other", label: "Source" },
	]);
	cache.frontmatterPosition = position;
	assert.equal(properties().has("position"), true);

	cache.frontmatter.due = "2026-12-06";
	emit("changed", note);
	assert.equal(latest.data, initial.data);
	assert.equal(latest.summaries, initial.summaries);
	assert.equal(properties().get("due").value, "2026-12-06");

	Object.assign(cache.frontmatter, { status: "Done", tags: "one, #two TWO" });
	emit("changed", note);
	assert.equal(latest.data, initial.data);
	assert.equal(initial.summaries.get(note.path).status, "Draft");
	assert.deepEqual(structuredClone(latest.summaries.get(note.path)), {
		status: "Done",
		type: "Research",
		tags: ["#one", "#two"],
	});

	for (const frontmatter of [{ confirmed: false }, { count: 0 }]) {
		cache.frontmatter = frontmatter;
		emit("changed", note);
		assert.equal(latest.data, initial.data);
		assert.equal(latest.summaries.has(note.path), true);
	}
	cache.frontmatter = { count: null };
	emit("changed", note);
	assert.notEqual(latest.data, initial.data);
	assert.equal(latest.summaries.has(note.path), false);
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

test("modify changes the URL even at the same mtime and a reopened view gets a fresh URL", async (t) => {
	const file = new TFile("image.png");
	const { surfaces, views, emit } = await openVaultViews(t, [file]);
	const [first, second] = surfaces;
	const original = first.resource(file.path);
	emit("modify", file);
	const updated = first.updates[0];
	assert.notEqual(updated.url, original);
	assert.deepEqual(first.updates, second.updates);
	assert.equal(first.snapshots.length, 1);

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
		fileSortOrder: "modified-desc",
	};
	let snapshot = {
		...options,
		language: "en",
		colorOverrides: { light: {}, dark: {} },
		searchScope: "all",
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

test("YAML aliases cannot expand a property tree without bounds", () => {
	const { normalizeNotePropertyValue } = load({});
	let value = ["leaf"];
	for (let depth = 0; depth < 16; depth++) {
		value = [value, value];
	}
	const rendered = JSON.stringify(normalizeNotePropertyValue(value));
	assert.ok(
		rendered.length < 90_000,
		"shared aliases were expanded repeatedly",
	);
	assert.ok(rendered.includes("…"), "the omitted portion is not marked");
});
