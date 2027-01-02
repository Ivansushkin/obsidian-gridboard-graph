import type { AiActions, AiActivity, AiState } from "../ai/manager";
import { modelKeys } from "../ai/features";
import { canCancelInstallation } from "../ai/installation";
import { MODEL_BUNDLES, type ModelKey } from "../ai/manifest";
import type { Translate } from "../i18n";
import {
	defaultAiSearch,
	type AiSearchPreferences,
} from "../settings/ai-search";
import { enabledModel, searchRole, setModelText } from "./ai-roles";
import type { PropertyStep } from "./ai-properties";
import type { GraphDom } from "./dom";

type Catalog = Partial<Record<ModelKey, AiState>>;
type LayoutMessage =
	"layoutCalculating" | "layoutFailed" | "searchFolderUnavailable";
type Task = {
	id: string;
	label: string;
	title?: string;
	counter?: string;
	detail?: string;
	announcement?: string;
	issue?: "error" | "partial";
	indexing?: boolean;
	board?: boolean;
	immediate?: boolean;
	action?: "retry" | "cancel";
	model?: ModelKey;
};
const names = { blink: "Blink", bge: "BGE" };
const phases = {
	installing: "aiInstalling",
	verifying: "aiVerifying",
	saving: "aiSaving",
	reading: "aiReading",
	removing: "aiRemoving",
} as const;

export function formatModelSize(bytes: number, t: Translate) {
	const value = (bytes / 1e6).toFixed(2).replace(".", t("aiDecimal"));
	return t("aiSize", { value });
}

/** Keep the two search roles separate, including partial coverage and retries. */
function modelTasks(
	catalog: Catalog,
	options: AiSearchPreferences,
	fullText: boolean,
	warming: boolean,
	t: Translate,
) {
	const jobs: Task[] = [];
	const fastReady =
		searchRole("blink", catalog.blink, options, fullText).index === "ready";
	for (const model of modelKeys) {
		const item = catalog[model];
		if (!item) {
			continue;
		}
		const { phase, received, error, remote, coverage } = item;
		const name = names[model];
		const available =
			model === "bge" && fastReady ? t("taskFastReady") : undefined;
		const failed = t("taskFailed", { model: name });
		if (error || phase === "damaged") {
			jobs.push({
				id: "error-" + model,
				model,
				label: failed,
				detail: t(error ?? "aiDamaged"),
				issue: "error",
			});
		}
		if (
			phase !== "initial" &&
			phase !== "enabled" &&
			phase !== "disabled" &&
			phase !== "damaged"
		) {
			const size = MODEL_BUNDLES[model].size;
			const value =
				phase === "installing" && received !== undefined
					? Math.min(received / size, 1)
					: undefined;
			const title = t(phases[phase], { model: name });
			const counter =
				value === undefined ? undefined : Math.floor(value * 100) + "%";
			jobs.push({
				id: "install-" + model,
				model,
				title,
				counter,
				label: counter ? title + " · " + counter : title,
				announcement: title,
				detail:
					value !== undefined && received !== undefined
						? formatModelSize(received, t) +
							" / " +
							formatModelSize(size, t)
						: undefined,
				immediate: !remote && phase !== "reading",
				action: canCancelInstallation(item) ? "cancel" : undefined,
			});
		}
		const { index } = searchRole(model, item, options, fullText);
		const id = "index-" + model;
		if (index === "partial" || index === "failed") {
			const partial = index === "partial";
			jobs.push({
				id,
				model,
				label:
					name +
					" · " +
					t(partial ? "searchIncomplete" : "aiIndexError"),
				title:
					partial && coverage
						? name +
							" · " +
							t("taskMissing", { count: coverage.missing })
						: undefined,
				detail: [
					coverage &&
						t("aiCoverage", {
							done: coverage.done,
							total: coverage.total,
						}),
					available,
				]
					.filter(Boolean)
					.join(" · "),
				issue: partial ? "partial" : "error",
				action: "retry",
			});
		} else if (index === "preparing" || typeof index === "object") {
			const counts =
				typeof index === "object" && index.total > 0
					? index
					: undefined;
			const ratio = counts ? counts.done / counts.total : undefined;
			const title = t(
				model === "blink" ? "taskFastSearch" : "taskDeepSearch",
			);
			jobs.push({
				id,
				model,
				label:
					name +
					" · " +
					(counts ? t("aiIndexing", counts) : t("aiPreparingIndex")),
				title,
				counter:
					counts && ratio !== undefined
						? counts.total > 9999
							? Math.floor(100 * ratio) + "%"
							: counts.done + "/" + counts.total
						: undefined,
				announcement: name + " · " + t("aiPreparingIndex"),
				detail: available,
				indexing: true,
			});
		} else if (model === "bge" && index === "ready" && warming) {
			jobs.push({
				id: "warm",
				model,
				label: t("aiWarmQuotes"),
				detail: t("taskReady"),
			});
		}
	}
	return jobs;
}

