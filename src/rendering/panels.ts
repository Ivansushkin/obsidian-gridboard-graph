import type { Translate } from "../i18n";
import type { ChangeAiSearch } from "../settings/ai-search";
import type { AiActions } from "../ai/manager";
import { aiIcon, createAiPanel } from "./ai-panel";
import type { GraphDom } from "./dom";
import { ReleaseNotesPanel, type LocalizedReleaseNotes } from "./release-notes";
import { GRAPH_SHORTCUT_REFERENCE, renderShortcutKeys } from "./shortcuts";

interface Panel {
	name: string;
	element: HTMLElement;
	body: HTMLElement;
	toggle: HTMLButtonElement;
	heading: HTMLElement;
	updateHeading: () => void;
	updateToggle: () => void;
}

/** Keep panel visibility independent of whether the current release has been read. */
export class GraphPanels {
	readonly settings: Panel;
	get tasks() {
		return this.aiContent.tasks;
	}
	get aiSearch() {
		return this.aiContent.search;
	}
	private readonly shortcuts: Panel;
	private readonly ai: Panel;
	private readonly aiContent: ReturnType<typeof createAiPanel>;
	private readonly release: Panel;
	private readonly notes: ReleaseNotesPanel;
	private active?: Panel;
	private automatic = false;
	private autoVersion?: string;
	private dismissing?: string;
	private document?: Document;
	private readonly labels: (() => void)[] = [];

	get visiblePanel() {
		if (!this.active) {
			return;
		}
		return {
			element: this.active.element,
			isRelease: this.active === this.release,
		};
	}

