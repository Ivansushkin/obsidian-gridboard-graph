import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { IDBFactory } from "fake-indexeddb";
import test from "node:test";
import { Script } from "node:vm";

/** Compile the plugin once for each settings backend used by the fixtures. */
function bundle(external) {
	const { text } = buildSync({
		entryPoints: ["src/main.ts"],
		bundle: true,
		write: false,
		format: "cjs",
		external: [...external, "../renderer"],
	}).outputFiles[0];
	return new Script(text);
}

const stubStoreBundle = bundle(["obsidian", "./settings/store"]);
const profileStoreBundle = bundle(["obsidian"]);

function settingRows(tab) {
	return tab.getSettingDefinitions().flatMap(({ items }) => items);
}

/** Supply minimal Obsidian controls and a controllable or synthetic profile store. */
function fixture(
	t,
	initial = "system",
	{ profile, vault = "/synthetic/vault" } = {},
) {
	let saved = {
		language: initial,
		layoutBalance: 0,
		blockSpacing: 112,
		gridColumns: 3,
		colorOverrides: { light: {}, dark: {} },
		searchScope: "all",
		collapsedFolders: [],
		foldedFolders: [],
		grid: { enabled: false, exceptions: [], rootCollapsed: false },
		imagePreviews: false,
		showNoteProperties: false,
		splitOnOpen: false,
		dismissedReleaseNotesVersion: null,
		shared: true,
		scopeRevision: 0,
	};
	let read = async () => saved;
	let write = async (value) => {
		saved = { ...saved, ...value };
		return saved;
	};
	let notify;
	const notices = [];
	class FileSystemAdapter {
		getBasePath() {
			return vault;
		}
	}
	class Plugin {
		app = {
			vault: { adapter: new FileSystemAdapter() },
			workspace: { getLeavesOfType: () => [], on() {} },
		};
		manifest = { name: "Grid Board" };
		cleanup = [];
		register(fn) {
			this.cleanup.push(fn);
		}
		registerView() {}
		registerHoverLinkSource() {}
		registerEvent() {}
		addRibbonIcon() {
			return { setAttribute() {} };
		}
		addCommand(command) {
			this.command = { ...command, name: `Grid Board: ${command.name}` };
			return this.command;
		}
		addSettingTab(tab) {
			this.tab = tab;
		}
	}
	class PluginSettingTab {
		constructor(app, plugin) {
			this.plugin = plugin;
		}
		shown = false;
		show() {
			this.shown = true;
			this.update();
		}
		hide() {
			this.shown = false;
		}
		update() {
			if (!this.shown) {
				return;
			}
			const control = {
				value: undefined,
				disabled: false,
				setValue(value) {
					this.value = value;
					return this;
				},
				setDisabled(value) {
					this.disabled = value;
					return this;
				},
				onChange(callback) {
					this.change = callback;
					return this;
				},
			};
			const dropdown = {
				...control,
				addOptions() {
					return this;
				},
			};
			const toggle = { ...control };
			this.dropdown = dropdown;
			this.toggle = toggle;
			const definitions = settingRows(this);
			definitions[0].render({
				setName() {},
				setDesc() {},
				addToggle(fn) {
					fn(toggle);
				},
			});
			definitions[1].render({
				setName() {},
				setDesc() {},
				addDropdown(fn) {
					fn(dropdown);
				},
			});
		}
		refreshDomState() {}
	}
	class Store {
		constructor(vaultPath, onChange) {
			notify = onChange;
		}
		read() {
			return Promise.resolve(read()).then((value) =>
				typeof value === "string"
					? { ...saved, language: value }
					: value,
			);
		}
		write(value) {
			return Promise.resolve(write(value)).then((result) => {
				saved = result ?? { ...saved, ...value };
				return saved;
			});
		}
		dispose() {}
	}
	const module = { exports: {} };
	const script = profile ? profileStoreBundle : stubStoreBundle;
	script.runInNewContext({
		module,
		indexedDB: profile,
		BroadcastChannel,
		require(id) {
			if (id === "../renderer") {
				return { GraphRenderer: class {} };
			}
			if (id === "./settings/store") {
				return { SettingsStore: Store };
			}
			assert.equal(id, "obsidian");
			return {
				Plugin,
				FileSystemAdapter,
				PluginSettingTab,
				ItemView: class {
					app = {};
				},
				Scope: class {
					register() {}
				},
				Notice: class {
					constructor(text) {
						notices.push(text);
					}
				},
				addIcon() {},
				removeIcon() {},
				getLanguage: () => "en-GB",
				setTooltip() {},
			};
		},
	});
	const plugin = new module.exports.default();
	t.after(() => plugin.cleanup.forEach((fn) => fn()));
	return {
		plugin,
		notices,
		setRead: (next) => {
			read = next;
		},
		setWrite: (next) => {
			write = next;
		},
		notify: () => notify(),
	};
}

