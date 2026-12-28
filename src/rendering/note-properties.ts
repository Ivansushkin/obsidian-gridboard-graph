import { FILE_TYPES } from "../file-types";
import type { Translate } from "../i18n";
import {
	NOTE_PROPERTIES_WIDTH,
	SQUARE_GRID,
	type GraphNote,
} from "../layout/model";
import {
	hasNoteProperties,
	type NotePropertySummary,
} from "../note-properties";
import { GraphDom } from "./dom";

const icons = {
	markdown: FILE_TYPES.find(({ id }) => id === "markdown")!.iconPaths.join(
		" ",
	),
	done: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M8 12l3 3 5-6",
	progress: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7a5 5 0 0 1 0 10Z",
	blocked: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M6 6l12 12",
	neutral: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0",
	type: "M12 3 2 8l10 5 10-5z M2 12l10 5 10-5 M2 16l10 5 10-5",
	deadline:
		"M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2z M3 10h18M8 3v4m8-4v4",
};

function statusTone(value: string) {
	switch (value.trim().toLowerCase()) {
		case "готово":
		case "done":
			return "done";
		case "в работе":
		case "ожидает согласования":
		case "in progress":
		case "pending":
			return "progress";
		case "заблокировано":
		case "blocked":
			return "blocked";
		default:
			return "neutral";
	}
}

const calendars = new Map<
	string,
	{ short: Intl.DateTimeFormat; full: Intl.DateTimeFormat }
>();

