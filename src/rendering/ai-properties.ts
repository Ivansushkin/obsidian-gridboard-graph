import { dictionaryLanguages } from "../ai/property-dictionary";
import type { AiActions } from "../ai/manager";
import { defaultModels } from "../ai/features";
import {
	validTag,
	type PropertyChange,
	type PropertySource,
	type PropertyIssue,
	type PropertySession,
} from "../ai/property-types";
import { createReview, report } from "./property-review";
import type { Messages, Translate } from "../i18n";
import type { FieldHelp } from "./ai-help";
import type { GraphDom } from "./dom";

type Key = keyof Messages;
const sources = ["aiPropAuto", "aiPropExisting", "aiPropList"] as const;
const rules = ["aiPropOnly", "aiPropMore"] as const;
const tagIcon = "M3 4v7l9 9 8-8-9-9H4a1 1 0 0 0-1 1M7 7h.01M14 3l9 9-8 9";
const typeIcon =
	"M12 2l5 8H7zM3 14h7v7H3zM21 17.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0";
const sparkles =
	"M10 3l2.4 7L19 12l-6.6 2.2L10 21l-2.2-6.8L1 12l6.8-2zM19 2v5m-2.5-2.5h5M20 17v4m-2-2h4";

/** Own one draft, preview and in-memory undo journal for the open panel. */
export function createProperties(
	dom: GraphDom,
	page: HTMLElement,
	t: Translate,
	glyph: (path: string) => SVGSVGElement,
	field: FieldHelp,
	signal: AbortSignal,
	ai: AiActions | undefined,
	finishSession: () => void,
	lock: (on: boolean) => void,
) {
	const labels = new Map<HTMLElement, Key>();
	const html = dom.html.bind(dom);
	const label = (parent: HTMLElement, key: Key, cls = "") => {
		const span = html("span", cls, parent);
		labels.set(span, key);
		return span;
	};
	const button = (parent: HTMLElement, cls: string, path?: string) => {
		const el = html("button", "gg-button gg-prop-" + cls, parent);
		el.type = "button";
		if (path) {
			el.append(glyph(path));
		}
		return el;
	};
	const checkbox = (parent: HTMLElement) => {
		const el = html("input", "gg-prop-check", parent);
		el.type = "checkbox";
		return el;
	};
	const select = (
		parent: HTMLElement,
		title: Key,
		options: readonly Key[],
	) => {
		const row = html("div", "gg-ai-field", parent);
		const input = html("select", "dropdown", row);
		for (const key of options) {
			const option = html("option", "", input);
			option.value = key;
			labels.set(option, key);
		}
		return { input, hint: field(input, title) };
	};
	const disabled = label(page, "aiDisabled", "gg-prop-disabled");
	const editor = html("div", "gg-prop-editor", page);
	const form = html("div", "gg-prop-form", editor);
	const intro = html("div", "gg-prop-intro", form);
	intro.append(glyph("M8 3h8l5 5v11H8zM15 3v6h6M4 7v15h12"));
	label(intro, "aiPropIntro");
	const { input: language, hint: languageHint } = select(
		form,
		"aiPropLanguage",
		["aiPropDetect"],
	);
	let model = ai?.models?.properties ?? defaultModels.properties;
	function updateLanguages() {
		while (language.options.length > 1) {
			language.remove(1);
		}
		for (const code of dictionaryLanguages.filter((code) =>
			model.languages.includes(code),
		)) {
			const option = html("option", "", language);
			option.value = code;
			const name =
				new Intl.DisplayNames([code], { type: "language" }).of(code) ??
				code;
			option.textContent = name.charAt(0).toUpperCase() + name.slice(1);
		}
	}
	updateLanguages();

	function section(key: "tags" | "type") {
		const isTags = key === "tags";
		const section = html("div", "gg-prop-section", form);
		const head = html("label", "gg-prop-head", section);
		html("span", "gg-ai-icon", head).append(
			glyph(isTags ? tagIcon : typeIcon),
		);
		html("strong", "", head).textContent = key;
		const enabled = checkbox(head);
		const options = html("div", "gg-prop-options", section);
		if (isTags) {
			options.append(limitRow);
		}
		const { input: source, hint: sourceHint } = select(
			options,
			isTags ? "aiPropTagsSource" : "aiPropTypeSource",
			sources,
		);
		const list = html("div", "gg-prop-list", options);
		const allowed = isTags ? "aiPropAllowedTags" : "aiPropAllowedTypes";
		const { input: rule, hint: listHint } = select(list, allowed, rules);
		rule.value = "aiPropMore";
		const chips = html("div", "gg-prop-input", list);
		const input = html("input", "", chips);
		chips.addEventListener(
			"click",
			(event) => {
				if (event.target === chips) {
					input.focus();
				}
			},
			{ signal },
		);
		input.type = "text";
		input.autocomplete = "off";
		input.setAttribute("aria-describedby", rule.id + "-hint");
		const invalid = label(list, "aiPropInvalidTag", "gg-ai-error");
		const entries = new Set<string>();
		const values = () =>
			Array.from(
				new Set([
					...entries,
					...input.value
						.split(/[,;，]/u)
						.map((v) =>
							isTags
								? v.trim().replace(/^#+/u, "").trim()
								: v.trim(),
						)
						.filter(Boolean),
				]),
			);
		function commit() {
			for (const value of values()) {
				if (entries.has(value)) {
					continue;
				}
				entries.add(value);
				const chip = button(chips, "chip");
				chip.textContent = (isTags ? "#" : "") + value;
				chip.append(dom.closeIcon());
				chip.title = t("deleteGraphItem") + " " + value;
				chips.insertBefore(chip, input);
				chip.addEventListener("click", () => {
					entries.delete(value);
					chip.remove();
					input.focus();
					refresh();
				});
			}
			input.value = "";
			refresh();
		}
		input.addEventListener(
			"keydown",
			(event) => {
				if (event.isComposing) {
					return;
				}
				if (["Enter", ",", ";"].includes(event.key)) {
					event.preventDefault();
					event.stopPropagation();
					commit();
				} else if (event.key === "Backspace" && !input.value) {
					(
						input.previousElementSibling as HTMLButtonElement | null
					)?.click();
				}
			},
			{ signal },
		);
		input.addEventListener(
			"input",
			(event) => {
				if (
					!(event as InputEvent).isComposing &&
					/[,;，]/u.test(input.value)
				) {
					commit();
				} else {
					refresh();
				}
			},
			{ signal },
		);
		for (const el of [enabled, source, rule]) {
			el.addEventListener("change", refresh, { signal });
		}
		const custom = () => source.value === "aiPropList";
		const open = () =>
			enabled.checked &&
			(source.value === "aiPropAuto" ||
				(custom() && rule.value === "aiPropMore"));
		return {
			enabled,
			config(): PropertySource | undefined {
				if (!enabled.checked) {
					return;
				}
				return {
					mode: custom()
						? rule.value === "aiPropOnly"
							? "only"
							: "more"
						: source.value === "aiPropExisting"
							? "existing"
							: "auto",
					values: custom() ? values() : [],
				};
			},
			open,
			values,
			custom,
			commit,
			sync() {
				options.hidden = !enabled.checked;
				list.hidden = !custom();
				listHint(t("aiPropListHint"));
				sourceHint(
					custom()
						? ""
						: t(
								source.value === "aiPropExisting"
									? "aiPropExistingHint"
									: isTags
										? "aiPropAutoTags"
										: "aiPropAutoType",
							),
				);
				input.setAttribute("aria-label", t(allowed));
				input.placeholder = t("aiPropAdd");
				invalid.hidden = !isTags || values().every(validTag);
				return (
					!enabled.checked ||
					!custom() ||
					(values().length > 0 && invalid.hidden)
				);
			},
		};
	}

	const limitRow = html("div", "gg-prop-limit", form);
	const limitLabel = label(limitRow, "aiPropLimit");
	const stepper = html("div", "gg-prop-stepper", limitRow);
	const less = button(stepper, "step", "M5 12h14");
	const limit = html("input", "", stepper);
	limit.type = "number";
	limit.min = "1";
	limit.value = "5";
	limitLabel.id = page.id + "-limit";
	limit.setAttribute("aria-labelledby", limitLabel.id);
	const more = button(stepper, "step", "M5 12h14M12 5v14");
	for (const [el, step] of [
		[less, -1],
		[more, 1],
	] as const) {
		el.setAttribute("aria-label", step === 1 ? "+1" : "−1");
		el.addEventListener(
			"click",
			() => {
				limit.stepUp(step);
				refresh();
			},
			{ signal },
		);
	}
	limit.addEventListener("input", refresh, { signal });
	const tags = section("tags"),
		type = section("type");
	const footer = html("div", "gg-prop-footer", editor);
	if (ai?.preview) {
		label(footer, "aiPropDemo", "gg-ai-hint");
	}
	const feedback = html("span", "gg-ai-hint", footer);
	feedback.setAttribute("role", "status");
	const generate = button(footer, "primary", sparkles);
	label(generate, "aiPropGenerate");
	const review = html("div", "gg-prop-review", editor);
	const heading = html("strong", "", review);
	labels.set(heading, "aiPropReview");
	const actions = html("div", "gg-prop-footer", review);
	const count = html("span", "gg-prop-count", actions);
	count.setAttribute("aria-live", "polite");
	const cancel = button(actions, "cancel");
	labels.set(cancel, "cancelFolderAction");
	const apply = button(actions, "primary", "M5 12l4 4L19 6");
	label(apply, "aiPropApply");
	const body = page.parentElement!;
	const done = html("div", "gg-prop-done", body);
	body.prepend(done);
	const summary = html("strong", "", done);
	summary.setAttribute("role", "status");
	const bar = html("progress", "gg-ai-progress", done);
	const issues = html("div", "gg-prop-feedback", done);
	const stop = button(done, "cancel");
	labels.set(stop, "aiPropStop");
	const undo = button(done, "cancel");
	const finish = button(done, "primary");
	labels.set(finish, "aiPropDone");
	review.hidden = done.hidden = feedback.hidden = true;
	language.addEventListener("change", refresh, { signal });
	function refresh() {
		const tagsValid = tags.sync(),
			typeValid = type.sync();
		const selected = tags.enabled.checked || type.enabled.checked;
		language.disabled = selected && !tags.open() && !type.open();
		languageHint(
			t(
				language.value === "aiPropDetect" && !language.disabled
					? "aiPropDetectHint"
					: "aiPropLanguageHint",
			),
		);
		less.disabled = limit.valueAsNumber <= 1;
		footer.hidden = form.hidden || !selected;
		generate.disabled =
			!tagsValid ||
			!typeValid ||
			(tags.enabled.checked && (!limit.value || !limit.validity.valid));
	}

	let session: PropertySession | undefined;
	let selection: (() => PropertyChange[]) | undefined;
	let task: AbortController | undefined;
	let installation: string | undefined;
	let writing = false;
	let locked = false;
	function setLocked(on: boolean) {
		locked = on;
		lock(on);
	}
	function clearReview() {
		selection = undefined;
		for (const child of [...review.children]) {
			if (child !== heading && child !== actions) {
				child.remove();
			}
		}
		review.hidden = true;
	}
	function reset(message = "") {
		task?.abort();
		task = undefined;
		clearReview();
		session = undefined;
		setLocked(false);
		issues.replaceChildren();
		done.hidden = true;
		form.hidden = false;
		feedback.hidden = !message;
		feedback.textContent = message;
		refresh();
	}
	function status(key: Key, n: number, total: number) {
		bar.max = total || 1;
		bar.value = n;
		summary.textContent = t(key, {
			count:
				key === "aiPropProcessing"
					? Math.floor((n * 100) / (total || 1))
					: n,
			total,
		});
		bar.setAttribute("aria-label", summary.textContent);
	}
	function working(key: Key, total: number) {
		const controller = new AbortController();
		task = controller;
		issues.replaceChildren();
		form.hidden =
			footer.hidden =
			review.hidden =
			undo.hidden =
			finish.hidden =
				true;
		done.hidden = bar.hidden = stop.hidden = stop.disabled = false;
		status(key, 0, total);
		body.scrollTop = 0;
		stop.focus();
		return controller;
	}
	async function generateReview() {
		if (task || session || !ai?.generateProperties) {
			return;
		}
		for (const field of [tags, type]) {
			if (field.enabled.checked && field.custom()) {
				field.commit();
			}
		}
		if (generate.disabled) {
			return;
		}
		const run = working("aiPropProcessing", 0);
		try {
			const plan = await ai.generateProperties(
				{
					tags: tags.config(),
					type: type.config(),
					limit: limit.valueAsNumber,
					language:
						language.value === "aiPropDetect"
							? "auto"
							: language.value,
				},
				run.signal,
				(n, total) => {
					if (!run.signal.aborted) {
						status("aiPropProcessing", n, total);
					}
				},
			);
			if (run.signal.aborted) {
				return;
			}
			task = undefined;
			session = plan.session;
			done.hidden = true;
			selection = createReview(dom, t, review, plan, apply, count, glyph);
			review.append(actions);
			review.hidden = false;
			body.scrollTop = 0;
			(
				review.querySelector<HTMLInputElement>(".gg-prop-check") ??
				cancel
			).focus({ preventScroll: true });
		} catch {
			if (!run.signal.aborted) {
				reset(t("aiPropFailed"));
				generate.focus();
			}
		}
	}
	async function write(reverting: boolean) {
		if (!session || task || writing) {
			return;
		}
		const journal = session;
		const changes = reverting
			? journal.pending().map((path) => ({ path, tags: [] }))
			: (selection?.() ?? []);
		if (!changes.length) {
			return;
		}
		const key = reverting ? "aiPropUndoing" : "aiPropWriting";
		const run = working(key, changes.length);
		writing = true;
		setLocked(true);
		clearReview();
		const errors: PropertyIssue[] = [];
		let processed = 0;
		for (const change of changes) {
			if (run.signal.aborted || signal.aborted) {
				break;
			}
			try {
				const issue = reverting
					? await journal.undo(change.path)
					: await journal.apply(change);
				if (issue) {
					errors.push(issue);
				}
			} catch {
				errors.push({ path: change.path, reason: "write" });
			}
			if (signal.aborted) {
				return;
			}
			status(key, ++processed, changes.length);
		}
		task = undefined;
		writing = false;
		const remaining = journal.pending().length;
		setLocked(remaining > 0);
		stop.hidden = bar.hidden = true;
		summary.textContent = t(
			reverting ? "aiPropReverted" : "aiPropApplied",
			{ count: processed - errors.length, total: changes.length },
		);
		if (processed < changes.length) {
			html("p", "gg-ai-hint", issues).textContent = t("aiPropStopped", {
				count: changes.length - processed,
			});
		}
		report(dom, t, issues, errors, true);
		if (remaining) {
			html("p", "gg-ai-hint", issues).textContent = t(
				"aiPropUntilClose",
				{ count: remaining },
			);
		}
		undo.hidden = !remaining;
		undo.textContent = t(reverting ? "aiPropRetryUndo" : "aiPropUndo");
		finish.hidden = false;
		body.scrollTop = 0;
		(remaining ? undo : finish).focus({ preventScroll: true });
	}
	generate.addEventListener("click", () => void generateReview(), { signal });
	stop.addEventListener(
		"click",
		() => {
			if (writing) {
				stop.disabled = true;
				task?.abort();
			} else {
				reset();
				generate.focus();
			}
		},
		{ signal },
	);
	cancel.addEventListener(
		"click",
		() => {
			reset();
			generate.focus();
		},
		{ signal },
	);
	apply.addEventListener("click", () => void write(false), { signal });
	undo.addEventListener("click", () => void write(true), { signal });
	finish.addEventListener(
		"click",
		() => {
			if (writing || task) {
				return;
			}
			reset();
			finishSession();
		},
		{ signal },
	);
	return {
		locked: () => locked,
		reset,
		localize() {
			for (const [node, key] of labels) {
				node.textContent = t(key);
			}
			refresh();
		},
		setModelEnabled(enabled: boolean, id?: string) {
			const next = ai?.models?.properties ?? defaultModels.properties;
			const changed = next !== model || id !== installation;
			if ((changed || !enabled) && !writing && (task || selection)) {
				reset();
			}
			if (next !== model) {
				model = next;
				updateLanguages();
				refresh();
			}
			installation = id;
			disabled.hidden = enabled;
			editor.hidden = !enabled;
		},
	};
}
