import assert from "node:assert/strict";
import { IDBFactory } from "fake-indexeddb";
import test from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import { compileModule, loadModule } from "./fixtures/load-module.mjs";

const external = ["obsidian", "../renderer"];
const stubStoreBundle = compileModule("src/main.ts", [
	...external,
	"./settings/store",
]);
const profileStoreBundle = compileModule("src/main.ts", external);
const { getTranslator, LANGUAGE_NAMES } = loadModule("src/i18n.ts");

function settingRow(tab, key) {
	const translate = getTranslator(tab.plugin.settings.language, "en-GB");
	const name = translate(key);
	const rows = tab.getSettingDefinitions().flatMap(({ items }) => items);
	const definition = rows.find((row) => row.name === name);
	assert.ok(definition, key);
	return definition;
}

/** Render a native control with the plugin's actual save handler. */
function mountControl(definition) {
	const control = {
		settingEl: {},
		toggleEl: { setAttribute() {} },
		selectEl: {
			ownerDocument: {
				createDocumentFragment: () => ({}),
				createElement: () => ({}),
			},
			options: [],
			append(option) {
				this.options.push(option);
			},
			setAttribute() {},
		},
		getValue() {
			return this.value;
		},
		addOptions() {
			return this;
		},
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
		settingEl: control.settingEl,
		descEl: { id: "" },
		setName() {},
		setDesc() {},
		addToggle: (render) => render(control),
		addDropdown: (render) => render(control),
		addTextArea(render) {
			control.inputEl = Object.assign(new EventTarget(), {
				setAttribute() {},
				isConnected: true,
			});
			render(control);
		},
	});
	return control;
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
		fullTextSearch: true,
		searchExcludedFolders: [],
		collapsedFolders: [],
		foldedFolders: [],
		grid: { enabled: false, exceptions: [], rootCollapsed: false },
		imagePreviews: false,
		showNoteProperties: false,
		notePropertyExceptions: ["A"],
		splitOnOpen: false,
		dismissedReleaseNotesVersion: null,
		shared: true,
		scopeRevision: 0,
		searchRevision: 0,
	};
	let read = () => ({});
	const writes = [];
	let nextWrite;
	let notify;
	const notices = [];
	let systemLanguage = "en-GB";
	const setTooltip = t.mock.fn();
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
			this.toggle = mountControl(settingRow(this, "sharedSettings"));
			this.dropdown = mountControl(settingRow(this, "language"));
			this.exclusions = mountControl(
				settingRow(this, "searchExcludedFolders"),
			);
		}
		refreshDomState() {}
	}
	class Store {
		constructor(vaultPath, onChange) {
			notify = onChange;
		}
		async read() {
			return { ...saved, ...(await read()) };
		}
		async setShowNoteProperties(enabled, path) {
			assert.equal(path, undefined);
			return this.write({
				showNoteProperties: enabled,
				notePropertyExceptions: [],
			});
		}
		async write(patch) {
			writes.push(structuredClone(patch));
			const pending = nextWrite;
			nextWrite = undefined;
			await pending?.promise;
			saved = { ...saved, ...patch };
			return saved;
		}
		dispose() {}
	}
	const module = { exports: {} };
	const script = profile ? profileStoreBundle : stubStoreBundle;
	script.runInNewContext({
		module,
		indexedDB: profile ?? new IDBFactory(),
		BroadcastChannel,
		AbortController,
		window: new EventTarget(),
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
				getLanguage: () => systemLanguage,
				setTooltip,
			};
		},
	});
	const plugin = new module.exports.default();
	const unload = () => plugin.cleanup.splice(0).forEach((fn) => fn());
	t.after(unload);
	return {
		plugin,
		unload,
		notices,
		setTooltip,
		setSystemLanguage: (language) => {
			systemLanguage = language;
		},
		setRead: (next) => {
			read = next;
		},
		writes,
		pauseNextWrite() {
			nextWrite = Promise.withResolvers();
			return nextWrite;
		},
		notify: () => notify(),
	};
}

