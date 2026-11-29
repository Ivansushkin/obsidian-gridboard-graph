import type { Messages, Translate } from "../i18n";
import {
	isFilledNoteProperty,
	notePropertyTags,
	type NoteProperties,
	type NotePropertyLink,
	type NotePropertySummary,
	type NotePropertyValue,
} from "../note-properties";
import type { GraphDom } from "./dom";

const fieldLabels: Readonly<Record<string, keyof Messages>> = {
	status: "propertyStatus",
	type: "propertyType",
	tags: "propertyTags",
	aliases: "propertyAliases",
	cssclasses: "propertyCssClasses",
	deadline: "propertyDeadline",
	updated: "propertyUpdated",
	research_date: "propertyResearchDate",
};

interface TagFitTrial {
	tags: readonly string[];
	chips: HTMLSpanElement[];
	metrics?: { width: number; scale: number; gap: number };
	prefix: number;
	visible: number;
	firstMaxWidth: number;
}

/** Render the compact properties inside the fixed-size SVG card. */
export class NotePropertySummaryView {
	readonly button: HTMLButtonElement;
	private readonly status: HTMLSpanElement;
	private readonly type: HTMLSpanElement;
	private readonly tags: HTMLDivElement;
	private readonly overflow: HTMLSpanElement;
	private summary?: NotePropertySummary;
	private hiddenTags = 0;

	constructor(
		private readonly dom: GraphDom,
		root: HTMLDivElement,
		private readonly t: Translate,
	) {
		const facts = dom.html("div", "gg-note-properties-facts", root);
		this.status = dom.html("span", "gg-note-property-status", facts);
		this.status.hidden = true;
		this.type = dom.html("span", "gg-note-property-type", facts);
		this.type.hidden = true;
		this.tags = dom.html("div", "gg-note-properties-tags", root);
		this.overflow = dom.html(
			"span",
			"gg-note-properties-overflow",
			this.tags,
		);
		this.overflow.hidden = true;
		this.button = dom.html("button", "gg-note-properties-button", root);
		this.button.type = "button";
		this.button.tabIndex = -1;
		this.button.setAttribute("aria-haspopup", "dialog");
		const icon = dom.strokeIcon(1.7, { width: "14", height: "14" });
		icon.append(
			dom.vector("circle", { cx: "12", cy: "12", r: "9" }),
			dom.vector("path", { d: "M12 11v6m0-10h.01" }),
		);
		this.button.append(icon);
		this.localize();
	}

	get hasTags(): boolean {
		return !!this.summary?.tags.length;
	}

	/** Update facts and report a tag change independently of graph geometry. */
	update(summary: NotePropertySummary | undefined): boolean {
		const previous = this.summary;
		if (previous === summary) {
			return false;
		}
		this.summary = summary;
		if (previous?.status !== summary?.status) {
			this.status.textContent = this.status.title = summary?.status ?? "";
			this.status.hidden = !summary?.status;
		}
		if (previous?.type !== summary?.type) {
			this.type.textContent = this.type.title = summary?.type ?? "";
			this.type.hidden = !summary?.type;
		}
		const before = previous?.tags ?? [];
		const after = summary?.tags ?? [];
		if (
			before.length === after.length &&
			after.every((tag, i) => tag === before[i])
		) {
			return false;
		}
		if (!after.length) {
			this.showTags([], 0);
		}
		return true;
	}

	localize(): void {
		const caption = this.t("noteProperties");
		if (this.button.getAttribute("aria-label") !== caption) {
			this.button.setAttribute("aria-label", caption);
		}
		this.localizeOverflow();
	}

	startTagFit(): TagFitTrial {
		this.tags.replaceChildren(this.overflow);
		return {
			tags: this.summary?.tags ?? [],
			chips: [],
			prefix: 0,
			visible: 0,
			firstMaxWidth: 0,
		};
	}

	/** Add one candidate before the scene measures any rows in this round. */
	appendTagCandidate({ chips, tags }: TagFitTrial): void {
		const chip = this.dom.html("span", "gg-note-property-tag", this.tags);
		chip.textContent = chip.title = tags[chips.length]!;
		chips.push(chip);
		this.writeOverflow(tags.length - chips.length);
	}

