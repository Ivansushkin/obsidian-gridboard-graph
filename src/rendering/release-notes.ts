import type { Translate } from "../i18n";
import type { GraphDom } from "./dom";

const CHANGELOG_URL =
	"https://github.com/Ivansushkin/obsidian-gridboard-graph/blob/main/CHANGELOG.md";

export interface ReleaseNotes {
	version: string;
	en: readonly string[];
	ru: readonly string[];
}

export interface LocalizedReleaseNotes {
	version: string;
	language: "en" | "ru";
	points: readonly string[];
}

/** A release with no user-facing changes has no panel in the plugin or preview. */
export function localizeReleaseNotes(
	notes: ReleaseNotes,
	locale: string,
): LocalizedReleaseNotes | undefined {
	if (!notes.en.length || !notes.ru.length) {
		return;
	}
	const language = locale === "ru" ? "ru" : "en";
	return { version: notes.version, language, points: notes[language] };
}

/** Render the release list and its fixed footer independently of automatic display. */
export class ReleaseNotesPanel {
	private readonly changelog: HTMLAnchorElement;
	private readonly changelogLabel: HTMLSpanElement;
	private readonly list: HTMLElement;
	private notes?: LocalizedReleaseNotes;

	get version(): string | undefined {
		return this.notes?.version;
	}

	constructor(
		private readonly dom: GraphDom,
		panel: { element: HTMLElement; body: HTMLElement },
		private readonly t: Translate,
	) {
		this.list = panel.body;
		this.list.tabIndex = 0;
		const footer = dom.html(
			"footer",
			"gg-release-notes-footer",
			panel.element,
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
	}

	/** Preserve the scroll position across unrelated settings updates. */
	update(notes: LocalizedReleaseNotes): void {
		const previous = this.notes;
		this.notes = notes;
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
		const changelog = this.t("releaseNotesChangelog");
		this.changelogLabel.textContent = changelog;
		this.changelog.setAttribute("aria-label", changelog);
		this.changelog.title = changelog;
	}
}
