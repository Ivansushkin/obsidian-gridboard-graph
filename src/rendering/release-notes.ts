import type { Translate } from "../i18n";
import type { GraphDom } from "./dom";

const CHANGELOG_URL =
	"https://github.com/Ivansushkin/obsidian-gridboard-graph/blob/main/CHANGELOG.md";

export interface LocalizedReleaseNotes {
	version: string;
	language: "en" | "ru";
	points: readonly string[];
}

/** Show a persistent, non-modal release summary in the graph controls. */
export class ReleaseNotesPanel {
	private readonly panel: HTMLElement;
	private readonly heading: HTMLHeadingElement;
	private readonly changelog: HTMLAnchorElement;
	private readonly changelogLabel: HTMLSpanElement;
	private readonly close: HTMLButtonElement;
	private readonly list: HTMLUListElement;
	private notes?: LocalizedReleaseNotes;

	constructor(
		private readonly dom: GraphDom,
		parent: HTMLElement,
		id: string,
		private readonly t: Translate,
		dismiss: () => Promise<void> | void,
		signal: AbortSignal,
	) {
		this.panel = dom.html("section", "gg-release-notes", parent);
		this.panel.hidden = true;
		const header = dom.html(
			"header",
			"gg-release-notes-header",
			this.panel,
		);
		this.heading = dom.html("h2", "gg-release-notes-heading", header);
		this.heading.id = `${id}-release-notes-heading`;
		this.panel.setAttribute("aria-labelledby", this.heading.id);
		this.close = dom.html(
			"button",
			"gg-button gg-release-notes-close",
			header,
		);
		this.close.type = "button";
		const icon = dom.strokeIcon(1.8, { width: "16", height: "16" });
		icon.append(dom.vector("path", { d: "m6 6 12 12M18 6 6 18" }));
		this.close.append(icon);
		this.close.addEventListener(
			"click",
			() => {
				if (
					!this.panel.hidden &&
					this.close.getAttribute("aria-disabled") === "false"
				) {
					void dismiss();
				}
			},
			{ signal },
		);
		this.list = dom.html("ul", "gg-release-notes-list", this.panel);
		this.list.tabIndex = 0;
		const footer = dom.html(
			"footer",
			"gg-release-notes-footer",
			this.panel,
		);
		this.changelog = dom.html("a", "gg-release-notes-changelog", footer);
		this.changelog.href = CHANGELOG_URL;
		this.changelog.target = "_blank";
		this.changelog.rel = "noopener noreferrer";
		this.changelogLabel = dom.html(
			"span",
			"gg-release-notes-changelog-label",
			this.changelog,
		);
		const external = dom.strokeIcon(1.8, { width: "14", height: "14" });
		external.append(dom.vector("path", { d: "M7 17 17 7M8 7h9v9" }));
		this.changelog.append(external);
		this.localize();
	}

	/** Change content in place and return focus only when the focused panel disappears. */
	update(
		notes: LocalizedReleaseNotes | undefined,
		canDismiss: boolean,
		focusFallback: HTMLElement,
	): void {
		const hadFocus = this.panel.contains(
			this.panel.ownerDocument.activeElement,
		);
		this.panel.hidden = !notes;
		if (!notes) {
			if (hadFocus) {
				focusFallback.focus({ preventScroll: true });
			}
			return;
		}
		this.close.setAttribute("aria-disabled", String(!canDismiss));
		const previous = this.notes;
		this.notes = notes;
		if (notes.version !== previous?.version) {
			this.localize();
		}
		if (
			notes.points !== previous?.points ||
			notes.language !== previous.language
		) {
			this.list.lang = notes.language;
			this.list.replaceChildren();
			for (const point of notes.points) {
				this.dom.html(
					"li",
					"gg-release-notes-point",
					this.list,
				).textContent = point;
			}
			this.list.scrollTop = 0;
		}
	}

	localize(): void {
		if (this.notes) {
			this.heading.textContent = this.t("releaseNotesTitle", {
				version: this.notes.version,
			});
		}
		const changelog = this.t("releaseNotesChangelog");
		this.changelogLabel.textContent = changelog;
		this.changelog.setAttribute("aria-label", changelog);
		this.changelog.title = changelog;
		const label = this.t("closeReleaseNotes");
		this.close.setAttribute("aria-label", label);
		this.close.title = label;
	}
}
