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
		colorOverrides: { light: {}, dark: {} },
		searchScope: "all",
		collapsedFolders: [],
		imagePreviews: false,
		splitOnOpen: false,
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
	const icons = new Map();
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
		registerView(_type, createView) {
			this.createView = createView;
		}
		registerHoverLinkSource() {}
		registerEvent() {}
		addRibbonIcon(icon) {
			this.ribbonIcon = icon;
			this.ribbonIconSvg = icons.get(icon);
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
				options: {},
				addOptions(value) {
					this.options = value;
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
				addIcon: (id, svg) => icons.set(id, svg),
				removeIcon: (id) => icons.delete(id),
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

test("the ribbon and graph view use the same registered Grid Board icon", async (t) => {
	const { plugin } = fixture(t);
	await plugin.onload();
	assert.equal(plugin.ribbonIcon, "gridboard-linked-levels");
	assert.equal(plugin.createView({}).getIcon(), plugin.ribbonIcon);
	assert.match(plugin.ribbonIconSvg, /stroke="currentColor"/);
});

test("profile language updates commands and settings without restarting the plugin", async (t) => {
	const { plugin } = fixture(t, "ru");
	await plugin.onload();
	assert.equal(plugin.command.name, "Grid Board: Открыть граф");
	plugin.tab.show();
	const setting = settingRows(plugin.tab)[1];
	assert.equal(setting.name, "Язык интерфейса");
	assert.deepEqual(Object.keys(plugin.tab.dropdown.options), [
		"system",
		"en",
		"ru",
		"kk",
		"be",
		"uz",
		"zh",
		"zh-TW",
		"ja",
	]);
	await plugin.tab.dropdown.change("en");
	assert.equal(plugin.command.name, "Grid Board: Open graph");
	assert.equal(plugin.tab.getControlValue("language"), "en");
	assert.equal(settingRows(plugin.tab)[1].name, "Interface language");
});

test("the scope toggle saves local changes and promotes both preferences for another vault", async (t) => {
	const profile = new IDBFactory();
	const { plugin, notices } = fixture(t, "system", { profile });
	await plugin.onload();
	plugin.tab.show();
	assert.equal(plugin.tab.toggle.value, true);
	await plugin.tab.toggle.change(false);
	assert.equal(plugin.tab.toggle.value, false);

	await plugin.tab.dropdown.change("ja");
	await plugin.tab.setControlValue("layoutBalance", "4");

	await plugin.tab.toggle.change(true);
	assert.equal(plugin.tab.toggle.value, true);
	const other = fixture(t, "system", {
		profile,
		vault: "/synthetic/other",
	}).plugin;
	await other.onload();
	assert.equal(other.tab.getControlValue("shared"), true);
	assert.equal(other.tab.getControlValue("language"), "ja");
	assert.equal(other.tab.getControlValue("layoutBalance"), 4);
	assert.deepEqual(notices, []);
});

test("pending saves disable selection and failed saves retain the committed language", async (t) => {
	const { plugin, setWrite, notices } = fixture(t, "ru");
	await plugin.onload();
	plugin.tab.show();
	const pending = deferred();
	setWrite(() => pending.promise);
	const save = plugin.tab.setControlValue("language", "en");
	assert.equal(plugin.tab.dropdown.disabled, true);
	assert.equal(plugin.tab.getControlValue("language"), "ru");
	pending.reject(new Error("Synthetic write failure"));
	await save;
	assert.equal(plugin.tab.getControlValue("language"), "ru");
	assert.equal(plugin.command.name, "Grid Board: Открыть граф");
	assert.equal(plugin.tab.dropdown.disabled, false);
	assert.match(notices[0], /Не удалось сохранить/u);
});

test("initial read failure keeps automatic text and reopening settings retries", async (t) => {
	const { plugin, setRead, notices } = fixture(t);
	setRead(async () => {
		throw new Error("Synthetic read failure");
	});
	await plugin.onload();
	assert.equal(plugin.command.name, "Grid Board: Open graph");
	assert.equal(plugin.settings.settingsReady, false);
	assert.match(notices[0], /Could not read/u);
	const retry = deferred();
	setRead(() => retry.promise);
	plugin.tab.show();
	retry.resolve("ja");
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(plugin.tab.getControlValue("language"), "ja");
	assert.equal(plugin.tab.dropdown.disabled, false);
});

test("a stale cross-window read cannot overwrite a later language choice", async (t) => {
	const { plugin, setRead, notify } = fixture(t, "ru");
	await plugin.onload();
	const stale = deferred();
	setRead(() => stale.promise);
	notify();
	setRead(async () => "ja");
	await plugin.tab.setControlValue("language", "ja");
	stale.resolve("ru");
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(plugin.tab.getControlValue("language"), "ja");
});

test("unloading during a save ignores late completion and shows no notification", async (t) => {
	const { plugin, setWrite, notices } = fixture(t, "ru");
	await plugin.onload();
	plugin.tab.show();
	const pending = deferred();
	setWrite(() => pending.promise);
	const saving = plugin.tab.setControlValue("language", "en");
	plugin.cleanup.forEach((fn) => fn());
	pending.reject(new Error("Synthetic closed store"));
	await saving;
	assert.equal(plugin.command.name, "Grid Board: Открыть граф");
	assert.equal(notices.length, 0);
});

test("a committed change from another window refreshes the registered interface", async (t) => {
	const { plugin, setRead, notify } = fixture(t, "ru");
	await plugin.onload();
	setRead(async () => "en");
	notify();
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(plugin.command.name, "Grid Board: Open graph");
	assert.equal(plugin.tab.getControlValue("language"), "en");
});

test("saving reconciles a concurrent window's later committed preference", async (t) => {
	const { plugin, setRead, setWrite } = fixture(t, "ru");
	await plugin.onload();
	setWrite(async () => {});
	setRead(async () => "ja");
	await plugin.tab.setControlValue("language", "en");
	assert.equal(plugin.tab.getControlValue("language"), "ja");
	assert.equal(settingRows(plugin.tab)[1].name, "表示言語");
});

test("unloading during the initial read ignores the late preference", async (t) => {
	const { plugin, setRead, notices } = fixture(t, "ru");
	const pending = deferred();
	setRead(() => pending.promise);
	const loading = plugin.onload();
	plugin.cleanup.forEach((fn) => fn());
	pending.resolve("ja");
	await loading;
	assert.equal(plugin.command.name, "Grid Board: Open graph");
	assert.equal(notices.length, 0);
});

test("a failed save still reconciles a profile change received while saving", async (t) => {
	const { plugin, setRead, setWrite, notify } = fixture(t, "ru");
	await plugin.onload();
	const pending = deferred();
	setWrite(() => pending.promise);
	const saving = plugin.tab.setControlValue("language", "ja");
	setRead(async () => "en");
	notify();
	pending.reject(new Error("Synthetic local write failure"));
	await saving;
	assert.equal(plugin.command.name, "Grid Board: Open graph");
	assert.equal(plugin.tab.getControlValue("language"), "en");
});

test("balance changes remain committed until saved and reject invalid input", async (t) => {
	const { plugin, setWrite, notices } = fixture(t);
	await plugin.onload();
	const pending = deferred();
	setWrite(() => pending.promise);
	const saving = plugin.tab.setControlValue("layoutBalance", "4");
	assert.equal(plugin.settings.layoutBalance, 0);
	assert.equal(plugin.settings.settingsBusy, true);
	pending.resolve({
		language: "system",
		layoutBalance: 4,
		collapsedFolders: [],
		shared: true,
		scopeRevision: 0,
	});
	await saving;
	assert.equal(plugin.settings.layoutBalance, 4);
	await plugin.tab.setControlValue("layoutBalance", "101");
	assert.equal(plugin.settings.layoutBalance, 4);
	assert.match(notices.at(-1), /−100/iu);
});

test("a rejected stale scope write reconciles language, balance and scope together", async (t) => {
	const { plugin, setWrite, setRead, notices } = fixture(t, "ru");
	await plugin.onload();
	setWrite(async () => {
		throw new Error("Settings scope changed");
	});
	setRead(async () => ({
		language: "ja",
		layoutBalance: 7,
		collapsedFolders: [],
		shared: false,
		scopeRevision: 1,
	}));
	await plugin.tab.setControlValue("layoutBalance", "4");
	assert.equal(plugin.tab.getControlValue("shared"), false);
	assert.equal(plugin.tab.getControlValue("layoutBalance"), 7);
	assert.equal(plugin.tab.getControlValue("language"), "ja");
	assert.equal(plugin.settings.settingsBusy, false);
	assert.equal(notices.length, 1);
});

for (const {
	key,
	index,
	limits,
	initial,
	first,
	last,
	initialLabel,
	firstLabel,
} of [
	{
		key: "layoutBalance",
		index: 2,
		limits: [-100, 100, 1],
		initial: 0,
		first: -100,
		last: 100,
		initialLabel: "Square",
		firstLabel: "One column",
	},
	{
		key: "blockSpacing",
		index: 3,
		limits: [0, 500, 4],
		initial: 112,
		first: 0,
		last: 500,
		initialLabel: "112 px",
		firstLabel: "0 px",
	},
]) {
	test(`${key} settings preview input and commit only on change`, async (t) => {
		const { plugin } = fixture(t);
		await plugin.onload();
		let input;
		const output = { value: "" };
		const sliderEl = new EventTarget();
		sliderEl.setAttribute = (key, value) => {
			sliderEl[key] = value;
		};
		const slider = {
			sliderEl,
			setLimits(min, max, step) {
				assert.deepEqual([min, max, step], limits);
				return this;
			},
			setValue(value) {
				sliderEl.valueAsNumber = value;
				return this;
			},
			setDisabled(value) {
				this.disabled = value;
				return this;
			},
			onChange(callback) {
				input = callback;
				return this;
			},
		};
		const renderControl = () =>
			settingRows(plugin.tab)[index].render({
				setName() {},
				setDesc() {},
				controlEl: { createEl: () => output },
				addSlider(render) {
					render(slider);
				},
			});
		renderControl();
		assert.equal(output.value, initialLabel);
		sliderEl.valueAsNumber = first;
		input(first);
		assert.equal(plugin.settings[key], initial);
		assert.equal(output.value, firstLabel);
		assert.equal(sliderEl["aria-valuetext"], firstLabel);
		sliderEl.dispatchEvent(new Event("change"));
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(plugin.settings[key], first);
		assert.equal(plugin.tab.getControlValue(key), first);
		renderControl();
		sliderEl.valueAsNumber = last;
		input(last);
		sliderEl.dispatchEvent(new Event("change"));
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(plugin.settings[key], last);
	});
}

test("search scope persists through the plugin, follows vault promotion and handles save failures", async (t) => {
	const profile = new IDBFactory();
	const { plugin, notices } = fixture(t, "system", { profile });
	await plugin.onload();
	assert.equal(plugin.settings.searchScope, "all");
	await plugin.settings.setShared(false);
	await plugin.settings.setSearchScope("folders");
	await plugin.settings.setShared(true);
	const other = fixture(t, "system", {
		profile,
		vault: "/synthetic/search-other",
	}).plugin;
	await other.onload();
	assert.equal(other.settings.searchScope, "folders");
	await plugin.settings.setSearchScope("invalid");
	assert.equal(plugin.settings.searchScope, "folders");
	assert.equal(notices.length, 1);
	const failed = fixture(t);
	await failed.plugin.onload();
	failed.setWrite(() => {
		throw new Error("Synthetic save failure");
	});
	await failed.plugin.settings.setSearchScope("files");
	assert.equal(failed.plugin.settings.searchScope, "all");
	assert.equal(failed.notices.length, 1);
});

test("the plugin promotes both theme palettes and resets only the requested one", async (t) => {
	const profile = new IDBFactory();
	const { plugin, notices } = fixture(t, "system", { profile });
	await plugin.onload();
	await plugin.tab.setControlValue("shared", false);
	await plugin.settings.setPaletteColor("light", "folder", "#22c55e");
	await plugin.settings.setPaletteColor("dark", "script", "#885566");
	await plugin.tab.setControlValue("shared", true);
	const other = fixture(t, "system", {
		profile,
		vault: "/synthetic/other",
	}).plugin;
	await other.onload();
	assert.equal(other.settings.colorOverrides.light.folder, "#22c55e");
	assert.equal(other.settings.colorOverrides.dark.script, "#885566");
	await plugin.settings.setPaletteColor("light", "folder", "invalid");
	assert.equal(plugin.settings.colorOverrides.light.folder, "#22c55e");
	assert.equal(notices.length, 1);
	await plugin.settings.resetPalette("light");
	await other.settings.refreshSettings();
	assert.equal(other.settings.colorOverrides.light.folder, undefined);
	assert.equal(other.settings.colorOverrides.dark.script, "#885566");
});

test("plugin settings group the localized controls by their purpose", async (t) => {
	const { plugin } = fixture(t, "system", { profile: new IDBFactory() });
	await plugin.onload();
	await plugin.settings.setLanguage("ru");
	const definitions = plugin.tab.getSettingDefinitions();
	assert.deepEqual(
		Array.from(definitions, ({ type, heading }) => [type, heading]),
		[
			["group", undefined],
			["group", "Раскладка"],
			["group", "Отображение"],
			["group", "Поведение"],
			["group", "Цвета"],
		],
	);
	assert.deepEqual(
		Array.from(definitions, ({ items }) =>
			Array.from(items, ({ name }) => name),
		),
		[
			["Общие настройки для хранилищ", "Язык интерфейса"],
			["Баланс раскладки", "Расстояние между блоками"],
			["Отображать превью картинок"],
			["Делить экран при открытии заметок и файлов"],
			[
				"Тёмная тема",
				"Цвет папок",
				"Markdown",
				"JSON",
				"Изображения",
				"PDF",
				"Скрипты",
				"Остальные файлы",
			],
		],
	);
});

test("the native split-screen switch uses committed state and ignores replaced controls", async (t) => {
	const { plugin, setWrite, notices } = fixture(t, "ru");
	assert.equal(plugin.settings.splitOnOpen, true);
	await plugin.onload();
	const render = () => {
		const group = plugin.tab
			.getSettingDefinitions()
			.find(({ heading }) => heading === "Поведение");
		assert.ok(group);
		assert.equal(group.items[0].desc, undefined);
		const toggle = {
			toggleEl: {
				attributes: new Map(),
				setAttribute(name, value) {
					this.attributes.set(name, value);
				},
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
		const setting = {
			descEl: { id: "" },
			setName() {},
			setDesc(desc) {
				this.descEl.textContent = desc;
			},
			addToggle: (render) => render(toggle),
		};
		group.items[0].render(setting);
		assert.equal(setting.descEl.textContent, undefined);
		assert.equal(toggle.toggleEl.attributes.has("aria-describedby"), false);
		assert.equal(
			toggle.toggleEl.attributes.get("aria-label"),
			"Делить экран при открытии заметок и файлов",
		);
		return toggle;
	};
	const initial = render();
	assert.equal(initial.value, false);
	assert.equal(initial.disabled, false);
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
	setWrite(async () => undefined);
	await initial.change(true);
	assert.equal(plugin.settings.splitOnOpen, false);
	await render().change(true);
	assert.equal(render().value, true);
});

test("the localized image preview switch saves its boolean value", async (t) => {
	const { plugin } = fixture(t, "system", { profile: new IDBFactory() });
	await plugin.onload();
	await plugin.settings.setLanguage("ru");
	const definition = settingRows(plugin.tab).find(
		({ name }) => name === "Отображать превью картинок",
	);
	assert.ok(definition);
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
	assert.equal(toggle.value, false);
	assert.equal(toggle.disabled, false);
	await toggle.change(true);
	assert.equal(plugin.settings.imagePreviews, true);
});

test("spacing settings persist across vault promotion and reject invalid values", async (t) => {
	const profile = new IDBFactory();
	const { plugin, notices } = fixture(t, "system", { profile });
	await plugin.onload();
	assert.equal(plugin.settings.blockSpacing, 112);
	await plugin.tab.setControlValue("shared", false);
	await plugin.tab.setControlValue("blockSpacing", "0");
	await plugin.tab.setControlValue("shared", true);
	const other = fixture(t, "system", {
		profile,
		vault: "/synthetic/other-spacing",
	}).plugin;
	await other.onload();
	assert.equal(other.tab.getControlValue("blockSpacing"), 0);
	await plugin.tab.setControlValue("blockSpacing", 3);
	assert.equal(plugin.settings.blockSpacing, 0);
	assert.deepEqual(notices, [
		"Choose a spacing from 0 to 500 px in steps of 4.",
	]);
	await plugin.tab.setControlValue("blockSpacing", 500);
	assert.equal(plugin.settings.blockSpacing, 500);
});

test("layout preview stays local, survives unchanged refresh, and commits the pair atomically", async (t) => {
	const profile = new IDBFactory();
	const { plugin } = fixture(t, "system", { profile });
	const other = fixture(t, "system", {
		profile,
		vault: "/synthetic/live-other",
	}).plugin;
	await plugin.onload();
	await other.onload();
	const owner = {};
	plugin.settings.previewLayoutPreferences({ layoutBalance: 45 }, owner);
	plugin.settings.previewLayoutPreferences({ blockSpacing: 0 }, owner);
	assert.equal(plugin.settings.layoutBalance, 0);
	assert.equal(plugin.settings.blockSpacing, 112);
	assert.deepEqual(
		JSON.parse(JSON.stringify(plugin.settings.layoutPreferencesFor())),
		{
			layoutBalance: 45,
			blockSpacing: 0,
		},
	);
	await plugin.settings.refreshSettings();
	assert.equal(plugin.settings.hasLayoutPreview, true);
	await other.settings.refreshSettings();
	assert.equal(other.settings.layoutBalance, 0);
	assert.equal(other.settings.blockSpacing, 112);
	await plugin.settings.commitLayoutPreferences(
		plugin.settings.layoutPreferencesFor(),
	);
	await other.settings.refreshSettings();
	assert.equal(other.settings.layoutBalance, 45);
	assert.equal(other.settings.blockSpacing, 0);
	assert.equal(plugin.settings.hasLayoutPreview, false);
});

test("layout preview cancels on owner dismissal or external layout changes, but not color changes", async (t) => {
	const profile = new IDBFactory();
	const { plugin } = fixture(t, "system", { profile });
	const other = fixture(t, "system", {
		profile,
		vault: "/synthetic/live-other",
	}).plugin;
	await plugin.onload();
	await other.onload();
	const owner = {};
	plugin.settings.previewLayoutPreferences({ blockSpacing: 0 }, owner);
	plugin.settings.cancelLayoutPreview({});
	assert.equal(plugin.settings.hasLayoutPreview, true);
	await other.settings.setPaletteColor("dark", "folder", "#22c55e");
	await plugin.settings.refreshSettings();
	assert.equal(plugin.settings.hasLayoutPreview, true);
	plugin.settings.cancelLayoutPreview(owner);
	assert.equal(plugin.settings.hasLayoutPreview, false);
	assert.equal(plugin.settings.layoutPreferencesFor().blockSpacing, 112);
	plugin.settings.previewLayoutPreferences({ blockSpacing: 0 }, owner);
	await other.settings.setLayoutBalance(60);
	await plugin.settings.refreshSettings();
	assert.equal(plugin.settings.hasLayoutPreview, false);
	assert.equal(plugin.settings.layoutPreferencesFor().layoutBalance, 60);
	assert.equal(plugin.settings.layoutPreferencesFor().blockSpacing, 112);
});

test("layout preview preserves native controls on reread, rolls back failed writes and cancels unchanged scope changes", async (t) => {
	const { plugin, setWrite, notices } = fixture(t);
	await plugin.onload();
	plugin.tab.show();
	await new Promise((resolve) => setImmediate(resolve));
	const dropdown = plugin.tab.dropdown;
	const owner = {};
	plugin.settings.previewLayoutPreferences({ blockSpacing: 0 }, owner);
	await plugin.settings.refreshSettings();
	assert.equal(plugin.tab.dropdown, dropdown);
	setWrite(async () => {
		throw new Error("synthetic write failure");
	});
	await plugin.settings.commitLayoutPreferences(
		plugin.settings.layoutPreferencesFor(),
	);
	assert.equal(plugin.settings.hasLayoutPreview, false);
	assert.equal(plugin.settings.layoutPreferencesFor().blockSpacing, 112);
	assert.equal(notices.length, 1);
	const profile = new IDBFactory();
	const first = fixture(t, "system", { profile }).plugin;
	const other = fixture(t, "system", {
		profile,
		vault: "/synthetic/live-scope",
	}).plugin;
	await first.onload();
	await other.onload();
	first.settings.previewLayoutPreferences({ blockSpacing: 0 }, owner);
	await other.settings.setShared(false);
	await first.settings.refreshSettings();
	assert.equal(first.settings.hasLayoutPreview, false);
	assert.equal(first.settings.blockSpacing, 112);
});

test("starting preview in another window resets the previous window's draft", async (t) => {
	const { plugin } = fixture(t);
	await plugin.onload();
	const first = {};
	const second = {};
	plugin.settings.previewLayoutPreferences({ layoutBalance: 80 }, {}, first);
	assert.equal(plugin.settings.layoutStateFor(first).phase, "preview");
	assert.equal(plugin.settings.layoutStateFor(second).phase, "idle");
	plugin.settings.previewLayoutPreferences({ blockSpacing: 0 }, {}, second);
	assert.equal(plugin.settings.layoutStateFor(first).phase, "idle");
	assert.deepEqual(
		JSON.parse(
			JSON.stringify(plugin.settings.layoutPreferencesFor(second)),
		),
		{
			layoutBalance: 0,
			blockSpacing: 0,
		},
	);
});

test("source-less layout setters never expose an unconfirmed draft to any document", async (t) => {
	const { plugin, setWrite } = fixture(t);
	await plugin.onload();
	const pending = deferred();
	setWrite(() => pending.promise);
	const saved = plugin.settings.setBlockSpacing(0);
	try {
		assert.equal(plugin.settings.settingsBusy, true);
		assert.equal(plugin.settings.hasLayoutPreview, false);
		assert.equal(plugin.settings.layoutStateFor({}).phase, "idle");
		assert.equal(plugin.settings.blockSpacing, 112);
	} finally {
		pending.reject(new Error("synthetic failure"));
		await saved;
	}
	assert.equal(plugin.settings.blockSpacing, 112);
});

test("cross-window preview switches retain the newly active settings control and isolate reads", async (t) => {
	const { plugin } = fixture(t);
	await plugin.onload();
	plugin.tab.show();
	await new Promise((resolve) => setImmediate(resolve));
	const first = {};
	const second = {};
	plugin.settings.previewLayoutPreferences({ layoutBalance: 80 }, {}, first);
	const dropdown = plugin.tab.dropdown;
	plugin.settings.previewLayoutPreferences(
		{ blockSpacing: 0 },
		plugin.tab,
		second,
	);
	assert.equal(plugin.tab.dropdown, dropdown);
	assert.equal(plugin.settings.layoutPreferencesFor(first).blockSpacing, 112);
	assert.equal(plugin.settings.layoutPreferencesFor(second).blockSpacing, 0);
});

test("external language updates native selection without rebuilding an active preview", async (t) => {
	const profile = new IDBFactory();
	const { plugin } = fixture(t, "system", { profile });
	const other = fixture(t, "system", {
		profile,
		vault: "/synthetic/live-language",
	}).plugin;
	await plugin.onload();
	await other.onload();
	plugin.tab.show();
	await new Promise((resolve) => setImmediate(resolve));
	const dropdown = plugin.tab.dropdown;
	plugin.settings.previewLayoutPreferences({ blockSpacing: 0 }, plugin.tab);
	await other.settings.setLanguage("ru");
	await plugin.settings.refreshSettings();
	assert.equal(plugin.tab.dropdown, dropdown);
	assert.equal(dropdown.value, "ru");
	assert.equal(plugin.settings.hasLayoutPreview, true);
});

function mountSlider(tab, index, document) {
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
			this.input = callback;
			return this;
		},
	};
	settingRows(tab)[index].render({
		setName() {},
		setDesc() {},
		controlEl: { createEl: () => ({}) },
		addSlider(render) {
			render(slider);
		},
	});
	return slider;
}

test("a late slider change from the previous window cannot discard or persist another draft", async (t) => {
	const { plugin } = fixture(t);
	await plugin.onload();
	const slider = mountSlider(plugin.tab, 2, {});
	const { sliderEl } = slider;
	sliderEl.valueAsNumber = 80;
	slider.input(80);
	const secondWindow = {};
	plugin.settings.previewLayoutPreferences(
		{ blockSpacing: 0 },
		{},
		secondWindow,
	);
	sliderEl.dispatchEvent(new Event("change"));
	sliderEl.dispatchEvent(
		Object.assign(new Event("keydown"), { key: "Escape" }),
	);
	await new Promise((resolve) => setImmediate(resolve));
	assert.equal(
		plugin.settings.layoutBalance,
		0,
		"cancelled balance reached the store",
	);
	assert.equal(plugin.settings.layoutStateFor(secondWindow).phase, "preview");
	assert.equal(
		plugin.settings.layoutPreferencesFor(secondWindow).blockSpacing,
		0,
	);
});

test("a stale Escape from one native slider preserves the other slider's active edit", async (t) => {
	const { plugin } = fixture(t);
	await plugin.onload();
	const document = {};
	const balance = mountSlider(plugin.tab, 2, document);
	const spacing = mountSlider(plugin.tab, 3, document);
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

test("concurrent folder edits reach both settings controllers without finishing a slider draft", async (t) => {
	const profile = new IDBFactory();
	const { plugin } = fixture(t, "system", { profile });
	const other = fixture(t, "system", { profile }).plugin;
	await Promise.all([plugin.onload(), other.onload()]);
	const document = {};
	plugin.settings.previewLayoutPreferences({ blockSpacing: 0 }, {}, document);
	await Promise.all([
		plugin.settings.setFoldersCollapsed(["agent", "agent/history"], true),
		other.settings.setFoldersCollapsed(["notes/history"], true),
	]);
	await Promise.all([
		plugin.settings.refreshSettings(),
		other.settings.refreshSettings(),
	]);
	for (const window of [plugin, other]) {
		assert.deepEqual(Array.from(window.settings.collapsedFolders), [
			"agent",
			"agent/history",
			"notes/history",
		]);
	}
	assert.equal(
		plugin.settings.layoutPreferencesFor(document).blockSpacing,
		0,
	);
	assert.equal(plugin.settings.hasLayoutPreview, true);
});