	private tagRowMetrics(): TagFitTrial["metrics"] {
		const width = this.tags.clientWidth;
		const renderedWidth = this.tags.getBoundingClientRect().width;
		if (!width || !renderedWidth) {
			return undefined;
		}
		const gap =
			parseFloat(
				this.tags.ownerDocument.defaultView?.getComputedStyle(this.tags)
					.columnGap ?? "",
			) || 0;
		return { width, scale: width / renderedWidth, gap };
	}

	/** Evaluate the prefix in CSS pixels and report whether another chip might fit. */
	measureTagCandidate(trial: TagFitTrial): boolean {
		const metrics = (trial.metrics ??= this.tagRowMetrics());
		if (!metrics) {
			return false;
		}
		const { width, scale, gap } = metrics;
		const { chips, tags } = trial;
		const count = chips.length;
		const remaining = tags.length - count;
		trial.prefix += chips[count - 1]!.getBoundingClientRect().width * scale;
		if (count > 1) {
			trial.prefix += gap;
		}
		const reserved = remaining
			? this.overflow.getBoundingClientRect().width * scale + gap
			: 0;
		if (trial.prefix + reserved <= width + 0.01) {
			trial.visible = count;
		}
		if (count === 1) {
			trial.firstMaxWidth = Math.max(0, width - reserved);
		}
		// A shorter or absent counter can make a later prefix fit.
		return remaining > 0 && trial.prefix <= width + 0.01;
	}

	/** Commit the fitting prefix, or clear the trial so it can retry after resize. */
	finishTagFit({
		chips,
		tags,
		metrics,
		visible,
		firstMaxWidth,
	}: TagFitTrial): boolean {
		if (!metrics) {
			this.showTags([], 0);
			return false;
		}
		if (!visible) {
			visible = 1;
			chips[0]!.style.maxWidth = `${firstMaxWidth}px`;
		}
		this.showTags(chips.slice(0, visible), tags.length - visible);
		return true;
	}

	private showTags(chips: HTMLSpanElement[], hiddenTags: number): void {
		this.hiddenTags = hiddenTags;
		this.writeOverflow(hiddenTags);
		this.localizeOverflow();
		this.tags.replaceChildren(...chips, this.overflow);
	}

	private writeOverflow(count: number): void {
		this.overflow.hidden = count === 0;
		this.overflow.textContent = count ? `+${count}` : "";
	}

	private localizeOverflow(): void {
		const title = this.hiddenTags
			? this.t("propertyHiddenTags", { count: this.hiddenTags })
			: "";
		if (this.overflow.title !== title) {
			this.overflow.title = title;
			this.overflow.setAttribute("aria-label", title);
		}
	}
}

/** Format the original calendar day and wall time, including any supplied offset. */
function formatPropertyDate(value: string, locale: string): string {
	const match =
		/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:\d{2})?)?$/iu.exec(
			value,
		);
	if (!match) {
		return value;
	}
	const [, day, time, zone] = match;
	const date = new Date(`${day}T${time ?? "00:00:00"}Z`);
	if (
		!Number.isFinite(date.getTime()) ||
		date.toISOString().slice(0, 10) !== day
	) {
		return value;
	}
	const options: Intl.DateTimeFormatOptions = { timeZone: "UTC" };
	if (time) {
		const seconds = time.split(":")[2];
		const precision = seconds?.split(".")[1]?.length ?? 0;
		options.year = "numeric";
		options.month = "short";
		options.day = "numeric";
		options.hour = "numeric";
		options.minute = "2-digit";
		if (seconds) {
			options.second = "2-digit";
		}
		if (precision) {
			options.fractionalSecondDigits = Math.min(3, precision) as
				1 | 2 | 3;
		}
	} else {
		options.dateStyle = "medium";
	}
	const displayed = new Intl.DateTimeFormat(locale, options).format(date);
	return zone
		? `${displayed} UTC${zone.toUpperCase() === "Z" ? "" : zone}`
		: displayed;
}

type OpenLink = (target: string, source: string, newLeaf: boolean) => void;

/** Show complete, read-only property values in the graph's own window. */
export class NotePropertiesDialog {
	private readonly dialog: HTMLDialogElement;
	private readonly heading: HTMLHeadingElement;
	private readonly title: HTMLParagraphElement;
	private readonly closeButton: HTMLButtonElement;
	private readonly list: HTMLDListElement;
	private locale?: string;
	private backdropPressed = false;
	private current?: {
		path: string;
		details: NoteProperties;
		onClose: (restoreFocus: boolean) => void;
	};

