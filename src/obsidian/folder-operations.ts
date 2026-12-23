import type { TFolder, Vault } from "obsidian";

const queues = new WeakMap<Vault, Promise<void>>();

/** Serialize name selection and mutations across Grid Board tabs in one vault. */
export async function queueOperation(
	vault: Vault,
	run: () => Promise<void>,
): Promise<void> {
	const previous = queues.get(vault) ?? Promise.resolve();
	const queue = previous.then(run, run);
	queues.set(vault, queue);
	try {
		await queue;
	} finally {
		if (queues.get(vault) === queue) {
			queues.delete(vault);
		}
	}
}

export function childPath(parent: string, name: string): string {
	return parent === "/" ? name : `${parent}/${name}`;
}

export function nameKey(name: string): string {
	return name.normalize("NFC").toLowerCase();
}

/** Preserve original sibling names when numbering collisions in the same batch. */
export class ChildNames {
	private readonly used = new Set<string>();
	private readonly reserved = new Set<string>();
	private readonly parent: string;

	constructor(
		private readonly vault: Vault,
		folder: TFolder,
		siblings: readonly { name: string }[] = [],
	) {
		this.parent = folder.path;
		for (const { name } of folder.children) {
			this.used.add(nameKey(name));
		}
		for (const { name } of siblings) {
			this.reserved.add(nameKey(name));
		}
	}

	async available(name: string, folder: boolean): Promise<string> {
		const dot = folder ? -1 : name.lastIndexOf(".");
		const base = dot > 0 ? name.slice(0, dot) : name;
		const extension = name.slice(base.length);
		for (let index = 0; ; index++) {
			const candidate = index ? `${base} ${index}${extension}` : name;
			const key = nameKey(candidate);
			if (this.used.has(key) || (index && this.reserved.has(key))) {
				continue;
			}
			const path = childPath(this.parent, candidate);
			// A vault event may have claimed this name during the disk check.
			if (
				!(await this.vault.adapter.exists(path)) &&
				!this.vault.getAbstractFileByPath(path)
			) {
				return path;
			}
			this.used.add(key);
		}
	}

	remember(path: string): void {
		this.used.add(nameKey(path.slice(path.lastIndexOf("/") + 1)));
	}
}