/** Mount a native slider and drive input through its public callback. */
function mountSlider(tab, key, document) {
	const sliderEl = new EventTarget();
	sliderEl.ownerDocument = document;
	sliderEl.style = { setProperty() {} };
	sliderEl.classList = { add() {} };
	sliderEl.setAttribute = () => {};
	const slider = {
		sliderEl,
		settingEl: {},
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
	settingRow(tab, key).render({
		settingEl: slider.settingEl,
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

test("unrelated writes keep the current localization and search session", async (t) => {
	const { plugin, setSystemLanguage, setTooltip } = fixture(t);
	await plugin.onload();
	const command = plugin.command.name;
	const configure = t.mock.method(plugin.searchSource, "configure");
	setTooltip.mock.resetCalls();
	await plugin.settings.setSplitOnOpen(true);
	assert.equal(configure.mock.callCount(), 0);
	assert.equal(setTooltip.mock.callCount(), 0);
	setSystemLanguage("ru");
	await plugin.settings.refreshSettings();
	assert.notEqual(plugin.command.name, command);
	assert.equal(setTooltip.mock.callCount(), 1);
	await plugin.settings.setSearchExcludedFolders(["Z", "A", "A"]);
	assert.equal(configure.mock.callCount(), 1);
	assert.deepEqual(Array.from(plugin.settings.searchExcludedFolders), [
		"A",
		"Z",
	]);
});

test("AI list and card changes serialize independently and preserve the text session", async (t) => {
	const { plugin } = fixture(t, "system", { profile: new IDBFactory() });
	await plugin.onload();
	const configure = t.mock.method(plugin.searchSource, "configure");
	t.mock.method(plugin.tab, "aiEnabled", () => true);
	const mode = mountControl(settingRow(plugin.tab, "aiMainList"));
	const card = mountControl(settingRow(plugin.tab, "aiMeaningCards"));
	mode.change("textOnly");
	card.change("manual");
	assert.equal(plugin.settings.settingsBusy, false);
	const scope = plugin.settings.settingsScopeRevision;
	await plugin.settings.setAiSearchPreferences(
		{ aiSearchPreferExact: false },
		scope,
	);
	await plugin.settings.refreshSettings();
	assert.equal(plugin.settings.aiSearch.aiSearchMode, "textOnly");
	assert.equal(plugin.settings.aiSearch.aiCardMode, "manual");
	await plugin.settings.setAiSearchPreferences(
		{ aiCardMode: "off" },
		scope + 1,
	);
	assert.equal(plugin.settings.aiSearch.aiCardMode, "manual");
	assert.equal(configure.mock.callCount(), 0);
});

test("native search controls restore text when the only model's card is disabled", async (t) => {
	const { plugin } = fixture(t, "system", { profile: new IDBFactory() });
	await plugin.onload();
	const settings = plugin.settings;
	const scope = settings.settingsScopeRevision;
	await settings.setAiSearchPreferences(
		{
			aiCardMode: "auto",
			aiSearchMode: "semantic",
			aiSearchPreferExact: false,
		},
		scope,
	);
	t.mock.method(plugin.tab, "aiEnabled", (key) => key !== "blink");
	const mode = mountControl(settingRow(plugin.tab, "aiMainList"));
	const card = mountControl(settingRow(plugin.tab, "aiMeaningCards"));
	assert.equal(mode.value, "semantic");
	assert.ok(
		mode.selectEl.options.find(({ value }) => value === "hybrid").disabled,
	);
	assert.ok(!card.disabled && !card.settingEl.hidden);
	const save = t.mock.method(settings, "setAiSearchPreferences");
	card.change("off");
	await save.mock.calls.at(-1).result;
	await settings.refreshSettings();
	assert.equal(settings.aiSearch.aiCardMode, "off");
	assert.equal(settings.aiSearch.aiSearchMode, "textOnly");
	const fallback = mountControl(settingRow(plugin.tab, "aiMainList"));
	assert.equal(fallback.value, "textOnly");
	assert.ok(fallback.disabled);
	mountControl(settingRow(plugin.tab, "aiMeaningCards")).change("manual");
	await save.mock.calls.at(-1).result;
	await settings.refreshSettings();
	assert.equal(settings.aiSearch.aiCardMode, "manual");
	assert.equal(settings.aiSearch.aiSearchPreferExact, false);
	const restored = mountControl(settingRow(plugin.tab, "aiMainList"));
	assert.equal(restored.value, "textOnly");
	assert.ok(!restored.disabled);
});

test("model changes before notifications preserve the usable property assignment", async (t) => {
	t.mock.method(BroadcastChannel.prototype, "postMessage", () => {});
	for (const parallel of [false, true]) {
		for (const reverse of [false, true]) {
			const profile = new IDBFactory();
			const first = fixture(t, "system", { profile });
			const second = fixture(t, "system", {
				profile,
				vault: "/synthetic/other",
			});
			const a = first.plugin.settings;
			const b = second.plugin.settings;
			const checked = [];
			const verifyAlternate = async (id) => {
				checked.push(id);
				return id === "fast" || id === "deep";
			};
			const enable = {
				key: "bge",
				id: "deep",
				expected: null,
				alternate: null,
				verifyAlternate,
			};
			const disable = { ...enable, id: null, expected: "deep" };
			const blink = {
				key: "blink",
				id: "fast",
				expected: null,
				alternate: "deep",
				verifyAlternate,
			};
			await first.plugin.onload();
			assert.ok(await a.setAiEnabledInstallId(enable, 0));
			await second.plugin.onload();
			assert.equal(b.aiPropertiesModel, "bge");
			const operations = [
				() => a.setAiEnabledInstallId(disable, 0),
				() => b.setAiEnabledInstallId(blink, 0),
			];
			if (reverse) {
				operations.reverse();
			}
			if (parallel) {
				assert.deepEqual(
					await Promise.all(operations.map((run) => run())),
					[true, true],
				);
			} else {
				assert.ok(await operations[0]());
				assert.ok(await operations[1]());
			}
			await a.refreshSettings();
			assert.equal(a.aiPropertiesModel, "blink");
			assert.equal(a.aiBgeInstallId, null);
			assert.ok(
				await a.setAiEnabledInstallId(
					{ ...enable, alternate: "fast" },
					0,
				),
			);
			assert.equal(a.aiPropertiesModel, "blink");
			assert.ok(checked.includes("fast"));
			assert.ok(
				![...first.notices, ...second.notices].includes(
					getTranslator("en", "en")("saveSettingsFailed"),
				),
			);
		}
	}
});

test("model choices reject busy settings and stale scopes and skip damaged alternatives", async (t) => {
	const { plugin, notices } = fixture(t, "system", {
		profile: new IDBFactory(),
	});
	await plugin.onload();
	const settings = plugin.settings;
	const verifyAlternate = async () => false;
	const blink = {
		key: "blink",
		id: "fast",
		expected: null,
		alternate: "bad",
		verifyAlternate,
	};
	const bge = {
		key: "bge",
		id: "bad",
		expected: null,
		alternate: null,
		verifyAlternate,
	};
	const pending = settings.setShared(false);
	assert.ok(settings.settingsBusy);
	assert.equal(await settings.setAiEnabledInstallId(blink, 0), false);
	await pending;
	assert.equal(await settings.setAiEnabledInstallId(blink, 0), false);
	assert.equal(settings.aiEnabledInstallId, null);
	assert.ok(await settings.setAiEnabledInstallId(bge, 1));
	assert.equal(settings.aiPropertiesModel, "bge");
	assert.ok(await settings.setAiEnabledInstallId(blink, 1));
	assert.equal(settings.aiPropertiesModel, "blink");
	assert.equal(
		await settings.assignAiModel("search", "bge", "bad", 1),
		false,
	);
	assert.ok(
		!notices.includes(getTranslator("en", "en")("saveSettingsFailed")),
	);
	// A stale operation can request an ID that happens to be active already.
	assert.equal(
		await settings.setAiEnabledInstallId(
			{ ...blink, expected: "replaced" },
			1,
		),
		false,
	);
	assert.equal(settings.aiEnabledInstallId, "fast");
});

test("a scope switch rejects stale AI controls and preserves the first exclusion edit", async (t) => {
	const { plugin, setRead, writes } = fixture(t);
	await plugin.onload();
	plugin.tab.show();
	await flush();
	t.mock.method(plugin.tab, "aiEnabled", () => true);
	const prefs = {
		aiSearchMode: "hybrid",
		aiCardMode: "auto",
		aiSearchPreferExact: true,
	};
	let shared = true;
	let scopeRevision = 0;
	setRead(() => ({ ...prefs, shared, scopeRevision }));
	await plugin.settings.refreshSettings();
	for (const path of ["Local", "Shared"]) {
		const el = mountControl(settingRow(plugin.tab, "aiMeaningCards"));
		const mode = mountControl(settingRow(plugin.tab, "aiMainList"));
		shared = !shared;
		scopeRevision++;
		await plugin.settings.refreshSettings();
		el.change("manual");
		mode.change("semantic");
		const exclusions = plugin.tab.exclusions;
		exclusions.value = path;
		for (const type of ["input", "change", "blur"]) {
			exclusions.inputEl.dispatchEvent(new Event(type));
		}
		await flush();
		assert.equal(writes.length, scopeRevision);
		assert.deepEqual(writes.at(-1), { searchExcludedFolders: [path] });
	}
});
test("native AI options follow language changes while exclusions stay editable", async (t) => {
	const { plugin, setRead, writes } = fixture(t, "en");
	setRead(() => ({ aiSearchMode: "hybrid" }));
	await plugin.onload();
	plugin.tab.show();
	await plugin.settings.refreshSettings();
	const exclusions = plugin.tab.exclusions;
	exclusions.value = "Draft";
	exclusions.inputEl.dispatchEvent(new Event("input"));
	let enabled = true;
	t.mock.method(plugin.tab, "aiEnabled", () => enabled);
	const translate = getTranslator("en", "en");
	const search = plugin.tab
		.getSettingDefinitions()
		.find((group) => group.heading === translate("aiSettings"));
	assert.deepEqual(
		Array.from(search.items, (row) => row.name),
		["aiMainList", "aiExact", "aiMeaningCards"].map((key) =>
			translate(key),
		),
	);
	const mode = mountControl(settingRow(plugin.tab, "aiMainList"));
	const options = [...mode.selectEl.options];
	const card = mountControl(settingRow(plugin.tab, "aiMeaningCards"));
	const exact = mountControl(settingRow(plugin.tab, "aiExact"));
	setRead(() => ({ aiSearchMode: "textOnly", aiCardMode: "manual" }));
	await plugin.settings.refreshSettings();
	assert.equal(card.value, "manual");
	assert.ok(!card.disabled && exact.disabled && exact.settingEl.hidden);
	assert.ok(exact.toggleEl.title);
	assert.equal(
		mode.selectEl.title,
		getTranslator("en", "en")("textOnlyHint"),
	);
	for (const language of Object.keys(LANGUAGE_NAMES)) {
		setRead(() => ({
			language,
			aiSearchMode: "hybrid",
			aiCardMode: "auto",
		}));
		await plugin.settings.refreshSettings();
		const t = getTranslator(language, "en");
		for (const option of options) {
			assert.equal(option.textContent, t(option.value));
		}
		assert.equal(mode.value, "hybrid");
		assert.equal(mode.selectEl.title, t("hybridHint"));
		assert.ok(!card.disabled && !exact.disabled);
		assert.deepEqual(
			card.selectEl.options.map((option) => option.textContent),
			[t("aiCardAuto"), t("aiCardManual"), t("aiCardOff")],
		);
		assert.equal(plugin.tab.exclusions.value, "Draft");
	}
	enabled = false;
	plugin.tab.syncAi();
	card.change("manual");
	mode.change("textOnly");
	assert.ok(mode.disabled && card.disabled && exact.disabled);
	enabled = true;
	plugin.tab.syncAi();
	assert.ok(!mode.disabled && !card.disabled && !exact.disabled);
	setRead(() => ({
		aiSearchMode: "semantic",
		aiCardMode: "manual",
		aiSearchPreferExact: true,
	}));
	await plugin.settings.refreshSettings();
	assert.ok(
		!card.disabled && exact.disabled && exact.value && !mode.disabled,
	);
	assert.deepEqual(writes, []);
});
test("reopening settings retries a failed initial read", async (t) => {
	const { plugin, setRead, notices } = fixture(t);
	setRead(async () => {
		throw new Error("Synthetic read failure");
	});
	await plugin.onload();
	assert.equal(plugin.settings.settingsReady, false);
	assert.equal(notices.length, 1);
	setRead(() => ({ language: "ja" }));
	plugin.tab.show();
	await flush();
	assert.equal(plugin.tab.getControlValue("language"), "ja");
	assert.equal(plugin.tab.dropdown.disabled, false);
});

test("a save picks up a newer cross-window preference and ignores a late stale read", async (t) => {
	const { plugin, setRead, notify } = fixture(t, "ru");
	await plugin.onload();
	plugin.tab.show();
	setRead(() => ({ language: "en" }));
	notify();
	await flush();
	assert.equal(plugin.tab.dropdown.value, "en");

	const stale = Promise.withResolvers();
	setRead(() => stale.promise);
	notify();
	setRead(() => ({ language: "ja" }));
	await plugin.tab.setControlValue("language", "ru");
	stale.resolve({ language: "en" });
	await flush();
	assert.equal(plugin.tab.getControlValue("language"), "ja");
});

test("unloading during the initial read ignores the late preference", async (t) => {
	const { plugin, unload, setRead, notices } = fixture(t, "ru");
	const pending = Promise.withResolvers();
	setRead(() => pending.promise);
	const loading = plugin.onload();
	const originalCommand = plugin.command.name;
	unload();
	pending.resolve({ language: "ja" });
	await loading;
	assert.equal(plugin.command.name, originalCommand);
	assert.equal(notices.length, 0);
});

test("unloading during a save ignores late completion and shows no notification", async (t) => {
	const { plugin, unload, pauseNextWrite, notices } = fixture(t, "ru");
	await plugin.onload();
	plugin.tab.show();
	const originalCommand = plugin.command.name;
	const pending = pauseNextWrite();
	const saving = plugin.tab.setControlValue("language", "en");
	unload();
	pending.reject(new Error("Synthetic closed store"));
	await saving;
	assert.equal(plugin.command.name, originalCommand);
	assert.equal(notices.length, 0);
});

test("a failed save reconciles a concurrent scope and preference change", async (t) => {
	const { plugin, pauseNextWrite, setRead, notify, notices } = fixture(
		t,
		"ru",
	);
	await plugin.onload();
	const pending = pauseNextWrite();
	const saving = plugin.tab.setControlValue("layoutBalance", "4");
	setRead(() => ({
		language: "ja",
		layoutBalance: 7,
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
	const { plugin, notices, pauseNextWrite } = fixture(t);
	await plugin.onload();
	const pending = pauseNextWrite();
	const failed = plugin.settings.dismissReleaseNotes("1.2.0");
	assert.equal(plugin.settings.dismissedReleaseNotesVersion, null);
	assert.equal(plugin.settings.settingsBusy, false);
	pending.reject(new Error("Synthetic release notes write failure"));
	await failed;
	assert.equal(plugin.settings.dismissedReleaseNotesVersion, null);
	assert.equal(notices.length, 1);
	await plugin.settings.dismissReleaseNotes("1.2.0");
	assert.equal(plugin.settings.dismissedReleaseNotesVersion, "1.2.0");
});

test("a search preference can be saved while dismissing a release", async (t) => {
	const { plugin, writes, pauseNextWrite } = fixture(t);
	await plugin.onload();
	const pending = pauseNextWrite();
	const dismiss = plugin.settings.dismissReleaseNotes("1.6.0");
	assert.equal(plugin.settings.settingsBusy, false);
	const filter = plugin.settings.setFullTextSearch(false);
	assert.equal(plugin.settings.settingsBusy, true);
	assert.equal(writes.length, 1);
	pending.resolve();
	await Promise.all([dismiss, filter]);
	assert.deepEqual(writes, [
		{ dismissedReleaseNotesVersion: "1.6.0" },
		{ fullTextSearch: false },
	]);
	assert.equal(plugin.settings.fullTextSearch, false);
	assert.equal(plugin.settings.dismissedReleaseNotesVersion, "1.6.0");
	assert.equal(plugin.settings.settingsBusy, false);
});

test("closing a release during a settings write waits and saves the dismissal only once", async (t) => {
	const { plugin, writes, pauseNextWrite } = fixture(t);
	await plugin.onload();
	const pending = pauseNextWrite();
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
	const { plugin, pauseNextWrite, notices, writes } = fixture(t);
	await plugin.onload();
	const render = () =>
		mountControl(settingRow(plugin.tab, "showNoteProperties"));
	const initial = render();
	assert.equal(initial.value, false);
	const pending = pauseNextWrite();
	const saving = initial.change(true);
	const busy = render();
	assert.equal(busy.value, false);
	assert.equal(busy.disabled, true);
	pending.reject(new Error("Synthetic write failure"));
	await saving;
	assert.equal(render().value, false);
	assert.equal(notices.length, 1);

	await initial.change(true);
	assert.equal(writes.length, 1);
	await render().change(true);
	assert.equal(render().value, true);
	assert.deepEqual(writes.at(-1), {
		showNoteProperties: true,
		notePropertyExceptions: [],
	});
});

test("native slider input stays in its document and change saves the layout once", async (t) => {
	const { plugin, writes } = fixture(t);
	await plugin.onload();
	const document = {};
	const balance = mountSlider(plugin.tab, "layoutBalance", document);
	const spacing = mountSlider(plugin.tab, "blockSpacing", document);
	const draft = { layoutBalance: 45, blockSpacing: 0, gridColumns: 3 };
	balance.input(45);
	spacing.input(0);
	await plugin.settings.refreshSettings();
	assert.deepEqual(writes, []);
	assert.deepEqual(
		structuredClone(plugin.settings.layoutPreferencesFor(document)),
		draft,
	);
	assert.equal(plugin.settings.layoutPreferencesFor({}).blockSpacing, 112);

	spacing.sliderEl.dispatchEvent(new Event("change"));
	await flush();
	assert.deepEqual(writes, [draft]);
	assert.deepEqual(
		structuredClone(plugin.settings.layoutPreferencesFor({})),
		draft,
	);
	assert.equal(plugin.settings.hasLayoutPreview, false);
});

test("a failed native slider commit returns to the saved layout", async (t) => {
	const { plugin, pauseNextWrite, notices } = fixture(t);
	await plugin.onload();
	const document = {};
	const spacing = mountSlider(plugin.tab, "blockSpacing", document);
	const pending = pauseNextWrite();

	spacing.input(0);
	spacing.sliderEl.dispatchEvent(new Event("change"));
	assert.equal(plugin.settings.layoutStateFor(document).phase, "commit");
	assert.equal(plugin.settings.blockSpacing, 112);
	pending.reject(new Error("Synthetic slider write failure"));
	await flush();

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
	const spacing = mountSlider(plugin.tab, "blockSpacing", document);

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

	mountSlider(plugin.tab, "blockSpacing", document).input(0);
	await other.settings.setShared(false);
	await plugin.settings.refreshSettings();
	assert.equal(plugin.settings.layoutStateFor(document).phase, "idle");
	assert.equal(plugin.settings.layoutBalance, 60);
	assert.equal(
		plugin.settings.layoutPreferencesFor(document).blockSpacing,
		112,
	);
});

test("exclusions sync during a slider preview, preserve a draft and reject stale edits across scopes", async (t) => {
	const { plugin, writes, setRead } = fixture(t);
	await plugin.onload();
	const exclusions = mountControl(
		settingRow(plugin.tab, "searchExcludedFolders"),
	);
	mountSlider(plugin.tab, "blockSpacing", {}).input(0);
	setRead(() => ({ searchExcludedFolders: ["Archive"] }));
	await plugin.settings.refreshSettings();
	assert.equal(exclusions.value, "Archive");
	exclusions.value = "Draft";
	exclusions.inputEl.dispatchEvent(new Event("input"));
	setRead(() => ({ searchExcludedFolders: ["Other"] }));
	await plugin.settings.refreshSettings();
	assert.equal(exclusions.value, "Draft");
	setRead(() => ({ shared: false, scopeRevision: 1 }));
	await plugin.settings.refreshSettings();
	exclusions.inputEl.dispatchEvent(new Event("change"));
	assert.deepEqual(writes, []);
});

test("late slider changes cannot commit another window's draft or revive a closed tab", async (t) => {
	const { plugin, writes } = fixture(t);
	await plugin.onload();
	plugin.tab.show();
	await plugin.settings.refreshSettings();
	const firstWindow = {};
	const secondWindow = {};
	const balance = mountSlider(plugin.tab, "layoutBalance", firstWindow);
	const spacing = mountSlider(plugin.tab, "blockSpacing", secondWindow);

	balance.input(80);
	spacing.input(0);
	balance.sliderEl.dispatchEvent(new Event("change"));
	await flush();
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

	plugin.tab.hide();
	spacing.sliderEl.dispatchEvent(new Event("change"));
	await flush();
	assert.equal(plugin.settings.layoutStateFor(secondWindow).phase, "idle");
	assert.deepEqual(writes, []);
});

test("a stale Escape from one native slider preserves the other slider's active edit", async (t) => {
	const { plugin } = fixture(t);
	await plugin.onload();
	const document = {};
	const balance = mountSlider(plugin.tab, "layoutBalance", document);
	const spacing = mountSlider(plugin.tab, "blockSpacing", document);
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