	constructor(
		private readonly dom: GraphDom,
		parent: HTMLElement,
		id: string,
		private readonly t: Translate,
		private readonly openLink: OpenLink | undefined,
		signal: AbortSignal,
	) {
		this.dialog = dom.html("dialog", "gg-note-properties-dialog", parent);
		const header = dom.html(
			"header",
			"gg-note-properties-dialog-header",
			this.dialog,
		);
		this.heading = dom.html(
			"h2",
			"gg-note-properties-dialog-heading",
			header,
		);
		this.heading.id = `${id}-properties-title`;
		this.dialog.setAttribute("aria-labelledby", this.heading.id);
		this.title = dom.html("p", "gg-note-properties-dialog-note", header);
		this.closeButton = dom.html(
			"button",
			"gg-note-properties-close",
			header,
		);
		this.closeButton.type = "button";
		this.closeButton.autofocus = true;
		const icon = dom.strokeIcon(1.8);
		icon.append(dom.vector("path", { d: "m6 6 12 12M18 6 6 18" }));
		this.closeButton.append(icon);
		this.list = dom.html("dl", "gg-note-properties-list", this.dialog);
		this.closeButton.addEventListener("click", () => this.close(), {
			signal,
		});
		this.dialog.addEventListener(
			"cancel",
			(event) => {
				event.preventDefault();
				this.close();
			},
			{ signal },
		);
		this.dialog.addEventListener(
			"pointerdown",
			(event) => {
				this.backdropPressed =
					event.button === 0 && this.isBackdrop(event);
			},
			{ signal },
		);
		this.dialog.addEventListener(
			"pointercancel",
			() => {
				this.backdropPressed = false;
			},
			{ signal },
		);
		this.dialog.addEventListener(
			"click",
			(event) => {
				const dismiss = this.backdropPressed && this.isBackdrop(event);
				this.backdropPressed = false;
				if (dismiss) {
					event.stopPropagation();
					this.close();
					return;
				}
				const target = (
					event.target as Element
				).closest<HTMLButtonElement>(".gg-note-property-link");
				const path = this.current?.path;
				const link = target?.dataset.link;
				if (path && link) {
					this.close(false);
					this.openLink?.(link, path, event.ctrlKey || event.metaKey);
				}
			},
			{ signal },
		);
		this.localize();
	}

	/** Native modal dialogs receive backdrop hits on the dialog element itself. */
	private isBackdrop(event: MouseEvent): boolean {
		if (event.target !== this.dialog) {
			return false;
		}
		const { top, left, bottom, right } =
			this.dialog.getBoundingClientRect();
		return (
			event.clientX < left ||
			event.clientX >= right ||
			event.clientY < top ||
			event.clientY >= bottom
		);
	}

	get path(): string | undefined {
		return this.current?.path;
	}

	open(
		path: string,
		details: NoteProperties,
		onClose: (restoreFocus: boolean) => void,
	): void {
		this.current = { path, details, onClose };
		try {
			this.render();
			this.list.scrollTop = 0;
			this.dialog.showModal();
		} catch (error) {
			this.close(false);
			throw error;
		}
	}

	close(restore = true): void {
		const current = this.current;
		this.current = undefined;
		this.backdropPressed = false;
		if (this.dialog.open) {
			this.dialog.close();
		}
		this.list.replaceChildren();
		this.title.textContent = "";
		current?.onClose(restore);
	}

	localize(): void {
		const locale = this.t("notePropertiesLocale");
		if (locale === this.locale) {
			return;
		}
		this.locale = locale;
		this.heading.textContent = this.t("noteProperties");
		this.closeButton.title = this.t("closeNoteProperties");
		this.closeButton.setAttribute("aria-label", this.closeButton.title);
		if (this.current) {
			const scrollTop = this.list.scrollTop;
			const active = this.list.ownerDocument.activeElement;
			const linkSelector = ".gg-note-property-link";
			const focusedLink =
				active && this.list.contains(active)
					? Array.from(
							this.list.querySelectorAll(linkSelector),
						).indexOf(active)
					: -1;
			this.render();
			if (focusedLink >= 0) {
				this.list
					.querySelectorAll<HTMLButtonElement>(linkSelector)
					[focusedLink]?.focus({
						preventScroll: true,
					});
			}
			this.list.scrollTop = scrollTop;
		}
	}