	constructor(
		dom: GraphDom,
		private readonly viewport: HTMLElement,
		buttons: HTMLElement,
		zoom: HTMLElement,
		searchPanel: HTMLElement,
		markerId: string,
		t: Translate,
		private readonly signal: AbortSignal,
		private readonly settingsChanged: (open: boolean) => void,
		private readonly dismissRelease?: () => Promise<void> | void,
		ai?: AiActions,
		changeAiSearch?: ChangeAiSearch,
	) {
		const container = dom.html("div", "gg-right-panels", buttons);
		const create = (
			name: string,
			bodyTag: "div" | "dl",
			icon: string | SVGSVGElement,
			title: () => string,
			openLabel: () => string,
			closeLabel: () => string,
			toggleParent = zoom,
			panelParent: HTMLElement = container,
		): Panel => {
			const toggle = dom.html(
				"button",
				`gg-button gg-panel-toggle gg-${name}-toggle`,
				toggleParent,
			);
			toggle.type = "button";
			if (typeof icon === "string") {
				const svg = dom.strokeIcon(1.7);
				svg.append(dom.vector("path", { d: icon }));
				toggle.append(svg);
			} else {
				toggle.append(icon);
			}
			const element = dom.html(
				"section",
				`gg-panel gg-${name}${name === "release-notes" ? "" : "-panel"}`,
				panelParent,
			);
			element.hidden = true;
			element.id = `${markerId}-${name}`;
			toggle.setAttribute("aria-controls", element.id);
			const header = dom.html("header", "gg-panel-header", element);
			const heading = dom.html("h2", `gg-${name}-heading`, header);
			heading.id = element.id + "-heading";
			element.setAttribute("aria-labelledby", heading.id);
			const close = dom.html(
				"button",
				"gg-button gg-panel-close",
				header,
			);
			close.type = "button";
			close.append(dom.closeIcon());
			const updateToggle = () => {
				toggle.setAttribute("aria-expanded", String(!element.hidden));
				toggle.title = element.hidden ? openLabel() : closeLabel();
				toggle.setAttribute("aria-label", toggle.title);
			};
			const body = dom.html(
				bodyTag,
				`gg-panel-scroll gg-${name}-${bodyTag === "div" ? "body" : "list"}`,
				element,
			);
			const panel = {
				name,
				element,
				body,
				toggle,
				heading,
				updateHeading: () => {
					heading.textContent = title();
					heading.title = heading.textContent;
				},
				updateToggle,
			};
			toggle.addEventListener(
				"click",
				() => this.select(this.active === panel ? undefined : panel),
				{ signal },
			);
			close.addEventListener("click", () => this.select(undefined), {
				signal,
			});
			this.labels.push(() => {
				panel.updateHeading();
				close.title = closeLabel();
				close.setAttribute("aria-label", close.title);
				updateToggle();
			});
			return panel;
		};
		this.settings = create(
			"settings",
			"div",
			"M4 7h4m4 0h8M4 17h8m4 0h4M8 4v6m8 4v6",
			() => t("graphSettings"),
			() => t("openGraphSettings"),
			() => t("closeGraphSettings"),
			buttons,
		);
		// Put the settings toggle ahead of the scrollable column in keyboard order.
		buttons.insertBefore(this.settings.toggle, zoom);

		this.release = create(
			"release-notes",
			"div",
			"M3 4v5h5 M3.5 9a9 9 0 1 1 0 6 M12 7v5l3 2",
			() => t("releaseNotesTitle", { version: this.notes.version ?? "" }),
			() => t("openReleaseNotes"),
			() => t("closeReleaseNotes"),
		);
		this.release.toggle.hidden = true;
		this.notes = new ReleaseNotesPanel(dom, this.release, t);
		this.shortcuts = create(
			"shortcuts",
			"dl",
			"M9 9H6a3 3 0 1 1 3-3v12a3 3 0 1 1-3-3h12a3 3 0 1 1-3 3V6a3 3 0 1 1 3 3Z",
			() => t("settingsShortcuts"),
			() => t("settingsShortcuts"),
			() => t("closeShortcuts"),
		);
		const list = this.shortcuts.body;
		list.tabIndex = 0;
		list.setAttribute("aria-labelledby", this.shortcuts.heading.id);
		for (const shortcut of GRAPH_SHORTCUT_REFERENCE) {
			const row = dom.html("div", "gg-shortcuts-row", list);
			const action = dom.html("dt", "", row);
			this.labels.push(() => {
				action.textContent = t(shortcut.label);
			});
			renderShortcutKeys(dom.html("dd", "", row), shortcut);
		}

		this.ai = create(
			"ai",
			"div",
			aiIcon(dom, "button"),
			() => t("aiTitle"),
			() => t("aiTitle"),
			() => t("aiClose"),
			searchPanel,
			searchPanel,
		);
		this.ai.toggle.append("AI");
		this.aiContent = createAiPanel(
			dom,
			buttons.parentElement!,
			this.ai,
			t,
			signal,
			ai,
			changeAiSearch,
			() => this.select(undefined),
		);
		searchPanel.addEventListener(
			"focusin",
			(event) => {
				if (
					this.active === this.ai &&
					(event.target as Element).closest(".gg-search-field")
				) {
					this.select(undefined, "outside");
				}
			},
			{ signal },
		);
		viewport.addEventListener(
			"keydown",
			(event) => {
				if (
					event.key === "Escape" &&
					!event.defaultPrevented &&
					!event.repeat &&
					!event.isComposing &&
					!(event.target as Element).closest(".gg-search-field") &&
					this.closeActive()
				) {
					event.preventDefault();
					event.stopPropagation();
				}
			},
			{ signal },
		);
	}

	localize(): void {
		for (const update of this.labels) {
			update();
		}
		this.notes.localize();
		this.aiContent.localize();
	}

	/** Rebind outside clicks when Obsidian moves this view to another window. */
	syncDocument(): void {
		const document = this.viewport.ownerDocument;
		if (document === this.document) {
			return;
		}
		this.document?.removeEventListener("click", this.outside, true);
		this.document = document;
		this.aiContent.syncDocument?.();
		document.addEventListener("click", this.outside, {
			capture: true,
			signal: this.signal,
		});
	}

