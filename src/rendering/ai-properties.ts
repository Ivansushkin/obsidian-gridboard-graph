import { dictionaryLanguages } from "../ai/property-dictionary";
import type { AiActions } from "../ai/manager";
import { defaultModels } from "../ai/features";
import {
	defaultTagLimit,
	tagKey,
	validTag,
	type PropertyChange,
	type PropertySource,
	type PropertyIssue,
	type PropertySession,
	type PropertyPreview,
	type PropertyRow,
} from "../ai/property-types";
import { createReview, PropertyLabels, report } from "./property-review";
import { chooseTopics } from "./property-topics";
import { excerpts } from "../ai/property-batch";
import type { Messages, Translate } from "../i18n";
import type { FieldHelp } from "./ai-help";
import type { GraphDom } from "./dom";

type Key = keyof Messages;
type PropertyAction =
	| "taskTags"
	| "taskTypes"
	| "taskTagsTypes"
	| "taskTopics"
	| "taskReadNotes"
	| "taskReviewNotes"
	| "taskWrite"
	| "taskUndo";
export interface PropertyStep {
	action: PropertyAction;
	count: number;
	total: number;
	message: string;
}

const sources = ["aiPropAuto", "aiPropExisting", "aiPropList"] as const;
const rules = ["aiPropOnly", "aiPropMore"] as const;
const sparkles =
	"M10 3l2.4 7L19 12l-6.6 2.2L10 21l-2.2-6.8L1 12l6.8-2zM19 2v5m-2.5-2.5h5M20 17v4m-2-2h4";