	/** Render literal text and only links recognized by the host metadata cache. */
	private render(): void {
		const details = this.current?.details;
		if (!details) {
			return;
		}
		if (this.title.textContent !== details.title) {
			this.title.textContent = details.title;
		}
		this.list.replaceChildren();
		for (const { key, value, links } of details.entries) {
			const row = this.dom.html("div", "gg-note-property-row", this.list);
			const label = this.dom.html("dt", "gg-note-property-name", row);
			label.textContent = Object.hasOwn(fieldLabels, key)
				? this.t(fieldLabels[key]!)
				: key;
			const display = this.dom.html("dd", "gg-note-property-value", row);
			if (key.toLowerCase() === "status") {
				display.classList.add("gg-note-property-status-value");
			}
			this.renderValue(
				display,
				value,
				links ?? [],
				key.toLowerCase() === "tags",
			);
		}
	}

	private renderTags(parent: HTMLElement, tags: readonly string[]): void {
		const list = this.dom.html("ul", "gg-note-property-tag-list", parent);
		for (const tag of tags) {
			const item = this.dom.html("li", "", list);
			this.dom.html("span", "gg-note-property-tag", item).textContent =
				tag;
		}
	}

	private renderValue(
		parent: HTMLElement,
		value: NotePropertyValue,
		links: readonly NotePropertyLink[],
		isTags = false,
	): void {
		if (
			isTags &&
			(typeof value === "string" ||
				(Array.isArray(value) &&
					value.every(
						(item) => typeof item === "string" && item.trim(),
					)))
		) {
			const tags = notePropertyTags(value);
			if (tags.length) {
				this.renderTags(parent, tags);
				return;
			}
		}
		if (value === null || !isFilledNoteProperty(value)) {
			parent.append("—");
		} else if (typeof value === "boolean") {
			parent.append(this.t(value ? "propertyYes" : "propertyNo"));
		} else if (typeof value === "number") {
			parent.append(String(value));
		} else if (typeof value === "string") {
			this.renderText(parent, value, links);
		} else if (Array.isArray(value)) {
			const list = this.dom.html("ul", "gg-note-property-values", parent);
			for (const item of value as readonly NotePropertyValue[]) {
				this.renderValue(
					this.dom.html("li", "", list),
					item,
					links,
					isTags,
				);
			}
		} else {
			const fields = this.dom.html(
				"dl",
				"gg-note-property-object",
				parent,
			);
			for (const [key, item] of Object.entries(
				value as Readonly<Record<string, NotePropertyValue>>,
			)) {
				const row = this.dom.html(
					"div",
					"gg-note-property-object-row",
					fields,
				);
				this.dom.html("dt", "gg-note-property-name", row).textContent =
					key;
				this.renderValue(
					this.dom.html("dd", "gg-note-property-value", row),
					item,
					links,
				);
			}
		}
	}

	private renderLiteral(parent: HTMLElement, value: string): void {
		const formatted = formatPropertyDate(
			value,
			this.t("notePropertiesLocale"),
		);
		if (formatted === value) {
			parent.append(value);
			return;
		}
		const time = this.dom.html("time", "", parent);
		time.dateTime = value;
		time.title = value;
		time.textContent = formatted;
	}

	private renderText(
		parent: HTMLElement,
		value: string,
		links: readonly NotePropertyLink[],
	): void {
		if (!this.openLink || !links.length) {
			this.renderLiteral(parent, value);
			return;
		}
		let rest = value;
		while (rest) {
			let closest: NotePropertyLink | undefined;
			let position = rest.length;
			for (const link of links) {
				const index = link.original ? rest.indexOf(link.original) : -1;
				if (index >= 0 && index < position) {
					closest = link;
					position = index;
				}
			}
			if (!closest) {
				if (rest === value) {
					this.renderLiteral(parent, rest);
				} else {
					parent.append(rest);
				}
				break;
			}
			parent.append(rest.slice(0, position));
			const control = this.dom.html(
				"button",
				"gg-note-property-link",
				parent,
			);
			control.type = "button";
			control.dataset.link = closest.target;
			control.textContent = closest.label;
			rest = rest.slice(position + closest.original.length);
		}
	}
}