/** Localize the written day without converting the original wall time or rounding fractions. */
function deadlineText(value: string, locale: string) {
	const match =
		/^(\d{4}-\d{2}-\d{2})(?:[T ]((?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?)(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?)?$/iu.exec(
			value,
		);
	if (!match) {
		return { text: value, detail: value };
	}
	const [, day, time, zone] = match;
	const date = new Date(`${day}T00:00:00Z`);
	if (
		!Number.isFinite(date.getTime()) ||
		date.toISOString().slice(0, 10) !== day
	) {
		return { text: value, detail: value };
	}
	let calendar = calendars.get(locale);
	if (!calendar) {
		const dayMonth: Intl.DateTimeFormatOptions = {
			month: "short",
			day: "numeric",
			timeZone: "UTC",
		};
		calendar = {
			short: new Intl.DateTimeFormat(locale, dayMonth),
			full: new Intl.DateTimeFormat(locale, {
				...dayMonth,
				year: "numeric",
			}),
		};
		calendars.set(locale, calendar);
	}
	const offset = zone ? ` UTC${zone.toUpperCase() === "Z" ? "" : zone}` : "";
	return {
		text:
			calendar.short.format(date) + (time ? `, ${time.slice(0, 5)}` : ""),
		detail: calendar.full.format(date) + (time ? `, ${time}${offset}` : ""),
	};
}

function icon(
	dom: GraphDom,
	parent: HTMLElement,
	name: keyof typeof icons,
): void {
	const glyph = dom.strokeIcon(1.8);
	glyph.append(dom.vector("path", { d: icons[name] }));
	parent.append(glyph);
}

/** Use the same non-interactive content in the measurement area and in the file link. */
export function createPropertyCard(
	doc: Document,
	title: string,
	summary: NotePropertySummary | undefined,
	grid: boolean,
	t: Translate,
): HTMLElement {
	const card = doc.createElement("div");
	card.className = "gg-note-properties-summary";
	card.classList.toggle("is-square", grid);
	const dom = new GraphDom(card);
	const heading = dom.html("div", "gg-property-header", card);
	if (!grid) {
		icon(dom, heading, "markdown");
	}
	const name = dom.html("span", "gg-property-title", heading);
	name.title = name.textContent = title;
	if (grid && (!summary || !hasNoteProperties(summary))) {
		name.classList.add("is-extended-title");
	}
	const labels = [title];
	const { status, type, deadline, tags } = summary ?? { tags: [] };
	const facts = dom.html("div", "gg-note-properties-facts", card);
	function field(
		parent: HTMLElement,
		key: "status" | "type" | "deadline",
		label: string,
		value: string,
		detail = value,
	) {
		const item = dom.html("span", `gg-note-property-${key}`, parent);
		item.title = `${label} · ${detail}`;
		labels.push(item.title);
		if (key === "status") {
			const tone = statusTone(value);
			item.classList.add(`is-${tone}`);
			if (!grid) {
				icon(dom, item, tone);
			}
		} else {
			icon(dom, item, key);
		}
		dom.html("span", "gg-property-value", item).textContent = value;
	}
	if (status) {
		field(facts, "status", t("propertyStatus"), status);
	}
	if (type) {
		field(grid ? heading : facts, "type", t("propertyType"), type);
	}
	if (deadline) {
		const { text, detail } = deadlineText(
			deadline,
			t("notePropertiesLocale"),
		);
		field(facts, "deadline", t("propertyDeadline"), text, detail);
	}
	if (!facts.childElementCount) {
		facts.remove();
	}
	if (tags.length) {
		const group = dom.html("div", "gg-note-properties-tags", card);
		const caption = t("propertyTags");
		group.title = caption;
		labels.push(`${caption} · ${tags.join(" ")}`);
		for (const tag of tags) {
			const chip = dom.html("span", "gg-note-property-tag", group);
			chip.textContent = tag;
		}
	}
	card.setAttribute("aria-label", labels.join(". "));
	return card;
}

type CardSize = NonNullable<GraphNote["cardSize"]>;
type CardInput = { title: string; summary?: NotePropertySummary };
type PendingMeasure = { item: CardInput; size: CardSize };
const minimumSide = SQUARE_GRID.withProperties;
const step = 4;

/** Measure in document CSS pixels, outside the transformed SVG and only on cache misses. */
export class CardMeasurer {
	private readonly area: HTMLDivElement;
	private cache = new Map<string, CardSize>();
	private deferred = false;

	constructor(private readonly host: HTMLElement) {
		this.area = host.ownerDocument.createElement("div");
		this.area.className = "gg-property-measure";
		this.area.setAttribute("aria-hidden", "true");
	}

	get needsMeasure(): boolean {
		return this.deferred;
	}

	clear(): void {
		this.cache.clear();
		this.deferred = false;
	}

	destroy(): void {
		this.clear();
		this.area.remove();
	}

	measureAll(
		items: readonly CardInput[],
		t: Translate,
	): (CardSize | undefined)[] {
		const next = new Map<string, CardSize>();
		const pending: PendingMeasure[] = [];
		let visible: boolean | undefined;
		const sizes = items.map((item) => {
			const key = JSON.stringify([item.title, item.summary]);
			let size = next.get(key) ?? this.cache.get(key);
			if (!size) {
				visible ??= this.host.getClientRects().length > 0;
				if (!visible) {
					return undefined;
				}
				size = { listHeight: 0, squareSize: minimumSide };
				pending.push({ item, size });
			}
			next.set(key, size);
			return size;
		});
		this.deferred = visible === false;
		if (pending.length) {
			this.host.append(this.area);
			try {
				for (let i = 0; i < pending.length; i += 128) {
					this.measureBatch(pending.slice(i, i + 128), t);
				}
			} finally {
				this.area.remove();
			}
		}
		this.cache = next;
		return sizes;
	}

	/** Batch reads separately from writes; bisect the grid widths that need more room. */
	private measureBatch(pending: PendingMeasure[], t: Translate): void {
		const doc = this.area.ownerDocument;
		const batch = pending.map(({ item: { title, summary }, size }) => {
			const list = createPropertyCard(doc, title, summary, false, t);
			list.style.width = `${NOTE_PROPERTIES_WIDTH}px`;
			const grid = createPropertyCard(doc, title, summary, true, t);
			grid.style.width = `${minimumSide}px`;
			this.area.append(list, grid);
			return {
				list,
				grid,
				size,
				low: minimumSide - step,
				high: 0,
			};
		});
		for (const trial of batch) {
			trial.size.listHeight = trial.list.offsetHeight;
		}
		let active = batch;
		while (active.length) {
			active = active.filter((trial) => {
				const { grid, size } = trial;
				const side = size.squareSize;
				// Measure the clamped title, excluding hidden lines.
				const height = grid.offsetHeight;
				if (height > side) {
					trial.low = side;
					if (!trial.high) {
						// Verify the upper bound before narrowing the interval.
						size.squareSize = Math.ceil(height / step) * step;
						return true;
					}
				} else {
					trial.high = side;
				}
				if (trial.high - trial.low <= step) {
					size.squareSize = trial.high;
					return false;
				}
				size.squareSize =
					step * Math.floor((trial.low + trial.high) / (2 * step));
				return true;
			});
			for (const { grid, size } of active) {
				grid.style.width = `${size.squareSize}px`;
			}
		}
		this.area.replaceChildren();
	}
}