	private readonly outside = (event: MouseEvent): void => {
		if (event.currentTarget !== this.viewport.ownerDocument) {
			return;
		}
		const path = event.composedPath();
		if (path.includes(this.tasks.dock)) {
			return;
		}
		if (
			!this.active ||
			!this.active.element.checkVisibility({ visibilityProperty: true })
		) {
			return;
		}
		if (
			!path.includes(this.active.element) &&
			!path.includes(this.settings.toggle) &&
			!path.includes(this.shortcuts.toggle) &&
			!path.includes(this.ai.toggle) &&
			!path.includes(this.release.toggle)
		) {
			this.select(undefined, "outside");
		}
	};

	closeActive(): boolean {
		if (!this.active) {
			return false;
		}
		this.select(undefined);
		return true;
	}

	/** Never steal focus from a graph target, or acknowledge a release during a layout correction. */
	dismissForFocus(): void {
		if (this.active && this.active !== this.release) {
			this.select(undefined, "outside");
		}
	}

	/** React to a new auto-show request once, independently of manual opens and settings refreshes. */
	updateRelease(
		notes: LocalizedReleaseNotes | undefined,
		autoShow: boolean,
	): void {
		this.release.toggle.hidden = !notes;
		if (notes) {
			const previousVersion = this.notes.version;
			this.notes.update(notes);
			if (previousVersion !== notes.version) {
				this.release.updateHeading();
			}
		}
		const requested = autoShow ? notes?.version : undefined;
		const changed = requested !== this.autoVersion;
		this.autoVersion = requested;
		if (!notes || (!requested && this.automatic)) {
			if (this.active === this.release) {
				this.select(undefined, "sync");
			}
		} else if (changed && requested && !this.active) {
			this.select(this.release, "sync");
		}
	}

	/** Ignore another close during the same write, but allow retry after a failed save. */
	private async acknowledge(version: string): Promise<void> {
		if (this.dismissing === version) {
			return;
		}
		this.dismissing = version;
		try {
			await this.dismissRelease?.();
		} finally {
			if (this.dismissing === version) {
				this.dismissing = undefined;
			}
		}
	}

	/** Commit visibility before callbacks so a synchronous settings refresh cannot reopen the previous panel. */
	private select(
		next: Panel | undefined,
		reason: "user" | "outside" | "sync" = "user",
	): void {
		const previous = this.active;
		const dismiss =
			previous === this.release && reason !== "sync"
				? this.autoVersion
				: undefined;
		const hadFocus =
			!next &&
			reason === "sync" &&
			previous?.element.contains(
				this.viewport.ownerDocument.activeElement,
			);
		this.active = next;
		this.viewport.dataset.panel = next?.name ?? "";
		this.automatic = next === this.release && reason === "sync";
		if (previous) {
			if (previous === this.ai) {
				this.aiContent.hide();
			}
			previous.element.hidden = true;
			previous.updateToggle();
		}
		if (next) {
			this.syncDocument();
			if (next === this.ai) {
				next.toggle.classList.add("is-seen");
				this.aiContent.refresh();
			}
			next.element.hidden = false;
			next.updateToggle();
		}
		if (previous === this.ai || next === this.ai) {
			this.tasks.open(next === this.ai);
		}
		if (previous === this.settings || next === this.settings) {
			this.settingsChanged(next === this.settings);
		}
		if (next && reason === "user") {
			next.element.scrollTop = 0;
			next.body.scrollTop = 0;
			const focus =
				next === this.ai
					? this.aiContent.currentTab()
					: next.element.querySelector<HTMLElement>(
							'input:enabled:not([aria-disabled="true"]), button:not(.gg-panel-close):enabled:not([aria-disabled="true"]), summary, [tabindex="0"]',
						);
			focus?.focus({ preventScroll: focus.tagName !== "SUMMARY" });
		} else if (!next && (reason === "user" || hadFocus)) {
			previous?.toggle.focus({ preventScroll: true });
		}
		if (dismiss) {
			void this.acknowledge(dismiss);
		}
	}
}