/** Share a single status line between the panel header and the board. */
export function createTaskStatus(
	dom: GraphDom,
	overlay: HTMLElement,
	panel: {
		element: HTMLElement;
		heading: HTMLElement;
		toggle: HTMLButtonElement;
	},
	t: Translate,
	signal: AbortSignal,
	ai: AiActions | undefined,
	pulse: (activity: AiActivity, open: boolean, immediate: boolean) => void,
	currentTab: () => HTMLElement,
) {
	const { heading, toggle, element } = panel;
	const header = heading.parentElement!;
	const caption = dom.html("div", "gg-ai-title", header);
	heading.before(caption);
	caption.append(heading);
	const slot = dom.html("div", "gg-task-slot", caption);
	const idle = dom.html("span", "gg-task-idle", slot);
	const readyIcon = dom.strokeIcon(2.4);
	readyIcon.append(dom.vector("path", { d: "M4 12l5 5L20 6" }));
	idle.append(readyIcon);
	const captionText = dom.html("span", "gg-task-text", idle);
	const dock = dom.html("div", "gg-task-dock", overlay);
	const badge = dom.html("div", "gg-task-badge", slot);
	badge.setAttribute("role", "group");
	const spinner = dom.html("span", "gg-task-spinner", badge);
	spinner.setAttribute("aria-hidden", "true");
	const mark = dom.html("span", "gg-task-mark", badge);
	mark.setAttribute("aria-hidden", "true");
	mark.textContent = "!";
	const text = dom.html("span", "gg-task-text", badge);
	const counter = dom.html("span", "gg-task-counter", badge);
	const more = dom.html("span", "gg-task-more", badge);
	const live = dom.html("span", "gg-task-live", overlay);
	live.setAttribute("role", "status");
	const layoutText = dom.html("span", "gg-layout-status", live);
	const announcement = dom.html("span", "", live);
	let catalog: Catalog = {};
	let options = defaultAiSearch;
	let fullText = true;
	let locked = false;
	let open = false;
	let step: PropertyStep | undefined;
	let layout: LayoutMessage | undefined;
	let importing = false;
	let moving = false;
	let activity: AiActivity = "idle";
	let timer: number | undefined;
	let aiStarted: number | undefined;
	const boardStarts = new Map<string, number>();
	// Keep recovery accessible without turning the status itself into a button.
	const retries = modelKeys.map((model) => {
		const button = dom.html("button", "gg-button gg-task-action", badge);
		button.type = "button";
		button.dataset.model = model;
		const icon = dom.strokeIcon(2, { width: "14", height: "14" });
		icon.append(dom.vector("path", { d: "M3 4v6h6M3 10a9 9 0 1 1 2 8" }));
		button.append(icon);
		const label = dom.html("span", "", button);
		button.addEventListener(
			"click",
			() => {
				if (!button.hidden && !button.disabled) {
					ai?.retrySearch?.(model);
				}
			},
			{ signal },
		);
		return { model, button, label };
	});
	const cancel = dom.html("button", "gg-button gg-task-action", badge);
	cancel.type = "button";
	cancel.addEventListener(
		"click",
		() => {
			if (!cancel.hidden) {
				ai?.cancel();
			}
		},
		{ signal },
	);

	function updateActions(jobs: Task[], onBoard: boolean) {
		const failed = jobs.filter((job) => job.action === "retry");
		for (const { model, button, label } of retries) {
			button.hidden =
				!ai?.retrySearch || !failed.some((job) => job.model === model);
			button.disabled = locked;
			if (!button.hidden) {
				const retry = t("aiRetry");
				setModelText(label, failed.length > 1 ? names[model] : retry);
				button.title = names[model] + " · " + retry;
				button.setAttribute("aria-label", button.title);
			}
		}
		// The Models tab already provides cancellation in the open panel.
		cancel.hidden =
			!onBoard || !jobs.some((job) => job.action === "cancel");
		if (!cancel.hidden) {
			setModelText(cancel, t("cancelFolderAction"));
		}
	}

	function collect() {
		const work = modelTasks(
			catalog,
			options,
			fullText,
			activity === "warm" && open,
			t,
		);
		if (step) {
			const { action, count, total, message } = step;
			const title = t(action);
			const value = total && count ? count / total : undefined;
			work.unshift({
				id: "properties",
				label: title,
				detail: message === title ? undefined : message,
				counter:
					value === undefined
						? undefined
						: value < 0.01
							? "<1%"
							: Math.floor(100 * value) + "%",
				immediate: true,
			});
		}
		for (const [active, key] of [
			[importing, "taskImport"],
			[moving, "taskMove"],
		] as const) {
			if (active) {
				work.unshift({
					id: key,
					label: t(key),
					board: true,
				});
			}
		}
		if (layout) {
			work.push({
				id: "layout",
				label: t(layout),
				board: true,
				issue: layout === "layoutCalculating" ? undefined : "error",
			});
		}
		// Keep the selected property operation visible through writes and undo.
		const rank = (job: Task) =>
			open && job.id === "properties"
				? -1
				: job.issue === "error"
					? 0
					: job.issue
						? 1
						: job.indexing
							? 3
							: job.id === "warm"
								? 4
								: 2;
		return work.sort((a, b) => rank(a) - rank(b));
	}
	/** A short layout pass must never move a running model's status. */
	function visibleTasks(work: Task[]) {
		const now = performance.now();
		const haveAi = work.some((job) => !job.board);
		aiStarted = haveAi ? (aiStarted ?? now) : undefined;
		const delay = open ? 500 : 2000;
		const showAi =
			aiStarted !== undefined &&
			(now - aiStarted >= delay ||
				work.some(
					(job) =>
						!job.board && (job.issue || (open && job.immediate)),
				));
		for (const id of boardStarts.keys()) {
			if (!work.some((job) => job.id === id)) {
				boardStarts.delete(id);
			}
		}
		let wait =
			!showAi && aiStarted !== undefined
				? delay - (now - aiStarted)
				: Infinity;
		const visible = work.filter((job) => {
			if (!job.board) {
				return showAi;
			}
			const start = boardStarts.get(job.id) ?? now;
			boardStarts.set(job.id, start);
			const remaining = 2000 - (now - start);
			if (job.issue || remaining <= 0) {
				return true;
			}
			wait = Math.min(wait, remaining);
			return false;
		});
		window.clearTimeout(timer);
		if (Number.isFinite(wait)) {
			timer = window.setTimeout(() => render(), Math.ceil(wait));
		}
		return visible;
	}
	/** An enabled model can still be waiting for its index, or used only for properties. */
	function showSummary(pending: Task | undefined) {
		let message: string;
		let ready = false;
		if (pending) {
			message = pending.title ?? pending.label;
		} else if (modelKeys.some((key) => catalog[key]?.switching)) {
			message = t("taskChecking");
		} else {
			const enabled = modelKeys.filter((key) =>
				enabledModel(catalog[key]),
			);
			const disabled = modelKeys.filter(
				(key) => catalog[key]?.phase === "disabled",
			);
			if (enabled.length) {
				ready = enabled.every(
					(key) =>
						searchRole(key, catalog[key], options, fullText)
							.index === "ready",
				);
				message = ready
					? t(
							enabled.length === 1
								? "taskModelReady"
								: "taskModelsReady",
						)
					: t(
							enabled.length === 1
								? "aiEnabled"
								: "taskModelsEnabled",
						);
			} else {
				message = disabled.length
					? t(
							disabled.length === 1
								? "aiDisabled"
								: "taskModelsDisabled",
						)
					: t("taskNoModels");
			}
		}
		idle.classList.toggle("is-ready", ready);
		setModelText(captionText, message);
		idle.title = message;
	}
	function render(reset = false) {
		if (signal.aborted) {
			return;
		}
		const work = collect();
		const warm = activity === "warm";
		const activeIndex = work.some(
			(job) => job.indexing && job.counter !== undefined,
		);
		const motion = activeIndex ? "index" : activity;
		pulse(
			motion,
			open,
			reset ||
				(motion === "idle" &&
					work.some((job) => job.issue && !job.board)),
		);
		setModelText(layoutText, layout ? t(layout) : "");
		const next = visibleTasks(work);
		const primary = next[0];
		const onBoard = !open || next.some((job) => job.board);
		const show = !!primary;
		const target = onBoard ? dock : slot;
		const focused = element.ownerDocument.activeElement;
		const ownsFocus = badge.contains(focused);
		updateActions(next, onBoard);
		if (
			ownsFocus &&
			(!show ||
				badge.parentElement !== target ||
				focused?.matches(":disabled,[hidden]"))
		) {
			(open ? currentTab() : toggle).focus({ preventScroll: true });
		}
		if (badge.parentElement !== target) {
			target.append(badge);
		}
		badge.hidden = !show;
		dock.hidden = !show || !onBoard;
		idle.hidden = show && !onBoard;
		if (!idle.hidden) {
			showSummary(work.find((job) => !job.board));
		}
		header.classList.toggle("has-task", idle.hidden);
		toggle.classList.toggle(
			"has-task-error",
			!open && next.some((job) => job.issue && !job.board),
		);
		toggle.classList.toggle(
			"has-task-activity",
			!open && (activeIndex || activity !== "idle"),
		);
		const description =
			work
				.filter((job) => !job.board)
				.map((job) => job.label)
				.join(" · ") || (warm ? t("aiWarmQuotes") : "");
		toggle.setAttribute("aria-description", description);
		toggle.title = description
			? t(open ? "aiClose" : "aiTitle") + " · " + description
			: t(open ? "aiClose" : "aiTitle");
		if (!primary) {
			setModelText(announcement, "");
			return;
		}
		const grouped = next.length > 1 && next.every((job) => job.indexing);
		const label = grouped
			? t("taskBothSearch")
			: (primary.title ?? primary.label);
		const extra = grouped ? 0 : next.length - 1;
		setModelText(text, label);
		setModelText(counter, grouped ? "" : (primary.counter ?? ""));
		counter.hidden = grouped || !primary.counter;
		setModelText(more, extra ? "+" + extra : "");
		more.hidden = !extra;
		if (extra) {
			more.setAttribute(
				"aria-label",
				t("taskCount", { count: next.length }),
			);
		}
		more.classList.toggle(
			"has-issue",
			next.some((job) => job !== primary && job.issue),
		);
		badge.dataset.issue = primary.issue ?? "";
		mark.hidden = !primary.issue;
		spinner.hidden = !!primary.issue;
		const summary = next
			.map((job) =>
				job.detail ? job.label + " · " + job.detail : job.label,
			)
			.join("\n");
		badge.title = summary;
		badge.setAttribute("aria-label", summary);
		setModelText(
			announcement,
			next
				.filter((job) => job.id !== "layout")
				.map((job) => job.announcement ?? job.label)
				.join(". "),
		);
	}

	const unsubscribe = ai?.subscribeActivity?.((value) => {
		activity = value;
		render();
	});
	signal.addEventListener(
		"abort",
		() => {
			unsubscribe?.();
			window.clearTimeout(timer);
		},
		{ once: true },
	);
	render();
	return {
		dock,
		open(value: boolean) {
			open = value;
			render();
		},
		clearActivity() {
			activity = "idle";
		},
		layout(value?: LayoutMessage) {
			if (layout !== value) {
				layout = value;
				render();
			}
		},
		transfer(this: void, copy: boolean, move: boolean) {
			importing = copy;
			moving = move;
			render();
		},
		properties(this: void, value?: PropertyStep) {
			step = value;
			render();
		},
		models(
			value: Catalog,
			settings: AiSearchPreferences,
			enabled: boolean,
			busy: boolean,
		) {
			const disabled = modelKeys.some(
				(key) =>
					enabledModel(catalog[key]) &&
					catalog[key]?.id !== value[key]?.id,
			);
			catalog = value;
			options = settings;
			fullText = enabled;
			locked = busy;
			render(
				disabled || !modelKeys.some((key) => enabledModel(value[key])),
			);
		},
	};
}
