import {
	tagKey,
	type PropertyChange,
	type PropertyPreview,
	type PropertyIssue,
	type PropertyRow,
} from "../ai/property-types";
import type { Translate, Messages } from "../i18n";
import { recommendedTags } from "../ai/property-recommendations";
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
	limit: "aiPropLimitReached",
};

/** Refresh mounted labels in place without retaining discarded virtual rows. */
export class PropertyLabels {
	private readonly updates = new WeakMap<
		HTMLElement,
		(t: Translate) => void
	>();

	constructor(private readonly t: Translate) {}

	bind(node: HTMLElement, update: (t: Translate) => void) {
		node.classList.add("gg-prop-localized");
		this.updates.set(node, update);
		update(this.t);
	}

	set(
		node: HTMLElement,
		key: keyof Messages,
		params?: Parameters<Translate>[1],
	) {
		this.bind(node, (t) => {
			node.textContent = t(key, params);
		});
	}

	clear(node: HTMLElement) {
		this.updates.delete(node);
		node.classList.remove("gg-prop-localized");
	}

	refresh(root: HTMLElement) {
		for (const node of root.querySelectorAll<HTMLElement>(
			".gg-prop-localized",
		)) {
			this.updates.get(node)?.(this.t);
		}
	}
}

/** Render nearby groups, preserving measured heights and the focused controls during scroll. */
export function windowRows(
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
	labels: PropertyLabels,
	parent: HTMLElement,
	items: Report[],
	errors: boolean,
) {
	if (!items.length) {
		return;
	}
	const details = dom.html("details", "gg-prop-report", parent);
	labels.set(
		dom.html("summary", errors ? "gg-ai-error" : "", details),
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
			labels.set(
				dom.html("span", "gg-ai-hint", line),
				reasons[item.reason],
			);
		});
	});
}

/** Selection lives outside the DOM so scrolling and incremental rendering cannot lose changes. */
export function createReview(
	dom: GraphDom,
	labels: PropertyLabels,
	review: HTMLElement,
	plan: PropertyPreview,
	apply: HTMLButtonElement,
	count: HTMLElement,
	glyph: (path: string) => SVGSVGElement,
) {
	const html = dom.html.bind(dom);
	const { rows } = plan;
	const choices = rows.map((row) => {
		const automatic = recommendedTags(row);
		return { automatic, tags: new Set(automatic), type: row.type };
	});
	const hasManual = rows.some(
		(row, i) => row.tags.length !== choices[i]!.automatic.length,
	);
	const recommended = choices.filter(
		(c) => c.automatic.length || c.type,
	).length;
	let selected = recommended;
	let complete = recommended;

	function state(index: number) {
		const choice = choices[index]!,
			row = rows[index]!;
		const any = !!(choice.tags.size || choice.type);
		const eligible = !!(choice.automatic.length || row.type);
		const full =
			eligible &&
			choice.automatic.every((tag) => choice.tags.has(tag)) &&
			choice.type === row.type;
		return { any, eligible, full };
	}
	function toggle(index: number, change: () => void) {
		const before = state(index);
		change();
		const after = state(index);
		selected += Number(after.any) - Number(before.any);
		complete += Number(after.full) - Number(before.full);
		rendered.get(index)?.();
	}
	function choose(index: number, on: boolean) {
		const choice = choices[index]!;
		toggle(index, () => {
			if (on) {
				for (const value of choice.automatic) {
					choice.tags.add(value);
				}
			} else {
				choice.tags.clear();
			}
			choice.type = on ? rows[index]!.type : undefined;
		});
	}
	const allLabel = html("label", "gg-prop-all", review);
	const all = html("input", "gg-prop-check", allLabel);
	all.type = "checkbox";
	labels.set(
		html("span", "", allLabel),
		hasManual ? "aiPropRecommended" : "aiPropAll",
	);
	allLabel.hidden = !recommended;
	const list = html("div", "gg-prop-notes", review);
	const total = rows.length + plan.issues.length + plan.skipped.length;
	labels.set(html("div", "gg-prop-total gg-ai-hint", list), "aiPropTotal", {
		total,
		count: rows.length,
	});
	report(dom, labels, list, plan.skipped, false);
	report(dom, labels, list, plan.issues, true);
	if (plan.noExistingTags) {
		labels.set(html("p", "gg-ai-hint", list), "aiPropNoTags");
	} else if (!rows.length) {
		labels.set(html("p", "gg-ai-hint", list), "aiPropNone");
	}
	function sync() {
		all.checked = !!recommended && complete === recommended;
		all.indeterminate = selected > 0 && !all.checked;
		labels.set(count, "aiSelected", {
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
		expand.hidden = !excerpt && !note.tagEvidence?.length;
		expand.setAttribute("aria-expanded", String(expanded.has(index)));
		labels.bind(expand, (t) => {
			expand.title = t(
				note.tagEvidence?.length ? "aiPropWhy" : "aiPropExcerpt",
			);
			expand.setAttribute("aria-label", expand.title + " " + path);
		});
		html("div", "gg-prop-path", row).textContent = path;
		const chips: (() => void)[] = [];
		function update() {
			const { eligible, any, full } = state(index);
			pick.disabled = !eligible && !any;
			pick.checked = eligible ? full : any;
			pick.indeterminate = any && !pick.checked;
			for (const fn of chips) {
				fn();
			}
		}
		pick.addEventListener("change", () => {
			choose(index, pick.checked);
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
						? plan.knownTags.has(tagKey(item))
						: plan.knownTypes.has(item))
				) {
					labels.set(html("small", "", chip), "aiPropNew");
				}
				const manual = isTags && !choice.automatic.includes(item);
				if (manual) {
					chip.classList.add("gg-prop-manual");
					labels.set(html("small", "", chip), "aiPropManual");
				}
				chip.append(dom.closeIcon());
				chips.push(() =>
					chip.setAttribute(
						"aria-pressed",
						String(isTags ? choice.tags.has(item) : !!choice.type),
					),
				);
				chip.addEventListener("click", () => {
					toggle(index, () => {
						if (!isTags) {
							choice.type = choice.type ? undefined : item;
						} else if (!choice.tags.delete(item)) {
							choice.tags.add(item);
						}
					});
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
		const text = html("div", "gg-prop-excerpt", row);
		const reasons = {
			examples: "aiPropExamples",
			fragment: "aiPropFragment",
			list: "aiPropFromList",
			phrase: "aiPropFromText",
		} as const;
		for (const evidence of note.tagEvidence ?? []) {
			const item = html("div", "gg-prop-explanation", text);
			html("strong", "", item).textContent = "#" + evidence.value;
			labels.set(html("span", "", item), reasons[evidence.source]);
			for (const path of evidence.examplePaths) {
				html("div", "gg-prop-reference", item).textContent = path;
			}
			if (evidence.excerpt) {
				html("div", "", item).textContent = evidence.excerpt;
			}
		}
		if (excerpt) {
			if (note.tagEvidence?.length) {
				labels.set(html("div", "gg-ai-hint", text), "aiPropExcerpt");
			}
			html("div", "", text).textContent = excerpt;
		}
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
		for (let i = 0; i < rows.length; i++) {
			choose(i, all.checked);
		}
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
