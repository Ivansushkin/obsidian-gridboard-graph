import {
	Modal,
	Notice,
	TFolder,
	type App,
	type Menu,
	type TAbstractFile,
	type TFile,
	type Vault,
} from "obsidian";
import type { Messages, Translate } from "../i18n";
import { NativeCreationMenu } from "./native-creation-menu";

type CreationListener = (file: TAbstractFile) => void;

type FolderAction =
	| "newFolderNote"
	| "newSubfolder"
	| "duplicateGraphFolder"
	| "renameGraphFolder";

const folderQueues = new WeakMap<Vault, Promise<void>>();

function childPath(parent: string, name: string): string {
	return parent === "/" ? name : `${parent}/${name}`;
}

/** Add folder operations and let Obsidian contribute its Explorer commands. */
export class FolderMenu {
	private dialog?: Modal;
	private readonly native: NativeCreationMenu;

	constructor(
		private readonly app: App,
		private readonly t: Translate,
		private readonly openNote: (file: TFile) => void | Promise<void>,
	) {
		this.native = new NativeCreationMenu(app);
	}

	populate(
		menu: Menu,
		folder: TFolder,
		beginCreation: () => CreationListener,
	): void {
		const path = folder.path;
		const { workspace, vault } = this.app;
		const isRoot = folder.isRoot();
		const isCurrent = () =>
			(isRoot ? vault.getRoot() : vault.getFolderByPath(path)) === folder;
		const add = (
			key: FolderAction,
			section: string,
			icon: string,
			run: () => void | Promise<void>,
		) => {
			menu.addItem((item) => {
				item.setTitle(this.t(key))
					.setSection(section)
					.setIcon(icon)
					.onClick(() => {
						if (isCurrent()) {
							return run();
						}
						new Notice(this.t("folderItemUnavailable"));
					});
			});
		};
		add("newFolderNote", "action-primary", "lucide-file-plus", () => {
			const created = beginCreation();
			return this.queueOperation(() =>
				this.createUntitled(folder, isCurrent, "note", created),
			);
		});
		add("newSubfolder", "action-primary", "lucide-folder-plus", () => {
			const created = beginCreation();
			return this.queueOperation(() =>
				this.createUntitled(folder, isCurrent, "folder", created),
			);
		});
		if (!isRoot) {
			add("duplicateGraphFolder", "action", "lucide-files", () => {
				const created = beginCreation();
				return this.queueOperation(() =>
					this.duplicate(folder, isCurrent, created),
				);
			});
		}
		// Search, Canvas and Bases gate their contributions on this source in Obsidian 1.15.
		this.native.addItems(
			menu,
			folder,
			() =>
				workspace.trigger(
					"file-menu",
					menu,
					folder,
					"file-explorer-context-menu",
				),
			beginCreation,
			() => new Notice(this.t("folderItemActionFailed")),
		);
		if (!isRoot) {
			add("renameGraphFolder", "danger", "lucide-edit-3", () =>
				this.promptForRename(folder, isCurrent),
			);
		}
	}

	dispose(): void {
		this.native.dispose();
		this.closeDialog();
	}

	private closeDialog(): void {
		this.dialog?.close();
	}

	/** Prompt for an explicit rename, allowing retries after validation errors. */
	private promptForRename(folder: TFolder, isCurrent: () => boolean): void {
		const { vault, fileManager } = this.app;
		const parent = folder.parent?.path;
		if (parent === undefined) {
			return;
		}
		this.closeDialog();
		const modal = new Modal(this.app);
		this.dialog = modal;
		modal.modalEl.addClass("gg-folder-rename-dialog");
		modal.setTitle(this.t("renameGraphFolder"));
		modal.setCloseCallback(() => {
			if (this.dialog === modal) {
				this.dialog = undefined;
			}
		});
		const form = modal.contentEl.createEl("form");
		const label = form.createEl("label", {
			cls: "gg-folder-rename-field",
			text: this.t("folderItemName"),
		});
		const input = label.createEl("input", { type: "text" });
		input.value = folder.name;
		const buttons = form.createEl("div", { cls: "modal-button-container" });
		buttons
			.createEl("button", {
				attr: { type: "button" },
				text: this.t("cancelFolderAction"),
			})
			.addEventListener("click", () => modal.close());
		const confirm = buttons.createEl("button", {
			attr: { type: "submit" },
			cls: "mod-cta",
			text: this.t("renameGraphFolder"),
		});
		const submit = async () => {
			if (confirm.disabled) {
				return;
			}
			if (!isCurrent()) {
				modal.close();
				new Notice(this.t("folderItemUnavailable"));
				return;
			}
			const name = input.value.trim();
			if (
				!name ||
				name.startsWith(".") ||
				/[\\/]/u.test(name) ||
				name.includes("\0")
			) {
				new Notice(this.t("invalidFolderItemName"));
				return;
			}
			const path = childPath(parent, name);
			if (path === folder.path) {
				modal.close();
				return;
			}
			confirm.disabled = true;
			try {
				if (await vault.adapter.exists(path, true)) {
					new Notice(this.t("folderItemNameTaken"));
					return;
				}
				if (this.dialog !== modal || !isCurrent()) {
					return;
				}
				await fileManager.renameFile(folder, path);
			} catch {
				new Notice(this.t("folderItemActionFailed"));
				return;
			} finally {
				confirm.disabled = false;
			}
			if (this.dialog === modal) {
				modal.close();
			}
		};
		form.addEventListener("submit", (event) => {
			event.preventDefault();
			void submit();
		});
		modal.open();
		input.focus();
		input.select();
	}