function deferred() {
	let resolve;
	let reject;
	const promise = new Promise((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

/** Mount one public native setting row without mocking its save handler. */
function mountToggle(tab, name) {
	const definition = settingRows(tab).find((row) => row.name === name);
	assert.ok(definition, name);
	const toggle = {
		toggleEl: { setAttribute() {} },
		setValue(value) {
			this.value = value;
			return this;
		},
		setDisabled(value) {
			this.disabled = value;
			return this;
		},
		onChange(change) {
			this.change = change;
			return this;
		},
	};
	definition.render({
		descEl: { id: "" },
		setName() {},
		setDesc() {},
		addToggle: (render) => render(toggle),
	});
	return toggle;
}

/** Mount a native slider and drive input through its public callback. */
function mountSlider(tab, name, document) {
	const sliderEl = new EventTarget();
	sliderEl.ownerDocument = document;
	sliderEl.setAttribute = () => {};
	const slider = {
		sliderEl,
		setLimits() {
			return this;
		},
		setValue(value) {
			sliderEl.valueAsNumber = value;
			return this;
		},
		setDisabled() {
			return this;
		},
		onChange(callback) {
			this.input = (value) => {
				sliderEl.valueAsNumber = value;
				callback(value);
			};
			return this;
		},
	};
	const definition = settingRows(tab).find((row) => row.name === name);
	assert.ok(definition, name);
	definition.render({
		setName() {},
		setDesc() {},
		controlEl: { createEl: () => ({}) },
		addSlider(render) {
			render(slider);
		},
	});
	return slider;
}

test("the native language selector applies immediately and promotes through the scope toggle", async (t) => {
	const profile = new IDBFactory();
	const { plugin } = fixture(t, "system", { profile });
	await plugin.onload();
	plugin.tab.show();
	await plugin.settings.refreshSettings();
	const originalCommand = plugin.command.name;

	await plugin.tab.toggle.change(false);
	assert.equal(plugin.tab.toggle.value, false);
	await plugin.tab.dropdown.change("ru");
	assert.equal(plugin.tab.dropdown.value, "ru");
	assert.notEqual(plugin.command.name, originalCommand);
	await plugin.tab.toggle.change(true);
	assert.equal(plugin.tab.toggle.value, true);

	const other = fixture(t, "system", {
		profile,
		vault: "/synthetic/other",
	}).plugin;
	await other.onload();
	assert.equal(other.settings.language, "ru");
});

test("reopening settings retries a failed initial read", async (t) => {
	const { plugin, setRead, notices } = fixture(t);
	setRead(async () => {
		throw new Error("Synthetic read failure");
	});
	await plugin.onload();
	assert.equal(plugin.settings.settingsReady, false);
	assert.equal(notices.length, 1);
	const retry = deferred();
	setRead(() => retry.promise);
	plugin.tab.show();
	retry.resolve("ja");
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(plugin.tab.getControlValue("language"), "ja");
	assert.equal(plugin.tab.dropdown.disabled, false);
});

test("cross-window updates refresh the UI without letting stale reads undo a later choice", async (t) => {
	const { plugin, setRead, notify } = fixture(t, "ru");
	await plugin.onload();
	plugin.tab.show();
	setRead(async () => "en");
	notify();
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(plugin.tab.dropdown.value, "en");

	const stale = deferred();
	setRead(() => stale.promise);
	notify();
	setRead(async () => "ja");
	await plugin.tab.setControlValue("language", "ja");
	stale.resolve("en");
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(plugin.tab.getControlValue("language"), "ja");
});

test("unloading during the initial read ignores the late preference", async (t) => {
	const { plugin, setRead, notices } = fixture(t, "ru");
	const pending = deferred();
	setRead(() => pending.promise);
	const loading = plugin.onload();
	const originalCommand = plugin.command.name;
	plugin.cleanup.forEach((fn) => fn());
	pending.resolve("ja");
	await loading;
	assert.equal(plugin.command.name, originalCommand);
	assert.equal(notices.length, 0);
});

test("unloading during a save ignores late completion and shows no notification", async (t) => {
	const { plugin, setWrite, notices } = fixture(t, "ru");
	await plugin.onload();
	plugin.tab.show();
	const originalCommand = plugin.command.name;
	const pending = deferred();
	setWrite(() => pending.promise);
	const saving = plugin.tab.setControlValue("language", "en");
	plugin.cleanup.forEach((fn) => fn());
	pending.reject(new Error("Synthetic closed store"));
	await saving;
	assert.equal(plugin.command.name, originalCommand);
	assert.equal(notices.length, 0);
});

test("saving reconciles a concurrent window's later committed preference", async (t) => {
	const { plugin, setRead, setWrite } = fixture(t, "ru");
	await plugin.onload();
	setWrite(async () => {});
	setRead(async () => "ja");
	await plugin.tab.setControlValue("language", "en");
	assert.equal(plugin.tab.getControlValue("language"), "ja");
});

test("a failed save reconciles a concurrent scope and preference change", async (t) => {
	const { plugin, setWrite, setRead, notify, notices } = fixture(t, "ru");
	await plugin.onload();
	const pending = deferred();
	setWrite(() => pending.promise);
	const saving = plugin.tab.setControlValue("layoutBalance", "4");
	setRead(async () => ({
		language: "ja",
		layoutBalance: 7,
		gridColumns: 3,
		collapsedFolders: [],
		foldedFolders: [],
		grid: { enabled: false, exceptions: [], rootCollapsed: false },
		shared: false,
		scopeRevision: 1,
	}));
	notify();
	pending.reject(new Error("Synthetic stale scope write"));
	await saving;
	assert.equal(plugin.tab.getControlValue("shared"), false);
	assert.equal(plugin.tab.getControlValue("layoutBalance"), 7);
	assert.equal(plugin.tab.getControlValue("language"), "ja");
	assert.equal(plugin.settings.settingsBusy, false);
	assert.equal(notices.length, 1);
});

test("release notes are dismissed only after a successful settings write", async (t) => {
	const { plugin, notices, setWrite } = fixture(t);
	await plugin.onload();
	const pending = deferred();
	setWrite(() => pending.promise);
	const failed = plugin.settings.dismissReleaseNotes("1.2.0");
	assert.equal(plugin.settings.dismissedReleaseNotesVersion, null);
	assert.equal(plugin.settings.settingsBusy, false);
	pending.reject(new Error("Synthetic release notes write failure"));
	await failed;
	assert.equal(plugin.settings.dismissedReleaseNotesVersion, null);
	assert.equal(notices.length, 1);
	const writes = [];
	setWrite((patch) => {
		writes.push(structuredClone(patch));
	});
	await plugin.settings.dismissReleaseNotes("1.2.0");
	assert.deepEqual(writes, [{ dismissedReleaseNotesVersion: "1.2.0" }]);
	assert.equal(plugin.settings.dismissedReleaseNotesVersion, "1.2.0");
});

test("the filter click that dismisses a release saves both changes", async (t) => {
	const { plugin, setWrite } = fixture(t);
	await plugin.onload();
	const pending = deferred();
	const writes = [];
	setWrite((patch) => {
		writes.push(structuredClone(patch));
		if (writes.length === 1) {
			return pending.promise;
		}
	});
	const dismiss = plugin.settings.dismissReleaseNotes("1.6.0");
	assert.equal(plugin.settings.settingsBusy, false);
	const filter = plugin.settings.setSearchScope("notes");
	assert.equal(plugin.settings.settingsBusy, true);
	assert.equal(writes.length, 1);
	pending.resolve();
	await Promise.all([dismiss, filter]);
	assert.deepEqual(writes, [
		{ dismissedReleaseNotesVersion: "1.6.0" },
		{ searchScope: "notes" },
	]);
	assert.equal(plugin.settings.searchScope, "notes");
	assert.equal(plugin.settings.dismissedReleaseNotesVersion, "1.6.0");
	assert.equal(plugin.settings.settingsBusy, false);
});

test("closing a release during a settings write waits and saves the dismissal only once", async (t) => {
	const { plugin, setWrite } = fixture(t);
	await plugin.onload();
	const pending = deferred();
	const writes = [];
	setWrite((patch) => {
		writes.push(structuredClone(patch));
		if (writes.length === 1) {
			return pending.promise;
		}
	});
	const first = plugin.settings.setImagePreviews(true);
	const dismiss = plugin.settings.dismissReleaseNotes("1.6.0");
	const again = plugin.settings.dismissReleaseNotes("1.6.0");
	assert.equal(writes.length, 1);
	pending.resolve();
	await Promise.all([first, dismiss, again]);
	assert.deepEqual(writes, [
		{ imagePreviews: true },
		{ dismissedReleaseNotesVersion: "1.6.0" },
	]);
	assert.equal(plugin.settings.imagePreviews, true);
	assert.equal(plugin.settings.dismissedReleaseNotesVersion, "1.6.0");
});

test("the native note-properties switch shows committed state and ignores replaced controls", async (t) => {
	const { plugin, setWrite, notices } = fixture(t);
	await plugin.onload();
	const render = () => mountToggle(plugin.tab, "Show note properties");
	const initial = render();
	assert.equal(initial.value, false);
	const pending = deferred();
	setWrite(() => pending.promise);
	const saving = initial.change(true);
	const busy = render();
	assert.equal(busy.value, false);
	assert.equal(busy.disabled, true);
	pending.reject(new Error("Synthetic write failure"));
	await saving;
	assert.equal(render().value, false);
	assert.equal(notices.length, 1);

	const writes = [];
	setWrite((patch) => {
		writes.push(structuredClone(patch));
	});
	await initial.change(true);
	assert.deepEqual(writes, []);
	await render().change(true);
	assert.deepEqual(writes, [{ showNoteProperties: true }]);
	assert.equal(render().value, true);
});

test("native slider input stays in its document and change saves the layout once", async (t) => {
	const { plugin, setWrite } = fixture(t);
	await plugin.onload();
	const document = {};
	const balance = mountSlider(plugin.tab, "Layout balance", document);
	const spacing = mountSlider(plugin.tab, "Block spacing", document);
	const writes = [];
	setWrite((patch) => {
		writes.push(structuredClone(patch));
	});
	balance.input(45);
	spacing.input(0);
	await plugin.settings.refreshSettings();
	assert.deepEqual(writes, []);
	assert.deepEqual(
		structuredClone(plugin.settings.layoutPreferencesFor(document)),
		{
			layoutBalance: 45,
			blockSpacing: 0,
			gridColumns: 3,
		},
	);
	assert.deepEqual(
		structuredClone(plugin.settings.layoutPreferencesFor({})),
		{
			layoutBalance: 0,
			blockSpacing: 112,
			gridColumns: 3,
		},
	);

	spacing.sliderEl.dispatchEvent(new Event("change"));
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(writes, [
		{ layoutBalance: 45, blockSpacing: 0, gridColumns: 3 },
	]);
	assert.equal(plugin.settings.layoutBalance, 45);
	assert.equal(plugin.settings.blockSpacing, 0);
	assert.equal(plugin.settings.hasLayoutPreview, false);

	const nextBalance = mountSlider(plugin.tab, "Layout balance", document);
	nextBalance.input(-45);
	nextBalance.sliderEl.dispatchEvent(new Event("change"));
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(writes, [
		{ layoutBalance: 45, blockSpacing: 0, gridColumns: 3 },
		{ layoutBalance: -45, blockSpacing: 0, gridColumns: 3 },
	]);
	assert.equal(plugin.settings.layoutBalance, -45);
});

test("a failed native slider commit returns to the saved layout", async (t) => {
	const { plugin, setWrite, notices } = fixture(t);
	await plugin.onload();
	const document = {};
	const spacing = mountSlider(plugin.tab, "Block spacing", document);
	const pending = deferred();
	setWrite(() => pending.promise);

	spacing.input(0);
	spacing.sliderEl.dispatchEvent(new Event("change"));
	assert.equal(plugin.settings.layoutStateFor(document).phase, "commit");
	assert.equal(plugin.settings.blockSpacing, 112);
	pending.reject(new Error("Synthetic slider write failure"));
	await new Promise((resolve) => setImmediate(resolve));

	assert.equal(plugin.settings.layoutStateFor(document).phase, "idle");
	assert.equal(
		plugin.settings.layoutPreferencesFor(document).blockSpacing,
		112,
	);
	assert.equal(notices.length, 1);
});

test("external updates keep native controls until the layout or scope changes", async (t) => {
	const profile = new IDBFactory();
	const { plugin } = fixture(t, "system", { profile });
	const other = fixture(t, "system", {
		profile,
		vault: "/synthetic/other",
	}).plugin;
	await Promise.all([plugin.onload(), other.onload()]);
	plugin.tab.show();
	await plugin.settings.refreshSettings();
	const dropdown = plugin.tab.dropdown;
	const document = {};
	const spacing = mountSlider(plugin.tab, "Block spacing", document);

	spacing.input(0);
	await other.settings.setLanguage("ru");
	await plugin.settings.refreshSettings();
	assert.equal(plugin.tab.dropdown, dropdown);
	assert.equal(dropdown.value, "ru");
	assert.equal(
		plugin.settings.layoutPreferencesFor(document).blockSpacing,
		0,
	);

	await other.settings.setLayoutBalance(60);
	await plugin.settings.refreshSettings();
	assert.equal(plugin.settings.layoutStateFor(document).phase, "idle");
	assert.equal(plugin.settings.layoutBalance, 60);

	mountSlider(plugin.tab, "Расстояние между блоками", document).input(0);
	await other.settings.setShared(false);
	await plugin.settings.refreshSettings();
	assert.equal(plugin.settings.layoutStateFor(document).phase, "idle");
	assert.equal(plugin.settings.layoutBalance, 60);
	assert.equal(
		plugin.settings.layoutPreferencesFor(document).blockSpacing,
		112,
	);
});

test("changing windows preserves the new draft and ignores a late native change", async (t) => {
	const { plugin, setWrite } = fixture(t);
	await plugin.onload();
	plugin.tab.show();
	await plugin.settings.refreshSettings();
	const dropdown = plugin.tab.dropdown;
	const firstWindow = {};
	const secondWindow = {};
	const balance = mountSlider(plugin.tab, "Layout balance", firstWindow);
	const spacing = mountSlider(plugin.tab, "Block spacing", secondWindow);
	const writes = [];
	setWrite((patch) => {
		writes.push(structuredClone(patch));
	});

	balance.input(80);
	assert.equal(plugin.settings.layoutStateFor(firstWindow).phase, "preview");
	assert.equal(plugin.settings.layoutStateFor(secondWindow).phase, "idle");
	spacing.input(0);
	balance.sliderEl.dispatchEvent(new Event("change"));
	await new Promise((resolve) => setImmediate(resolve));

	assert.equal(plugin.tab.dropdown, dropdown);
	assert.equal(plugin.settings.layoutStateFor(firstWindow).phase, "idle");
	assert.equal(plugin.settings.layoutStateFor(secondWindow).phase, "preview");
	assert.deepEqual(
		structuredClone(plugin.settings.layoutPreferencesFor(secondWindow)),
		{
			layoutBalance: 0,
			blockSpacing: 0,
			gridColumns: 3,
		},
	);
	assert.deepEqual(writes, []);
});

test("a stale Escape from one native slider preserves the other slider's active edit", async (t) => {
	const { plugin } = fixture(t);
	await plugin.onload();
	const document = {};
	const balance = mountSlider(plugin.tab, "Layout balance", document);
	const spacing = mountSlider(plugin.tab, "Block spacing", document);
	balance.input(80);
	spacing.input(0);
	balance.sliderEl.dispatchEvent(
		Object.assign(new Event("keydown"), { key: "Escape" }),
	);
	assert.equal(plugin.settings.layoutStateFor(document).phase, "preview");
	assert.equal(
		plugin.settings.layoutPreferencesFor(document).blockSpacing,
		0,
	);
	spacing.sliderEl.dispatchEvent(
		Object.assign(new Event("keydown"), { key: "Escape" }),
	);
	assert.equal(plugin.settings.layoutStateFor(document).phase, "idle");
});

test("closing native settings cancels the window-local slider edit", async (t) => {
	const { plugin, setWrite } = fixture(t);
	await plugin.onload();
	plugin.tab.show();
	await plugin.settings.refreshSettings();
	const document = {};
	const slider = mountSlider(plugin.tab, "Block spacing", document);
	const writes = [];
	setWrite((patch) => {
		writes.push(structuredClone(patch));
	});
	slider.input(0);
	plugin.tab.hide();
	slider.sliderEl.dispatchEvent(new Event("change"));
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(plugin.settings.layoutStateFor(document).phase, "idle");
	assert.deepEqual(writes, []);
});