/** Keep the task, review and undo journal in the board tab across panel dismissals. */
export function createProperties(
	dom: GraphDom,
	page: HTMLElement,
	t: Translate,
	glyph: (path: string) => SVGSVGElement,
	field: FieldHelp,
	signal: AbortSignal,
	ai: AiActions | undefined,
	finishSession: () => void,
	setSessionActive: (active: boolean) => void,
	progress: (step?: PropertyStep) => void,
) {
	const labels = new PropertyLabels(t);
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
	const select = (
		parent: HTMLElement,
		title: Key,
		options: readonly Key[],
	) => {
		const row = html("div", "gg-ai-field gg-ai-select-field", parent);
		const input = html("select", "dropdown", row);
		for (const key of options) {
			const option = html("option", "", input);
			option.value = key;
			labels.set(option, key);
		}
		return { input, hint: field(input, title) };
	};
	const editor = html("div", "gg-prop-editor", page);
	const form = html("div", "gg-prop-form", editor);
	const { input: language, hint: languageHint } = select(
		form,
		"aiPropLanguage",
		["aiPropDetect"],
	);
	let model = ai?.models?.properties ?? defaultModels.properties;
	function updateLanguages() {
		const selected = language.value;
		while (language.options.length > 1) {
			language.remove(1);
		}
		const supported = dictionaryLanguages.filter((code) =>
			model.languages.includes(code),
		);
		for (const code of supported) {
			const option = html("option", "", language);
			option.value = code;
			const name =
				new Intl.DisplayNames([code], { type: "language" }).of(code) ??
				code;
			option.textContent = name.charAt(0).toUpperCase() + name.slice(1);
		}
		language.value =
			supported.find((code) => code === selected) ?? "aiPropDetect";
	}
	updateLanguages();

	function section(key: "tags" | "type") {
		const isTags = key === "tags";
		const section = html("div", "gg-prop-section", form);
		const head = html("label", "gg-prop-head", section);
		html("strong", "", head).textContent = key;
		const enabled = html("input", "gg-prop-check", head);
		enabled.type = "checkbox";
		const options = html("div", "gg-prop-options", section);
		if (isTags) {
			options.append(limitRow, limitHint);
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
		const entries = new Map<string, string>();
		function collect() {
			const items = new Map(entries);
			for (const raw of input.value.split(/[,;，]/u)) {
				const value = isTags
					? raw.trim().replace(/^#+/u, "").trim()
					: raw.trim();
				const id = isTags ? tagKey(value) : value;
				if (value && !items.has(id)) {
					items.set(id, value);
				}
			}
			return items;
		}
		function commit() {
			for (const [id, value] of collect()) {
				if (entries.has(id)) {
					continue;
				}
				entries.set(id, value);
				const chip = button(chips, "chip");
				chip.textContent = (isTags ? "#" : "") + value;
				chip.append(dom.closeIcon());
				labels.bind(chip, (translate) => {
					chip.title = translate("deleteGraphItem") + " " + value;
				});
				chips.insertBefore(chip, input);
				chip.addEventListener("click", () => {
					entries.delete(id);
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
					!("isComposing" in event && event.isComposing) &&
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
			options,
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
					values: custom() ? [...collect().values()] : [],
				};
			},
			open,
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
				const items = collect();
				invalid.hidden = !isTags || [...items.values()].every(validTag);
				return (
					!enabled.checked ||
					!custom() ||
					(items.size > 0 && invalid.hidden)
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
	limit.value = String(defaultTagLimit);
	limitLabel.id = page.id + "-limit";
	limit.setAttribute("aria-labelledby", limitLabel.id);
	const limitHint = label(form, "aiPropLimitHint", "gg-ai-hint");
	limitHint.id = limitLabel.id + "-hint";
	limit.setAttribute("aria-describedby", limitHint.id);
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
	const discover = button(tags.options, "cancel");
	discover.classList.add("gg-prop-discover");
	const footer = html("div", "gg-prop-footer", editor);
	if (ai?.preview) {
		label(footer, "aiPropDemo", "gg-ai-hint");
	}
	const feedback = label(footer, "aiPropFailed", "gg-ai-hint");
	feedback.setAttribute("role", "status");
	const generate = button(footer, "primary", sparkles);
	label(generate, "aiPropGenerate");
	const review = html("div", "gg-prop-review", editor);
	review.id = page.id + "-review";
	const heading = html("strong", "", review);
	const actions = html("div", "gg-prop-footer", review);
	const count = html("span", "gg-prop-count", actions);
	count.setAttribute("aria-live", "polite");
	const cancel = button(actions, "cancel");
	labels.set(cancel, "cancelFolderAction");
	const apply = button(actions, "primary", "M5 12l4 4L19 6");
	label(apply, "aiPropApply");
	const preview = button(actions, "primary");
	label(preview, "aiPropReview");
	preview.hidden = true;
	const body = page.parentElement!;
	const interrupted = label(body, "aiPropModelChanged", "gg-ai-hint");
	interrupted.setAttribute("role", "status");
	interrupted.hidden = true;
	body.prepend(interrupted);
	const done = html("div", "gg-prop-done", page);
	page.prepend(done);
	const summary = html("strong", "", done);
	summary.id = page.id + "-progress";
	summary.setAttribute("role", "status");
	const fragments = html("span", "gg-ai-hint", done);
	fragments.hidden = true;
	const issues = html("div", "gg-prop-feedback", done);
	const stop = button(done, "cancel");
	labels.set(stop, "aiPropStop");
	const undo = button(done, "cancel");
	const finish = button(done, "primary");
	labels.set(finish, "aiPropDone");
	review.hidden = done.hidden = feedback.hidden = true;
	let assigning = false;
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
			assigning ||
			!tagsValid ||
			!typeValid ||
			(tags.enabled.checked && (!limit.value || !limit.validity.valid));
		discover.hidden =
			!tags.enabled.checked || (!tags.open() && !tags.custom());
		discover.disabled =
			assigning || !tagsValid || !limit.value || !limit.validity.valid;
		discover.textContent = t(
			tags.open() ? "aiPropTopics" : "aiPropChooseNotes",
		);
	}

	let session: PropertySession | undefined;
	let selection: (() => PropertyChange[]) | undefined;
	let draft: ReturnType<typeof chooseTopics> | undefined;
	let task: AbortController | undefined;
	let step: Parameters<typeof status> | undefined;
	let installation: string | undefined;
	let writing = false;
	function clearReview() {
		labels.clear(count);
		draft = undefined;
		preview.hidden = true;
		apply.hidden = false;
		selection = undefined;
		for (const child of [...review.children]) {
			if (child !== heading && child !== actions) {
				child.remove();
			}
		}
		review.hidden = true;
	}
	function endTask() {
		task = undefined;
		step = undefined;
		progress();
	}
	function reset(failed = false) {
		task?.abort();
		endTask();
		clearReview();
		session = undefined;
		issues.replaceChildren();
		done.hidden = true;
		interrupted.hidden = true;
		form.hidden = false;
		setSessionActive(false);
		feedback.hidden = !failed;
		refresh();
	}
	signal.addEventListener("abort", () => reset(), { once: true });
	function status(
		action: PropertyAction,
		count: number,
		total: number,
		processed?: number,
		engine?: "WebGPU" | "CPU",
	) {
		step = [action, count, total, processed, engine];
		const manual =
			action === "taskReadNotes" || action === "taskReviewNotes";
		let message: string;
		if (action === "taskWrite" || action === "taskUndo") {
			message = t(
				action === "taskWrite" ? "aiPropWriting" : "aiPropUndoing",
				{ count, total },
			);
		} else if (manual) {
			message = total
				? t("aiCoverage", { done: count, total })
				: t(action);
		} else if (!count) {
			message = total
				? t("aiPropAnalyzing")
				: t("aiPropStarting", { model: model.name });
		} else {
			message = t("aiPropProcessing", { count, total });
		}
		if (summary.textContent !== message) {
			summary.textContent = message;
		}
		fragments.hidden = !processed;
		if (processed) {
			fragments.textContent = [
				engine,
				t("aiPropFragments", { count: processed }),
			]
				.filter(Boolean)
				.join(" · ");
		}
		progress({ action, count, total, message });
	}
	function working(action: PropertyAction, total: number) {
		// Generation belongs to its tab. Writes and undo must survive a forced switch to Models.
		(action === "taskWrite" || action === "taskUndo" ? body : page).prepend(
			done,
		);
		const controller = new AbortController();
		task = controller;
		interrupted.hidden = true;
		setSessionActive(true);
		issues.replaceChildren();
		form.hidden =
			footer.hidden =
			review.hidden =
			undo.hidden =
			finish.hidden =
				true;
		done.hidden = stop.hidden = stop.disabled = false;
		done.classList.add("is-working");
		labels.clear(summary);
		status(action, 0, total);
		body.scrollTop = 0;
		stop.focus();
		return controller;
	}
	function localizeReview() {
		heading.textContent = draft ? discover.textContent : t("aiPropReview");
	}
	function showReview(plan: PropertyPreview, source?: PropertySource) {
		const focused = done.contains(done.ownerDocument.activeElement);
		endTask();
		session = plan.session;
		done.hidden = true;
		if (plan.topics && source && source.mode !== "existing") {
			preview.hidden = false;
			apply.hidden = true;
			draft = chooseTopics(
				dom,
				labels,
				review,
				plan,
				source,
				limit.valueAsNumber,
				preview,
				count,
			);
		} else {
			selection = createReview(
				dom,
				labels,
				review,
				plan,
				apply,
				count,
				glyph,
			);
		}
		localizeReview();
		review.append(actions);
		review.hidden = false;
		if (!focused) {
			return;
		}
		body.scrollTop = 0;
		(
			review.querySelector<HTMLInputElement>(
				".gg-topic-name, .gg-prop-check:not(:disabled)",
			) ?? cancel
		).focus({ preventScroll: true });
	}
	/** Recheck explicitly selected pairs before entering the ordinary review. */
	async function reviewTopics() {
		if (!draft || task || preview.disabled) {
			return;
		}
		const { plan, rows } = draft;
		const selected = rows();
		const run = working("taskReviewNotes", selected.length);
		let checked = 0;
		clearReview();
		try {
			const ready: PropertyRow[] = [];
			for (const row of selected) {
				const value = await plan.session.read(row.path);
				if (run.signal.aborted) {
					return;
				}
				if ("reason" in value) {
					plan.issues.push(value);
				} else {
					ready.push({ ...row, excerpt: excerpts(value, []) });
				}
				status("taskReviewNotes", ++checked, selected.length);
			}
			showReview({ ...plan, topics: undefined, rows: ready });
		} catch {
			if (!run.signal.aborted) {
				reset(true);
			}
		}
	}
	async function generateReview(topics = false) {
		if (task || session || !ai?.generateProperties) {
			return;
		}
		for (const field of topics ? [tags] : [tags, type]) {
			if (field.enabled.checked && field.custom()) {
				field.commit();
			}
		}
		if (topics ? discover.disabled || discover.hidden : generate.disabled) {
			return;
		}
		const tagSource = tags.config();
		const typeSource = topics ? undefined : type.config();
		const action: PropertyAction = topics
			? tagSource?.mode === "only"
				? "taskReadNotes"
				: "taskTopics"
			: tagSource
				? typeSource
					? "taskTagsTypes"
					: "taskTags"
				: "taskTypes";
		const run = working(action, 0);
		try {
			const plan = await ai.generateProperties(
				{
					topics,
					tags: tagSource,
					type: typeSource,
					limit: limit.valueAsNumber,
					language:
						language.value === "aiPropDetect"
							? "auto"
							: language.value,
				},
				run.signal,
				(n, total, processed, engine) => {
					if (!run.signal.aborted) {
						status(action, n, total, processed, engine);
					}
				},
			);
			if (run.signal.aborted) {
				return;
			}
			showReview(plan, tagSource);
		} catch {
			if (!run.signal.aborted) {
				const focused = done.contains(done.ownerDocument.activeElement);
				reset(true);
				if (focused) {
					generate.focus();
				}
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
		const key = reverting ? "taskUndo" : "taskWrite";
		const run = working(key, changes.length);
		writing = true;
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
		const focused = done.contains(done.ownerDocument.activeElement);
		endTask();
		writing = false;
		const remaining = journal.pending().length;
		stop.hidden = true;
		done.classList.remove("is-working");
		labels.set(summary, reverting ? "aiPropReverted" : "aiPropApplied", {
			count: processed - errors.length,
			total: changes.length,
		});
		if (processed < changes.length) {
			labels.set(html("p", "gg-ai-hint", issues), "aiPropStopped", {
				count: changes.length - processed,
			});
		}
		report(dom, labels, issues, errors, true);
		if (remaining) {
			labels.set(html("p", "gg-ai-hint", issues), "aiPropUndoAvailable", {
				count: remaining,
			});
		}
		undo.hidden = !remaining;
		labels.set(undo, reverting ? "aiPropRetryUndo" : "aiPropUndo");
		finish.hidden = false;
		if (focused) {
			body.scrollTop = 0;
			(remaining ? undo : finish).focus({ preventScroll: true });
		}
	}
	generate.addEventListener("click", () => void generateReview(), { signal });
	discover.addEventListener("click", () => void generateReview(true), {
		signal,
	});
	preview.addEventListener("click", () => void reviewTopics(), { signal });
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
		hasFeedback: () => !feedback.hidden || !interrupted.hidden,
		localize() {
			labels.refresh(body);
			refresh();
			localizeReview();
			if (step) {
				status(...step);
			}
		},
		setModelEnabled(enabled: boolean, id?: string, pending = false) {
			if (assigning !== pending) {
				assigning = pending;
				refresh();
			}
			const next = ai?.models?.properties ?? defaultModels.properties;
			const changed = next !== model || id !== installation;
			if (
				(changed || !enabled) &&
				!writing &&
				(task || selection || draft)
			) {
				reset();
				interrupted.hidden = false;
			}
			if (next !== model) {
				model = next;
				updateLanguages();
				refresh();
			}
			installation = id;
			editor.hidden = !enabled;
		},
	};
}
