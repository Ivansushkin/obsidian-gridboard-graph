import assert from "node:assert/strict";
import { posix } from "node:path";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import {
	GraphSurface,
	load,
	noSource,
	TFile,
	TFolder,
} from "./fixtures/obsidian.mjs";

/** Drive menu commands and drops against the same in-memory vault. */
async function transferFixture(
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
			new TFile("A/Черновик 1.md", folder),
			new TFolder("A/Черновик 1"),
		].map((entry) => [entry.path, entry]),
	);
	const mutations = [];
	function insert(entry, mutation) {
		assert.ok(!entries.has(entry.path), entry.path);
		mutations.push(mutation);
		entries.set(entry.path, entry);
		return entry;
	}
	function fileAt(path) {
		return new TFile(
			path,
			entries.get(path.includes("/") ? posix.dirname(path) : "/"),
		);
	}
	const events = [];
	const opened = [];
	const revealed = [];
	const onCreate = new Set();
	const onOpen = new Set();
	let actions;
	let menu;
	let dialog;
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
		createDiv(options) {
			return this.createEl("div", options);
		}
		createEl(tag, options) {
			const element = new Element();
			if (tag === "form" || tag === "input") {
				dialog[tag] = element;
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
		constructor() {
			dialog = this;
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
				return insert(fileAt(path), [
					"binary",
					path,
					new Uint8Array(bytes)[0],
				]);
			},
			async create(path, data) {
				return insert(fileAt(path), ["create", path, data]);
			},
			async createFolder(path) {
				return insert(new TFolder(path), ["mkdir", path]);
			},
			async copy(source, destination) {
				if (copyFails) {
					throw new Error("copy failed");
				}
				assert.ok(entries.has(source.path));
				return insert(fileAt(destination), [
					"copy",
					source.path,
					destination,
				]);
			},
			adapter: {
				exists: async (path) => entries.has(path),
			},
		},
	};
	const { GridBoardView, FileTransfer, MoveSelection } = load(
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
	const transfers = new FileTransfer(app, (key, params) =>
		params ? JSON.stringify(params) : key,
	);
	t.after(() => transfers.dispose());
	const pendingPathChanges = [];
	const view = new GridBoardView(
		{},
		(key) =>
			key === "untitledGraphNote" || key === "untitledGraphFolder"
				? "Черновик"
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
	return {
		app,
		actions,
		entries,
		fileAt,
		transfers,
		MoveSelection,
		pendingPathChanges,
		selection: (...targets) => new MoveSelection(targets[0], targets),
		openReport() {
			app.notice.button.onclick({ stopPropagation() {} });
			const rows = dialog.contentEl.children;
			return {
				summary: rows[0].textContent,
				warning: rows[1]?.textContent,
				details: rows.at(-1).children.map((item) => item.textContent),
			};
		},
		dialogOpen: () => Boolean(dialog),
		folder,
		root,
		get menu() {
			return menu ?? openMenu();
		},
		openMenu,
		closeView: () => view.onClose(),
		events,
		mutations,
		notices,
		opened,
		revealed,
		observerCount: () => onCreate.size + onOpen.size,
		cancel: () => dialog.close(),
		async submit(name) {
			dialog.input.value = name;
			dialog.form.submit({ preventDefault() {} });
			await nextTurn();
		},
	};
}

test("hover ownership follows asynchronous Obsidian menu dismissal and view teardown", async (t) => {
	const { openMenu, closeView } = await transferFixture(t, {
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
	assert.deepEqual(events.slice(3), [
		"release second",
		"hold third",
		"release third",
	]);
});

test("the folder menu immediately creates and opens notes and numbers both kinds of entries", async (t) => {
	const { menu, events, folder, mutations, opened } =
		await transferFixture(t);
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
		["create", "A/Черновик.md", ""],
		["create", "A/Черновик 2.md", ""],
		["mkdir", "A/Черновик"],
		["mkdir", "A/Черновик 2"],
	]);
	assert.deepEqual(opened, ["A/Черновик.md", "A/Черновик 2.md"]);
});

test("Explorer and file menus keep only Obsidian's delete command and reveal the parent after confirmation", async (t) => {
	const { app, openMenu, entries, revealed } = await transferFixture(t);
	const selected = [];
	app.workspace.trigger = (_name, menu, target) => {
		menu.addItem((item) =>
			item
				.setSection("danger")
				.setTitle("nativeDelete")
				.setIcon("lucide-trash-2")
				.setWarning(true)
				.onClick(async () => {
					selected.push(target);
					if (selected.length === 1) {
						return target instanceof TFile ? undefined : false;
					}
					entries.delete(target.path);
					target.parent = null;
					return target instanceof TFile ? undefined : true;
				}),
		);
	};
	for (const [kind, path] of [
		["folder", "A/Empty"],
		["file", "A/image.png"],
	]) {
		const target = entries.get(path);
		const { items } = openMenu(undefined, { kind, path });
		assert.ok(!items.has("deleteGraphItem"));
		const remove = items.get("nativeDelete");
		const before = revealed.length;
		await remove();
		assert.equal(revealed.length, before);
		await remove();
		assert.deepEqual(selected, [target, target]);
		assert.equal(revealed.length, before + 1);
		assert.deepEqual(revealed.at(-1).targets, [
			{ kind: "folder", path: "A" },
		]);
		selected.length = 0;
	}
});

test("deletion reveals the original parent only after the selected file or folder disappears", async (t) => {
	const { app, openMenu, entries, revealed } = await transferFixture(t);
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

test("the link menu uses FileManager when Delete is absent and skips a failed deletion or replacement parent", async (t) => {
	const { app, openMenu, entries, revealed, notices, events } =
		await transferFixture(t);
	const path = "A/image.png";
	app.metadataCache.getFirstLinkpathDest = () => entries.get(path);
	app.workspace.handleLinkContextMenu = () => true;
	const remove = openMenu(undefined, { kind: "file", path }).items.get(
		"deleteGraphItem",
	);
	assert.deepEqual(events, []);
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
	const { menu, root, events, mutations } = await transferFixture(t, {
		atRoot: true,
	});
	for (const action of [
		"deleteGraphItem",
		"renameGraphFolder",
		"duplicateGraphFolder",
	]) {
		assert.ok(!menu.items.has(action), action);
	}
	assert.deepEqual(events, [
		["file-menu", menu, root, "file-explorer-context-menu"],
	]);
	await menu.items.get("newFolderNote")();
	await menu.items.get("newSubfolder")();
	assert.deepEqual(mutations, [
		["create", "Черновик.md", ""],
		["mkdir", "Черновик"],
	]);
});

test("failed opening keeps the new note and reports the error", async (t) => {
	const { menu, mutations, notices } = await transferFixture(t, {
		openFails: true,
	});
	await menu.items.get("newFolderNote")();
	assert.deepEqual(mutations, [["create", "A/Черновик.md", ""]]);
	assert.deepEqual(notices, ["folderItemActionFailed"]);
});

test("folder rename leaves the original intact on cancellation or a name collision", async (t) => {
	const { menu, mutations, cancel, submit, notices } =
		await transferFixture(t);
	menu.items.get("renameGraphFolder")();
	cancel();
	assert.deepEqual(mutations, []);
	menu.items.get("renameGraphFolder")();
	await submit(".Hidden");
	await submit("A 1");
	assert.deepEqual(mutations, []);
	assert.deepEqual(notices, ["invalidFolderItemName", "folderItemNameTaken"]);
	await submit("Renamed");
	assert.deepEqual(mutations, [["rename", "A", "Renamed"]]);
});

test("concurrent copies reserve distinct folders and reveal each complete tree", async (t) => {
	const { menu, mutations, revealed } = await transferFixture(t);
	const duplicate = menu.items.get("duplicateGraphFolder");
	await Promise.all([duplicate(), duplicate()]);
	assert.deepEqual(
		mutations,
		["A 2", "A 3"].flatMap((path) => [
			["mkdir", path],
			["mkdir", path + "/Empty"],
			["copy", "A/image.png", path + "/image.png"],
		]),
	);
	assert.deepEqual(revealed, [
		{ kind: "folder", path: "A 2", after: 3 },
		{ kind: "folder", path: "A 3", after: 6 },
	]);
});

test("native creation reveals only the matching created and opened Canvas or Base", async (t) => {
	const { menu, revealed, observerCount } = await transferFixture(t, {
		native: true,
	});
	await menu.items.get("canvas")();
	await menu.items.get("base")();
	assert.deepEqual(revealed, [
		{ kind: "file", path: "A/created.canvas", after: 0 },
		{ kind: "file", path: "A/created.base", after: 0 },
	]);
	assert.equal(observerCount(), 0);
});

test("a failed folder copy preserves completed descendants and reports the partial copy", async (t) => {
	const { menu, mutations, notices, revealed } = await transferFixture(t, {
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
	const { actions, mutations, notices, closeView, entries, openReport } =
		await transferFixture(t);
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
	actions.importFiles(data, "/");
	data.items.length = 0;
	await closeView();
	await nextTurn();
	assert.equal(hiddenOpened, false);
	assert.ok(entries.has("A 2/Empty"));
	assert.deepEqual(mutations.slice(-2), [
		["binary", "A 2/last.xyz", 255],
		["binary", "other", 0],
	]);
	assert.deepEqual(notices, ["transferCopied"]);
	const report = openReport();
	assert.deepEqual(JSON.parse(report.summary), {
		path: "/",
		files: 102,
		folders: 2,
		skipped: 5,
		errors: 0,
	});
});

test("a fully filtered drop reports immediately while an earlier clean import waits", async (t) => {
	const { app, transfers, notices, mutations } = await transferFixture(t);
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
		await nextTurn();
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

test("import details use the language at opening for both issues and renames", async (t) => {
	const { app, openReport, notices } = await transferFixture(t);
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
	const report = openReport();
	assert.equal(report.warning, translate("transferLinks"));
	assert.deepEqual(report.details, [
		`.hidden — ${translate("transferSkipped")}`,
		`image.png — ${translate("transferRenamed", { path: "A/image 1.png" })}`,
	]);
});

test("a pin already at the destination still counts toward the group move report", async (t) => {
	const { entries, selection, transfers, notices, openReport } =
		await transferFixture(t);
	const source = { kind: "file", path: "A/image.png" };
	const sibling = { kind: "file", path: "image.png" };
	entries.set(sibling.path, new TFile(sibling.path, entries.get("/")));
	await transfers.captureMove(selection(source, sibling))("/");
	assert.deepEqual(notices, ["transferMoved"]);
	assert.deepEqual(openReport().details, [
		'A/image.png — {"path":"image 1.png"}',
	]);
});

test("numbering keeps other original names free and preserves binary contents and extension case across simultaneous imports", async (t) => {
	const { folder, transfers, mutations, entries, menu } =
		await transferFixture(t);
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
		transfers.importFiles(droppedItems(droppedFile("Черновик.md", 8)), "A"),
		menu.items.get("newFolderNote")(),
	]);
	assert.deepEqual(
		mutations.filter(([, path]) => path.endsWith(".PDF")),
		[
			["binary", "A/e\u0301.v2 3.PDF", 50],
			["binary", "A/é.v2 1.PDF", 5],
		],
	);
	assert.ok(entries.has("A/Черновик.md") && entries.has("A/Черновик 2.md"));
});

test("failed reads, writes and unreadable folders leave their siblings and one actionable report", async (t) => {
	const { app, transfers, notices, mutations, openReport, dialogOpen } =
		await transferFixture(t);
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
			droppedDirectory("partial", [droppedFile("first", 7)], failed),
			droppedFile("../invalid"),
			droppedFile("last"),
		),
		"A",
	);
	assert.deepEqual(mutations, [
		["mkdir", "A/partial"],
		["binary", "A/partial/first", 7],
		["binary", "A/last", 0],
	]);
	assert.deepEqual(notices, ["transferPartial"]);
	const report = openReport();
	assert.ok(app.notice.hidden);
	assert.deepEqual(JSON.parse(report.summary), {
		path: "A",
		files: 2,
		folders: 1,
		skipped: 0,
		errors: 5,
	});
	assert.deepEqual(report.details.sort(), [
		"? — transferInvalid",
		"A/last — transferNotIndexed",
		"bad — transferReadError",
		"broken — transferReadError",
		"busy — transferWriteError",
		"partial — transferReadError",
	]);
	transfers.dispose();
	assert.equal(dialogOpen(), false);
});

test("a filtered import reports a lost destination but stays silent after unload", async (t) => {
	for (const unload of [false, true]) {
		const { transfers, entries, mutations, notices, openReport } =
			await transferFixture(t);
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
		assert.deepEqual(mutations, []);
		assert.deepEqual(notices, unload ? [] : ["transferFailed"]);
		if (!unload) {
			assert.ok(
				openReport().details.includes("A — transferDestinationLost"),
			);
		}
	}
});

test("replacing the destination during a read or unloading cancels pending writes", async (t) => {
	for (const unload of [false, true]) {
		const { transfers, entries, mutations, notices, openReport } =
			await transferFixture(t);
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
		if (!unload) {
			assert.deepEqual(openReport().details, [
				"A — transferDestinationLost",
			]);
		}
	}
});

test("a mixed drop reveals only successful top-level paths after the last write", async (t) => {
	const { actions, revealed } = await transferFixture(t);
	actions.importFiles(
		droppedItems(
			droppedDirectory("A", [droppedFile("inside.md")]),
			droppedDirectory("unreadable", new Error()),
			droppedFile(".hidden"),
			droppedFile("new.md"),
		),
		"/",
	);
	await nextTurn();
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
		await transferFixture(t);
	const note = { kind: "file", path: "Plan.md" };
	entries.set(note.path, new TFile(note.path, entries.get("/")));
	entries.set("A/Plan.md", new TFile("A/Plan.md", entries.get("A")));
	actions.beginMove(selection(note))("A");
	await nextTurn();
	assert.deepEqual(mutations, [["rename", "Plan.md", "A/Plan 1.md"]]);
	actions.importFiles(
		droppedItems(droppedFile("One.md"), droppedFile("Two.MD")),
		"A/Empty",
	);
	await nextTurn();
	assert.deepEqual(revealed, [
		{ targets: [{ kind: "folder", path: "A" }], after: 1 },
		{ targets: [{ kind: "folder", path: "A/Empty" }], after: 3 },
	]);
});

test("pending scene and vault changes exclude replaced and missing pins before a drag", async (t) => {
	const {
		actions,
		MoveSelection,
		pendingPathChanges,
		mutations,
		notices,
		openReport,
	} = await transferFixture(t);
	const source = { kind: "file", path: "A/image.png" };
	const renamed = { kind: "folder", path: "A/Empty" };
	const replaced = { kind: "file", path: "A/Черновик 1.md" };
	const missing = { kind: "file", path: "A/gone.md" };
	const group = new MoveSelection(
		source,
		[source, renamed, replaced, missing],
		[{ target: renamed, newPath: "Elsewhere" }],
	);
	pendingPathChanges.push({ target: replaced });
	actions.beginMove(group)("/");
	await nextTurn();
	assert.deepEqual(mutations, [["rename", source.path, "image.png"]]);
	assert.deepEqual(notices, ["transferMovePartial"]);
	assert.deepEqual(openReport().details, [
		"A/Empty — transferMoveError",
		"A/Черновик 1.md — transferMoveError",
		"A/gone.md — transferMoveError",
	]);
});

test("a stale dragged pin or its carrying branch cannot start a move of other pins", async (t) => {
	const { actions, selection, pendingPathChanges, notices, openReport } =
		await transferFixture(t);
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
	assert.deepEqual(openReport().details, ["A — transferMoveError"]);
});

test("a nested pin replaced during name selection prevents moving only its outermost branch", async (t) => {
	const { app, entries, selection, transfers, mutations, notices } =
		await transferFixture(t);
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
	const { actions, entries, selection, revealed } = await transferFixture(t);
	const note = { kind: "file", path: "A/Plan.md" };
	entries.set(note.path, new TFile(note.path, entries.get("A")));
	const move = actions.beginMove(
		selection(note, { kind: "file", path: "A/image.png" }),
	);
	entries.delete(note.path);
	move("A/Empty");
	await nextTurn();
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
	} = await transferFixture(t);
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
	await nextTurn();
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
		await transferFixture(t);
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
	await move("B");
	assert.deepEqual(mutations, [["rename", "A", "B/A 1"]]);
	const moveFile = transfers.captureMove(
		selection({ kind: "file", path: "A/image.png" }),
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
	} = await transferFixture(t);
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
	await nextTurn();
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
	const {
		entries,
		fileAt,
		transfers,
		selection,
		mutations,
		notices,
		openReport,
	} = await transferFixture(t);
	const paths = [
		"image.png",
		"A/image.png",
		"A/old.md",
		"A/Empty/image.png",
		"A/image 1.png",
	];
	for (const path of paths) {
		entries.set(path, fileAt(path));
	}
	const move = transfers.captureMove(
		selection(...paths.map((path) => ({ kind: "file", path }))),
	);
	entries.set("A/old.md", fileAt("A/old.md"));
	await move("/");
	assert.deepEqual(mutations, [
		["rename", "A/image.png", "image 2.png"],
		["rename", "A/Empty/image.png", "image 3.png"],
		["rename", "A/image 1.png", "image 1.png"],
	]);
	assert.deepEqual(notices, ["transferMovePartial"]);
	assert.deepEqual(openReport().details, [
		"A/old.md — transferMoveError",
		'A/image.png — {"path":"image 2.png"}',
		'A/Empty/image.png — {"path":"image 3.png"}',
	]);
});
