import {
	Notice,
	TFile,
	TFolder,
	parseLinktext,
	type App,
	type Menu,
	type MenuItem,
	type TAbstractFile,
	type WorkspaceLeaf,
} from "obsidian";
import type { Translate } from "../i18n";

type Click = (event: MouseEvent | KeyboardEvent) => unknown;

/** Keep Obsidian's commands and observe edits that affect the graph camera. */
export class NativeFileMenu {
	private readonly subscriptions = new Set<() => void>();

	constructor(
		private readonly app: App,
		private readonly t: Translate,
	) {}

	addItems(
		menu: Menu,
		target: TAbstractFile,
		leaf: WorkspaceLeaf,
		beginCreation: () => (file: TFile) => void,
		onDelete: (run: () => unknown) => Promise<void>,
	): void {
		let hasDelete = false;
		const original = Object.getOwnPropertyDescriptor(menu, "addItem");
		const addItem = menu.addItem.bind(menu);
		menu.addItem = (build: (item: MenuItem) => unknown) =>
			addItem((item: MenuItem) => {
				let icon: string | null | undefined;
				let section: string | undefined;
				let click: Click | undefined;
				let building = true;
				const proxy = new Proxy(item, {
					get(target, key) {
						if (key === "onClick" && building) {
							return (callback: Click) => {
								click = callback;
								return proxy;
							};
						}
						const method: unknown = Reflect.get(target, key);
						if (typeof method === "function") {
							return (...args: unknown[]) => {
								if (building && key === "setIcon") {
									icon = args[0] as string | null;
								}
								if (building && key === "setSection") {
									section = args[0] as string;
								}
								const result: unknown = Reflect.apply(
									method,
									target,
									args,
								);
								return result === target ? proxy : result;
							};
						}
						return method;
					},
				});
				try {
					build(proxy);
				} finally {
					building = false;
				}
				const extension =
					section === "action-primary"
						? icon === "lucide-layout-dashboard"
							? "canvas"
							: icon === "lucide-layout-list"
								? "base"
								: undefined
						: undefined;
				const run = click;
				if (!run) {
					return;
				}
				if (section === "danger" && icon === "lucide-trash-2") {
					hasDelete = true;
					item.onClick((event) => onDelete(() => run(event)));
				} else if (extension && target instanceof TFolder) {
					item.onClick((event) =>
						this.observe(
							target,
							extension,
							() => run(event),
							beginCreation(),
						),
					);
				} else {
					item.onClick(run);
				}
			});
		try {
			this.populate(menu, target, leaf);
		} finally {
			if (original) {
				Object.defineProperty(menu, "addItem", original);
			} else {
				Reflect.deleteProperty(menu, "addItem");
			}
		}
		// Link menus and older hosts can omit Delete. Always use Obsidian's prompt.
		if (target.parent && !hasDelete) {
			menu.addItem((item) =>
				item
					.setTitle(this.t("deleteGraphItem"))
					.setSection("danger")
					.setIcon("lucide-trash-2")
					.setWarning(true)
					.onClick(() =>
						onDelete(() =>
							this.app.fileManager.promptForDeletion(target),
						),
					),
			);
		}
	}

	private populate(
		menu: Menu,
		target: TAbstractFile,
		leaf: WorkspaceLeaf,
	): void {
		const { workspace, metadataCache } = this.app;
		if (target instanceof TFolder) {
			// Search, Canvas and Bases require the Explorer source.
			workspace.trigger(
				"file-menu",
				menu,
				target,
				"file-explorer-context-menu",
			);
			return;
		}
		const { path } = target;
		const link = parseLinktext(path);
		const usesLinkMenu =
			target instanceof TFile &&
			!link.subpath &&
			metadataCache.getFirstLinkpathDest(link.path, "") === target &&
			workspace.handleLinkContextMenu(menu, path, "", leaf);
		if (!usesLinkMenu) {
			workspace.trigger(
				"file-menu",
				menu,
				target,
				"gridboard-context-menu",
				leaf,
			);
		}
	}

	/** Match only a file both created and opened while the original action runs. */
	private async observe(
		folder: TFolder,
		extension: string,
		run: () => unknown,
		created: (file: TFile) => void,
	): Promise<void> {
		const { vault, workspace } = this.app;
		const candidates = new Set<TFile>();
		const opened = new Set<TFile>();
		const create = vault.on("create", (file) => {
			if (
				file instanceof TFile &&
				file.parent === folder &&
				file.extension === extension
			) {
				candidates.add(file);
			}
		});
		const open = workspace.on("file-open", (file) => {
			if (file) {
				opened.add(file);
			}
		});
		const stop = () => {
			if (this.subscriptions.delete(stop)) {
				vault.offref(create);
				workspace.offref(open);
			}
		};
		this.subscriptions.add(stop);
		try {
			await run();
			if (this.subscriptions.has(stop)) {
				const active = workspace.getActiveFile();
				if (active) {
					opened.add(active);
				}
				const matches = [...candidates].filter((file) =>
					opened.has(file),
				);
				if (matches.length === 1) {
					created(matches[0]!);
				}
			}
		} catch {
			if (this.subscriptions.has(stop)) {
				new Notice(this.t("folderItemActionFailed"));
			}
		} finally {
			stop();
		}
	}

	dispose(): void {
		for (const stop of this.subscriptions) {
			stop();
		}
	}
}
