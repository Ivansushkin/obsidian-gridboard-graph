import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import { posix } from "node:path";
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

export class TFile {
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

export class TFolder {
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

export class GraphSurface {
	constructor(_container, actions) {
		this.actions = actions;
	}
	applyLayoutState() {}
	setColorOverrides() {}
	setSearchOptions() {}
	setSettingsState() {}
	setSplitOnOpen() {}
	setSplitFile() {}
	dispose() {}
}

export const noSource = { subscribe: () => () => {}, refreshAfterEdit() {} };

export function load(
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
				FileView: class FileView {},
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
				parseLinktext: (path) => ({ path, subpath: "" }),
				...app.obsidian,
			};
		},
	});
	return module.exports;
}
