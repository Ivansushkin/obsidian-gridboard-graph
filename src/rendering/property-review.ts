import type {
	PropertyChange,
	PropertyPreview,
	PropertyIssue,
	PropertyRow,
} from "../ai/property-types";
import type { Translate, Messages } from "../i18n";
import type { GraphDom } from "./dom";

type Report = PropertyIssue | PropertyPreview["skipped"][number];
const reasons: Record<Report["reason"], keyof Messages> = {
	read: "aiPropRead",
	yaml: "aiPropYaml",
	changed: "aiPropChanged",
	missing: "aiPropMissing",
	write: "aiPropWrite",
	language: "aiPropUnknown",
	none: "aiPropNone",
	filled: "aiPropFilled",
};

/** Render nearby groups, preserving measured heights and the focused controls during scroll. */
function windowRows(
	dom: GraphDom,
	list: HTMLElement,
	count: number,
	height: number,
	render: (parent: HTMLElement, index: number) => void,
	forget?: (index: number) => void,
) {
	const size = 32;
	if (count <= size * 2) {
		for (let i = 0; i < count; i++) {
			render(list, i);
		}
		return;
	}
	const groups: HTMLElement[] = [];
	const live = new Set<number>();
	for (let i = 0; i < count; i += size) {
		const group = dom.html("div", "gg-prop-group", list);
		group.style.height = height * Math.min(size, count - i) + "px";
		groups.push(group);
	}
	const bounds = (group: number) => groups[group]!.getBoundingClientRect();
	const update = () => {
		const viewport = list.getBoundingClientRect();
		let low = 0;
		let high = viewport.height ? groups.length - 1 : 0;
		while (low < high) {
			const mid = (low + high) >>> 1;
			if (bounds(mid).bottom <= viewport.top) {
				low = mid + 1;
			} else {
				high = mid;
			}
		}
		const first = Math.max(0, low - 1);
		const last = Math.min(groups.length - 1, low + 1);
		for (const i of live) {
			const group = groups[i]!;
			if (
				(i >= first && i <= last) ||
				group.contains(list.ownerDocument.activeElement)
			) {
				continue;
			}
			group.style.height = group.offsetHeight + "px";
			group.replaceChildren();
			live.delete(i);
			if (forget) {
				for (
					let j = i * size;
					j < Math.min(count, (i + 1) * size);
					j++
				) {
					forget(j);
				}
			}
		}
		for (let i = first; i <= last; i++) {
			if (live.has(i)) {
				continue;
			}
			const group = groups[i]!;
			group.style.removeProperty("height");
			for (let j = i * size; j < Math.min(count, (i + 1) * size); j++) {
				render(group, j);
			}
			live.add(i);
		}
	};
	list.addEventListener("scroll", update);
	update();
}

export function report(
	dom: GraphDom,
	t: Translate,
	parent: HTMLElement,
	items: Report[],
	errors: boolean,
) {
	if (!items.length) {
		return;
	}
	const details = dom.html("details", "gg-prop-report", parent);
	dom.html("summary", errors ? "gg-ai-error" : "", details).textContent = t(
		errors ? "aiPropErrors" : "aiPropSkipped",
		{ count: items.length },
	);
	const paths = dom.html("div", "gg-prop-reasons", details);
	details.addEventListener("toggle", () => {
		if (!details.open || paths.childElementCount) {
			return;
		}
		windowRows(dom, paths, items.length, 48, (parent, index) => {
			const item = items[index]!;
			const line = dom.html("div", "gg-prop-reason", parent);
			line.textContent = item.path;
			dom.html("span", "gg-ai-hint", line).textContent = t(
				reasons[item.reason],
			);
		});
	});
}