	/** Create at the first available name, following Explorer's numbering. */
	private async createUntitled(
		folder: TFolder,
		isCurrent: () => boolean,
		kind: "note" | "folder",
		created: CreationListener,
	): Promise<void> {
		const { vault } = this.app;
		if (!isCurrent()) {
			new Notice(this.t("folderItemUnavailable"));
			return;
		}
		const parent = folder.path;
		const base = this.t(
			kind === "note" ? "untitledGraphNote" : "untitledGraphFolder",
		);
		const extension = kind === "note" ? ".md" : "";
		const used = new Set(
			folder.children.map((child) =>
				child.name.normalize("NFC").toLowerCase(),
			),
		);
		try {
			let index = 0;
			let name = `${base}${extension}`;
			while (
				used.has(name.normalize("NFC").toLowerCase()) ||
				(await vault.adapter.exists(childPath(parent, name)))
			) {
				index++;
				name = `${base} ${index}${extension}`;
			}
			if (!isCurrent()) {
				new Notice(this.t("folderItemUnavailable"));
				return;
			}
			const path = childPath(parent, name);
			if (kind === "folder") {
				created(await vault.createFolder(path));
			} else {
				const note = await vault.create(path, "");
				try {
					await this.openNote(note);
				} finally {
					created(note);
				}
			}
		} catch {
			new Notice(this.t("folderItemActionFailed"));
		}
	}

	/** Serialize name selection and creation across Grid Board tabs in the vault. */
	private async queueOperation(run: () => Promise<void>): Promise<void> {
		const { vault } = this.app;
		const queue = (folderQueues.get(vault) ?? Promise.resolve()).then(run);
		folderQueues.set(vault, queue);
		try {
			await queue;
		} finally {
			if (folderQueues.get(vault) === queue) {
				folderQueues.delete(vault);
			}
		}
	}

	/** Copy the indexed tree under a new sibling without overwriting any vault entries. */
	private async duplicate(
		folder: TFolder,
		isCurrent: () => boolean,
		created: CreationListener,
	): Promise<void> {
		const { vault } = this.app;
		if (!isCurrent()) {
			new Notice(this.t("folderItemUnavailable"));
			return;
		}
		const source = folder.path;
		let failure: keyof Messages = "folderItemActionFailed";
		try {
			let index = 1;
			while (await vault.adapter.exists(`${source} ${index}`)) {
				index++;
			}
			if (!isCurrent()) {
				new Notice(this.t("folderItemUnavailable"));
				return;
			}
			const destination = `${source} ${index}`;
			const copy = await vault.createFolder(destination);
			failure = "incompleteFolderCopy";
			await this.copyChildren(folder, destination);
			created(copy);
		} catch {
			new Notice(this.t(failure));
		}
	}

	/** Create empty descendants and wait for each copied file to reach the vault index. */
	private async copyChildren(
		source: TFolder,
		destination: string,
	): Promise<void> {
		const { vault } = this.app;
		for (const child of [...source.children]) {
			const path = childPath(destination, child.name);
			if (child instanceof TFolder) {
				await vault.createFolder(path);
				await this.copyChildren(child, path);
			} else {
				await vault.copy(child, path);
			}
		}
	}
}
