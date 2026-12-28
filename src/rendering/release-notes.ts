import type { Translate } from "../i18n";
import type { GraphDom } from "./dom";

const CHANGELOG_URL =
	"https://github.com/Ivansushkin/obsidian-gridboard-graph/blob/main/CHANGELOG.md";

interface ReleaseSection {
	title: string;
	points: readonly string[];
}

export interface ReleaseNotes {
	version: string;
	en: readonly ReleaseSection[];
	ru: readonly ReleaseSection[];
}

export interface LocalizedReleaseNotes {
	version: string;
	language: "en" | "ru";
	sections: readonly ReleaseSection[];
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
	return { version: notes.version, language, sections: notes[language] };
}

/** Render the release sections and keep the changelog link outside the scroll area. */
export class ReleaseNotesPanel {
	private readonly changelog: HTMLAnchorElement;
	private readonly changelogLabel: HTMLSpanElement;
	private readonly body: HTMLElement;
	private notes?: LocalizedReleaseNotes;

	get version(): string | undefined {
		return this.notes?.version;
	}

	constructor(
		private readonly dom: GraphDom,
		panel: {
			element: HTMLElement;
			body: HTMLElement;
			heading: HTMLElement;
		},
		private readonly t: Translate,
	) {
		this.body = panel.body;
		this.body.tabIndex = 0;
		this.body.setAttribute("aria-labelledby", panel.heading.id);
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
			notes.sections !== previous?.sections ||
			notes.language !== previous.language
		) {
			this.body.lang = notes.language;
			this.body.replaceChildren();
			for (const { title, points } of notes.sections) {
				this.dom.html(
					"h3",
					"gg-release-notes-title",
					this.body,
				).textContent = title;
				const list = this.dom.html(
					"ul",
					"gg-release-notes-list",
					this.body,
				);
				for (const point of points) {
					this.dom.html(
						"li",
						"gg-release-notes-point",
						list,
					).textContent = point;
				}
			}
			this.body.scrollTop = 0;
		}
	}

	localize(): void {
		const changelog = this.t("releaseNotesChangelog");
		this.changelogLabel.textContent = changelog;
		this.changelog.setAttribute("aria-label", changelog);
		this.changelog.title = changelog;
	}
}
