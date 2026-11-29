import {
	TFile,
	type App,
	type Menu,
	type MenuItem,
	type TFolder,
} from "obsidian";

type Click = (event: MouseEvent | KeyboardEvent) => unknown;

/** Observe Obsidian's Canvas and Bases actions through the public menu and vault APIs. */
export class NativeCreationMenu {
	private readonly subscriptions = new Set<() => void>();

	constructor(private readonly app: App) {}

	addItems(
		menu: Menu,
		folder: TFolder,
		populate: () => void,
		beginCreation: () => (file: TFile) => void,
		failed: () => void,
	): void {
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
				if (click) {
					const run = click;
					item.onClick(
						extension
							? (event) =>
									this.observe(
										folder,
										extension,
										() => run(event),
										beginCreation(),
										failed,
									)
							: run,
					);
				}
			});
		try {
			populate();
		} finally {
			if (original) {
				Object.defineProperty(menu, "addItem", original);
			} else {
				Reflect.deleteProperty(menu, "addItem");
			}
		}
	}

	/** Match only a file both created and opened while the original action runs. */
	private async observe(
		folder: TFolder,
		extension: string,
		run: () => unknown,
		created: (file: TFile) => void,
		failed: () => void,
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
				failed();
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
