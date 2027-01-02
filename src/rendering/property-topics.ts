import { excerpts } from "../ai/property-batch";
import {
	tagKey,
	tagSlots,
	validTag,
	type PropertyPreview,
	type PropertySource,
	type PropertyRow,
	type TopicDraft,
} from "../ai/property-types";
import type { GraphDom } from "./dom";
import { type PropertyLabels, report, windowRows } from "./property-review";

const pathKey = (value: string) => value.normalize("NFC").toLowerCase();

/** Drafts are never changes. Merge explicit selections by path before the
 * ordinary review, keeping the owner's spelling and respecting the list. */
export function chooseTopics(
	dom: GraphDom,
	labels: PropertyLabels,
	review: HTMLElement,
	plan: PropertyPreview,
	source: PropertySource,
	limit: number,
	preview: HTMLButtonElement,
	count: HTMLElement,
) {
	const html = dom.html.bind(dom);
	const list = html("div", "gg-prop-notes", review);
	const strict = source.mode === "only";
	const files = new Map(plan.rows.map((r) => [r.path, r]));
	const names = new Map<string, string>();
	for (const value of source.values) {
		names.set(tagKey(value), value);
	}
	if (!strict) {
		for (const row of plan.rows) {
			for (const tag of row.old) {
				const id = tagKey(tag);
				if (!names.has(id)) {
					names.set(id, tag);
				}
			}
		}
	}
	const choices = new Set<{
		id: string;
		value: string;
		selected: Set<string>;
	}>();
	const staged = new Map<string, PropertyRow>();
	function sync() {
		staged.clear();
		for (const { id, value, selected } of choices) {
			if (!validTag(value) || (strict && !names.has(id))) {
				continue;
			}
			for (const path of selected) {
				const file = files.get(path);
				if (!file) {
					continue;
				}
				const row = staged.get(path) ?? {
					...file,
					tags: [],
					tagEvidence: undefined,
					type: undefined,
				};
				if (![...row.old, ...row.tags].some((x) => tagKey(x) === id)) {
					row.tags.push(value);
					staged.set(path, row);
				}
			}
		}
		const full = [...staged.values()].some(
			(r) => r.tags.length > tagSlots(r.old, limit),
		);
		if (full) {
			labels.bind(count, (t) => {
				count.textContent = t("aiPropLimit") + " ≤ " + limit;
			});
		} else {
			labels.set(count, "aiSelected", {
				count: staged.size,
				total: files.size,
			});
		}
		preview.disabled = !staged.size || full;
	}
	labels.set(html("p", "gg-ai-hint", list), "aiPropTopicHint");
	report(dom, labels, list, plan.issues, true);
	function card(draft?: TopicDraft) {
		const box = html("div", "gg-prop-note gg-topic", list);
		const choice = {
			id: "",
			value: "",
			selected: new Set<string>(),
		};
		choices.add(choice);
		const head = html("div", "gg-prop-chips", box);
		const input = html("input", "gg-topic-name", head);
		input.value = draft?.names[0] ?? source.values[0] ?? "";
		const suggestions = html("datalist", "", head);
		suggestions.id = review.id + "-topics-" + list.childElementCount;
		input.setAttribute("list", suggestions.id);
		const chips = html("div", "gg-prop-chips", box);
		for (const name of draft?.names ?? []) {
			const option = html("button", "gg-button gg-prop-chip", chips);
			option.type = "button";
			option.textContent = "#" + name;
			option.addEventListener("click", () => {
				input.value = name;
				rename();
			});
		}
		const hide = draft
			? html("button", "gg-button gg-prop-cancel", head)
			: undefined;
		if (hide) {
			hide.type = "button";
			labels.set(hide, "aiPropHideTopic");
			hide.addEventListener("click", () => {
				choices.delete(choice);
				box.remove();
				sync();
			});
		}
		const invalid = html("div", "gg-ai-error", box);
		const filter = html("input", "gg-topic-filter", box);
		filter.hidden = !!draft;
		filter.type = "search";
		labels.bind(input, (t) => {
			input.setAttribute("aria-label", t("aiPropAllowedTags"));
			input.placeholder = t("aiPropAdd");
		});
		labels.bind(filter, (t) => {
			filter.placeholder = t("aiPropFilterPath");
			filter.setAttribute("aria-label", filter.placeholder);
		});
		labels.set(invalid, strict ? "aiPropOnly" : "aiPropInvalidTag");
		const container = html("div", "", box);
		function show() {
			container.replaceChildren();
			const rows = html(
				"div",
				draft ? "gg-topic-files" : "gg-topic-files gg-topic-manual",
				container,
			);
			const query = pathKey(filter.value);
			const members: TopicDraft["members"] =
				draft?.members ??
				(query
					? plan.rows.filter((r) => pathKey(r.path).includes(query))
					: plan.rows);
			const nameIndex =
				draft?.names.findIndex((n) => tagKey(n) === choice.id) ?? -1;
			windowRows(dom, rows, members.length, 36, (parent, i) => {
				const { path, offsets } = members[i]!;
				const offset = offsets?.[nameIndex];
				const file = files.get(path);
				if (!file) {
					return;
				}
				const row = html("div", "gg-topic-member", parent);
				const check = html("input", "gg-prop-check", row);
				check.type = "checkbox";
				check.setAttribute("aria-label", path);
				check.checked = choice.selected.has(path);
				const full = !tagSlots(file.old, limit);
				check.disabled =
					!invalid.hidden ||
					!choice.value ||
					full ||
					file.old.some((x) => tagKey(x) === choice.id);
				if (full) {
					labels.bind(row, (t) => {
						row.title = t("aiPropLimitReached");
					});
				}
				check.addEventListener("change", () => {
					if (check.checked) {
						choice.selected.add(path);
					} else {
						choice.selected.delete(path);
					}
					sync();
				});
				const details = html("details", "", row);
				html("summary", "", details).textContent = path;
				async function showExcerpt() {
					if (!details.open || details.childElementCount > 1) {
						return;
					}
					const text = html("div", "gg-ai-hint", details);
					try {
						const note = await plan.session.read(path);
						if ("reason" in note) {
							labels.set(
								text,
								note.reason === "changed"
									? "aiPropChanged"
									: "aiPropRead",
							);
							return;
						}
						const evidence: { offset?: number; excerpt?: string } =
							{ offset };
						const context = excerpts(note, [evidence]);
						if (evidence.excerpt) {
							text.textContent = evidence.excerpt;
						} else {
							labels.bind(text, (t) => {
								text.textContent =
									t("aiPropExcerpt") + " · " + context;
							});
						}
					} catch {
						labels.set(text, "aiPropRead");
					}
				}
				details.addEventListener("toggle", () => void showExcerpt());
			});
		}
		function rename() {
			const value = input.value.trim().replace(/^#/u, "");
			choice.id = tagKey(value);
			choice.value = names.get(choice.id) ?? value;
			choice.selected.clear();
			invalid.hidden =
				!value ||
				(validTag(value) && (!strict || names.has(choice.id)));
			suggestions.replaceChildren();
			for (const [id, tag] of names) {
				if (id.includes(choice.id)) {
					html("option", "", suggestions).value = tag;
				}
				if (suggestions.childElementCount >= 50) {
					break;
				}
			}
			show();
			sync();
		}
		input.addEventListener("input", rename);
		filter.addEventListener("input", show);
		rename();
	}
	if (!strict) {
		if (!plan.topics?.length) {
			labels.set(html("p", "gg-ai-hint", list), "aiPropNone");
		}
		for (const draft of plan.topics ?? []) {
			card(draft);
		}
	}
	if (source.values.length) {
		labels.set(html("strong", "", list), "aiPropChooseNotes");
		card();
	}
	sync();
	return {
		plan,
		rows: () => [...staged.values()],
	};
}
