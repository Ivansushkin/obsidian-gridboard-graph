import { Modal, Notice, type App } from "obsidian";
import type { Translate } from "../i18n";

type Issue =
	| "transferSkipped"
	| "transferInvalid"
	| "transferReadError"
	| "transferWriteError"
	| "transferDestinationLost"
	| "transferNotIndexed";

type ImportDetail =
	{ source: string; reason: Issue } | { source: string; path: string };

/** Retain relative paths and reason keys until the user opens the report. */
export class ImportReport {
	files = 0;
	folders = 0;
	skipped = 0;
	errors = 0;
	renamed = false;
	readonly details: ImportDetail[] = [];

	constructor(private readonly t: Translate) {}

	issue(path: string, reason: Issue): void {
		if (reason === "transferSkipped") {
			this.skipped++;
		} else if (reason !== "transferNotIndexed") {
			this.errors++;
		}
		this.details.push({ source: path, reason });
	}

	rename(source: string, path: string): void {
		this.renamed = true;
		this.details.push({ source, path });
	}

	/** Keep the outcome visible without putting paths or counts in the toast. */
	notice(): string {
		const copied = this.files + this.folders > 0;
		if (this.errors) {
			return this.t(copied ? "transferPartial" : "transferFailed");
		}
		return this.t(copied ? "transferCopied" : "transferEmpty");
	}

	summary(path: string): string {
		const { files, folders, skipped, errors } = this;
		return this.t("transferSummary", {
			path,
			files,
			folders,
			skipped,
			errors,
		});
	}
}

/** Keep completed transfers accessible after their original graph view closes. */
export class TransferNotices {
	private readonly cleanups = new Set<() => void>();
	private dialog?: Modal;

	constructor(
		private readonly app: App,
		private readonly t: Translate,
	) {}

	showImport(report: ImportReport, path: string): void {
		if (!report.details.length) {
			this.show(report.notice());
			return;
		}
		this.show(report.notice(), () => {
			const details = report.details.map((detail) => {
				const message =
					"reason" in detail
						? this.t(detail.reason)
						: this.t("transferRenamed", { path: detail.path });
				return `${detail.source} — ${message}`;
			});
			this.openDetails(
				this.t("transferReport"),
				details,
				report.summary(path),
				report.renamed ? this.t("transferLinks") : undefined,
			);
		});
	}

	/** Report a batch once, keeping the single-item rename shortcut. */
	showMove(
		moved: number,
		failed: readonly string[],
		renamed: ReadonlyMap<string, string>,
		count: number,
	): void {
		if (!moved && !failed.length) {
			return;
		}
		const path = count === 1 ? renamed.values().next().value : undefined;
		if (path) {
			this.show(
				this.t("transferMovedAs", {
					name: path.slice(path.lastIndexOf("/") + 1),
				}),
			);
			return;
		}
		const message = this.t(
			!failed.length
				? "transferMoved"
				: moved
					? "transferMovePartial"
					: "transferMoveError",
		);
		if (!failed.length && !renamed.size) {
			this.show(message);
			return;
		}
		this.show(message, () => {
			const details = failed.map(
				(source) => `${source} — ${this.t("transferMoveError")}`,
			);
			for (const [source, path] of renamed) {
				details.push(
					`${source} — ${this.t("transferRenamed", { path })}`,
				);
			}
			this.openDetails(this.t("transferMoveReport"), details);
		});
	}

	show(message: string, onDetails?: () => void): void {
		const notice = new Notice(message, onDetails ? 0 : undefined);
		const button = onDetails
			? notice.messageEl.createEl("button", {
					cls: "gg-transfer-details",
					attr: { type: "button" },
					text: this.t("transferDetails"),
				})
			: undefined;
		const parent = notice.containerEl.parentElement;
		const observer = parent
			? new MutationObserver(() => {
					if (!notice.containerEl.isConnected) {
						release();
					}
				})
			: undefined;
		const close = () => {
			release();
			notice.hide();
		};
		const release = () => {
			observer?.disconnect();
			if (button) {
				button.onclick = null;
			}
			this.cleanups.delete(close);
		};
		this.cleanups.add(close);
		if (parent) {
			observer?.observe(parent, { childList: true });
		}
		if (button && onDetails) {
			button.onclick = (event) => {
				event.stopPropagation();
				close();
				onDetails();
			};
		}
	}

	private openDetails(
		title: string,
		details: readonly string[],
		summary?: string,
		note?: string,
	): void {
		this.dialog?.close();
		const modal = new Modal(this.app);
		this.dialog = modal;
		modal.modalEl.addClass("gg-transfer-report");
		modal.setTitle(title);
		modal.setCloseCallback(() => {
			if (this.dialog === modal) {
				this.dialog = undefined;
			}
		});
		if (summary) {
			modal.contentEl.createEl("p", { text: summary });
		}
		if (note) {
			modal.contentEl.createEl("p", { text: note });
		}
		const list = modal.contentEl.createEl("ul", {
			cls: "gg-transfer-issues",
		});
		for (const text of details) {
			list.createEl("li", { text });
		}
		modal.open();
	}

	dispose(): void {
		this.dialog?.close();
		for (const close of this.cleanups) {
			close();
		}
	}
}