/** Selection lives outside the DOM so scrolling and incremental rendering cannot lose changes. */
export function createReview(
	dom: GraphDom,
	t: Translate,
	review: HTMLElement,
	plan: PropertyPreview,
	apply: HTMLButtonElement,
	count: HTMLElement,
	glyph: (path: string) => SVGSVGElement,
) {
	const html = dom.html.bind(dom);
	const { rows } = plan;
	const choices = rows.map(({ tags, type }) => ({
		tags: new Set(tags),
		type,
	}));
	let selected = rows.length;
	let complete = rows.length;
	const allLabel = html("label", "gg-prop-all", review);
	const all = html("input", "gg-prop-check", allLabel);
	all.type = "checkbox";
	allLabel.append(t("aiPropAll"));
	allLabel.hidden = !rows.length;
	const list = html("div", "gg-prop-notes", review);
	const total = rows.length + plan.issues.length + plan.skipped.length;
	html("div", "gg-prop-total gg-ai-hint", list).textContent = t(
		"aiPropTotal",
		{ total, count: rows.length },
	);
	report(dom, t, list, plan.skipped, false);
	report(dom, t, list, plan.issues, true);
	if (!rows.length) {
		html("p", "gg-ai-hint", list).textContent = t("aiPropNone");
	}
	function sync() {
		all.checked = !!rows.length && complete === rows.length;
		all.indeterminate = selected > 0 && !all.checked;
		count.textContent = t("aiSelected", {
			count: selected,
			total: rows.length,
		});
		apply.disabled = !selected;
	}
	const rendered = new Map<number, () => void>();
	const expanded = new Set<number>();
	function render(parent: HTMLElement, index: number) {
		const note: PropertyRow = rows[index]!;
		const { path, old, excerpt } = note;
		const choice = choices[index]!;
		const row = html("div", "gg-prop-note", parent);
		const title = html("label", "gg-prop-title", row);
		const pick = html("input", "gg-prop-check", title);
		pick.type = "checkbox";
		title.append(path.slice(path.lastIndexOf("/") + 1, -3));
		const expand = html("button", "gg-button gg-prop-expand", row);
		expand.type = "button";
		expand.append(glyph("M6 9l6 6 6-6"));
		expand.hidden = !excerpt;
		expand.setAttribute("aria-expanded", String(expanded.has(index)));
		expand.title = t("aiPropExcerpt");
		expand.setAttribute("aria-label", expand.title + " " + path);
		html("div", "gg-prop-path", row).textContent = path;
		const chips: (() => void)[] = [];
		let wasFull =
			choice.tags.size === note.tags.length && choice.type === note.type;
		let hadAny = !!(choice.tags.size || choice.type);
		function update() {
			const n = choice.tags.size + Number(!!choice.type);
			pick.checked = n === note.tags.length + Number(!!note.type);
			pick.indeterminate = !!n && !pick.checked;
			selected += Number(!!n) - Number(hadAny);
			complete += Number(pick.checked) - Number(wasFull);
			wasFull = pick.checked;
			hadAny = !!n;
			for (const fn of chips) {
				fn();
			}
		}
		pick.addEventListener("change", () => {
			const on = pick.checked;
			choice.tags = new Set(on ? note.tags : []);
			choice.type = on ? note.type : undefined;
			update();
			sync();
		});
		function property(key: "tags" | "type", items: string[]) {
			const isTags = key === "tags";
			const group = html("div", "gg-prop-values", row);
			html("span", "gg-ai-hint", group).textContent =
				note.names?.[key] ?? key;
			const container = html("div", "gg-prop-chips", group);
			if (isTags) {
				for (const tag of old) {
					html("span", "gg-prop-old", container).textContent =
						"#" + tag;
				}
			}
			for (const item of items) {
				const chip = html(
					"button",
					"gg-button gg-prop-chip",
					container,
				);
				chip.type = "button";
				chip.textContent = (isTags ? "#" : "") + item;
				if (
					!(isTags
						? plan.knownTags.has(
								item.normalize("NFC").toLowerCase(),
							)
						: plan.knownTypes.has(item))
				) {
					html("small", "", chip).textContent = t("aiPropNew");
				}
				chip.append(dom.closeIcon());
				chips.push(() =>
					chip.setAttribute(
						"aria-pressed",
						String(isTags ? choice.tags.has(item) : !!choice.type),
					),
				);
				chip.addEventListener("click", () => {
					if (!isTags) {
						choice.type = choice.type ? undefined : item;
					} else if (!choice.tags.delete(item)) {
						choice.tags.add(item);
					}
					update();
					sync();
				});
			}
		}
		if (note.tags.length) {
			property("tags", note.tags);
		}
		if (note.type) {
			property("type", [note.type]);
		}
		const text = html("p", "gg-prop-excerpt", row);
		text.textContent = excerpt;
		text.hidden = !expanded.has(index);
		expand.addEventListener("click", () => {
			text.hidden = !text.hidden;
			if (text.hidden) {
				expanded.delete(index);
			} else {
				expanded.add(index);
			}
			expand.setAttribute("aria-expanded", String(!text.hidden));
		});
		rendered.set(index, update);
		update();
	}
	all.addEventListener("change", () => {
		for (const [i, choice] of choices.entries()) {
			const row = rows[i]!;
			choice.tags = new Set(all.checked ? row.tags : []);
			choice.type = all.checked ? row.type : undefined;
		}
		for (const fn of rendered.values()) {
			fn();
		}
		selected = complete = all.checked ? rows.length : 0;
		sync();
	});
	windowRows(dom, list, rows.length, 130, render, (index) =>
		rendered.delete(index),
	);
	sync();
	return () => {
		const changes: PropertyChange[] = [];
		for (const [i, row] of rows.entries()) {
			const choice = choices[i]!;
			if (choice.tags.size || choice.type) {
				changes.push({
					path: row.path,
					tags: row.tags.filter((tag) => choice.tags.has(tag)),
					type: choice.type,
				});
			}
		}
		return changes;
	};
}
