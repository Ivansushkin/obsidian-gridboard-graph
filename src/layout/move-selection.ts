import type { GraphEntityTarget, GraphPathChange } from "./model";

function parentPath(path: string): string {
	const index = path.lastIndexOf("/");
	return index === -1 ? "/" : path.slice(0, index);
}

/** Snapshot the dragged pins once. A selected folder carries every selected descendant. */
export class MoveSelection {
	readonly roots: readonly GraphEntityTarget[];
	readonly count: number;
	private readonly folders = new Map<string, GraphEntityTarget[]>();
	private readonly parents = new Set<string>();

	constructor(
		readonly source: GraphEntityTarget,
		targets: readonly GraphEntityTarget[] = [source],
		readonly pendingChanges: readonly GraphPathChange[] = [],
	) {
		this.count = targets.length;
		for (const { kind, path } of targets) {
			if (kind === "folder") {
				this.folders.set(path, []);
			}
		}
		this.roots = targets.filter((target) => {
			const branch = this.outerFolder(target.path);
			if (branch) {
				branch.push(target);
				return false;
			}
			this.parents.add(parentPath(target.path));
			return true;
		});
	}

	/** Keep nested pins with the single folder operation that will carry them. */
	descendants(path: string): readonly GraphEntityTarget[] {
		return this.folders.get(path) ?? [];
	}

	private outerFolder(path: string): GraphEntityTarget[] | undefined {
		for (let i = path.indexOf("/"); i > 0; i = path.indexOf("/", i + 1)) {
			const branch = this.folders.get(path.slice(0, i));
			if (branch) {
				return branch;
			}
		}
		return undefined;
	}

	/** Keep a shared origin inert, but allow gathering pins into one of several parents. */
	destination(path: string): "origin" | "blocked" | "move" {
		if (path === this.source.path) {
			return "origin";
		}
		if (this.folders.has(path) || this.outerFolder(path)) {
			// A pinned child can start the gesture from inside a moving folder.
			return path === parentPath(this.source.path) ? "origin" : "blocked";
		}
		return this.parents.size === 1 && this.parents.has(path)
			? "origin"
			: "move";
	}
}
