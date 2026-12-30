import { defaultModels, type AiFeature } from "../ai/features";
import type { Messages, Translate } from "../i18n";
import type { ChangeAiSearch } from "../settings/ai-search";
import { createAiHelp } from "./ai-help";
import { createAiSettings } from "./ai-settings";
import { createProperties } from "./ai-properties";
import {
	createAiTabs,
	modelIcon,
	propertiesIcon,
	searchIcon,
	lockIcon,
} from "./ai-tabs";
import type { GraphDom } from "./dom";

import type { AiActions, AiActivity, AiState } from "../ai/manager";
import { MODEL, MODEL_URL, MODEL_SIZE } from "../ai/manifest";

/** Keep the smaller toolbar icon legible by omitting the two inner folds. */
export function aiIcon(dom: GraphDom, target: "button" | "emblem") {
	const mini = target === "button";
	const icon = dom.strokeIcon(mini ? 1.95 : 1.75);
	if (mini) {
		icon.classList.add("gg-ai-brain");
	}
	const folds = "M3.4 12.3Q6.6 12.4 7 9.45M20.6 12.3Q17.4 12.2 17 15.15";
	icon.append(
		dom.vector("path", {
			d: "M12 5.85C12 1.05 5.45 1.05 5.4 6.05 2 6.6 1.2 10.1 3.4 12.3 1.1 14.9 2.5 18.6 5.8 18.7 6.8 23.2 12 22.25 12 18.65V5.85C12 1.05 18.55 1.05 18.6 6.05 22 6.6 22.8 10.1 20.6 12.3 22.9 14.9 21.5 18.6 18.2 18.7 17.2 23.2 12 22.25 12 18.65",
		}),
		dom.vector("path", {
			d: mini
				? folds
				: folds + "M12 16Q11 14 8.95 14.25M12 8.35Q13 10.35 15.05 10.1",
			"stroke-width": mini ? "1.95" : "1.7",
		}),
	);
	return icon;
}

/** Finish a short request's breath and coalesce adjacent batches without restarting mid-cycle. */
function bindBrain(
	trigger: HTMLButtonElement,
	ai: AiActions,
	signal: AbortSignal,
) {
	const icon = trigger.querySelector<SVGSVGElement>(".gg-ai-brain")!;
	let motion: MediaQueryList | undefined;
	let activity: AiActivity = "idle";
	let cycle: Animation | undefined;
	const cancel = () => {
		if (cycle) {
			cycle.onfinish = null;
			cycle.cancel();
			cycle = undefined;
		}
	};
	const play = () => {
		if (!motion?.matches) {
			cancel();
			return;
		}
		if (cycle || activity === "idle") {
			return;
		}
		cycle = icon.animate(
			[
				{ transform: "scale(1)", easing: "ease-in-out" },
				{ transform: "scale(1.11)", easing: "ease-in-out" },
				{ transform: "scale(1)" },
			],
			activity === "index" ? 2150 : 700,
		);
		cycle.onfinish = () => {
			cycle = undefined;
			play();
		};
	};
	const unsubscribe = ai.subscribeActivity?.((next) => {
		activity = next;
		play();
	});
	const syncDocument = () => {
		cancel();
		motion?.removeEventListener("change", play);
		motion = trigger.ownerDocument.defaultView?.matchMedia(
			"(prefers-reduced-motion: no-preference)",
		);
		motion?.addEventListener("change", play, { signal });
		play();
	};
	signal.addEventListener(
		"abort",
		() => {
			unsubscribe?.();
			cancel();
		},
		{ once: true },
	);
	return {
		syncDocument,
		stop() {
			activity = "idle";
			cancel();
		},
	};
}

function constellation(dom: GraphDom) {
	const svg = dom.strokeIcon(1, {
		class: "gg-ai-sky",
		viewBox: "0 0 154 101",
	});
	svg.append(
		dom.vector("path", {
			opacity: ".36",
			d: "M6 68 48 45 90 60 136 45 161 61M48 45 71 12 90 60 123 82 136 45M71 12 115 -7M32 -8 48 45 61 84M90 60 110 26",
		}),
	);
	for (const [x, y, r, opacity] of [
		[48, 45, 3, 0.8],
		[71, 12, 2, 1],
		[123, 82, 2.4, 0.5],
		[136, 45, 2.7, 0.7],
		[6, 68, 1.8, 0.5],
		[61, 84, 1.8, 0.4],
		[110, 26, 2, 0.6],
		[90, 60, 13, 0.11],
		[90, 60, 7, 0.24],
		[90, 60, 3.5, 1],
	]) {
		svg.append(
			dom.vector("circle", {
				cx: String(x),
				cy: String(y),
				r: String(r),
				opacity: String(opacity),
				fill: "currentColor",
				stroke: "none",
			}),
		);
	}
	return svg;
}

/** Render the search-anchored panel. GraphPanels owns focus and visibility. */
export function createAiPanel(
	dom: GraphDom,
	panel: {
		element: HTMLElement;
		body: HTMLElement;
		toggle: HTMLButtonElement;
		heading: HTMLElement;
	},
	t: Translate,
	signal: AbortSignal,
	ai?: AiActions,
	changeAiSearch?: ChangeAiSearch,
	finishSession: () => void = () => {},
) {
	const { element, body, heading, toggle: trigger } = panel;
	body.tabIndex = -1;
	body.setAttribute("aria-labelledby", heading.id);
	const header = heading.parentElement!;
	const emblem = dom.html("div", "gg-ai-emblem", header);
	emblem.append(aiIcon(dom, "emblem"));
	header.prepend(emblem, constellation(dom));
	const labels = new Map<HTMLElement, keyof Messages>();

	const glyph = (path: string) => {
		const icon = dom.strokeIcon(1.8);
		icon.append(dom.vector("path", { d: path }));
		return icon;
	};
	const button = (parent: HTMLElement, cls: string, path?: string) => {
		const el = dom.html("button", "gg-button " + cls, parent);
		el.type = "button";
		if (path) {
			el.append(glyph(path));
		}
		return el;
	};
	const tabs = createAiTabs(dom, body, heading, t, signal, () => reset());
	const badges = new Map<HTMLElement, AiFeature>();
	function modelBadge(parent: HTMLElement, feature: AiFeature) {
		const badge = dom.html("span", "gg-ai-badge", parent);
		badge.append(glyph(modelIcon));
		badges.set(dom.html("span", "", badge), feature);
	}
	modelBadge(tabs.search, "search");
	const propertyModel = dom.html("div", "gg-prop-model", tabs.properties);
	modelBadge(propertyModel, "properties");
	const betaHelp = dom.html("div", "gg-prop-help", propertyModel);
	const beta = button(betaHelp, "gg-prop-beta");
	beta.textContent = "Beta";
	const betaTip = dom.html("div", "gg-prop-tip", betaHelp);
	betaTip.id = tabs.properties.id + "-beta";
	betaTip.setAttribute("role", "tooltip");
	beta.setAttribute("aria-describedby", betaTip.id);
	labels.set(betaTip, "aiPropBeta");
	const hints = createAiHelp(dom, body, t, glyph, signal);
	hints.bind(beta, betaTip);
	const search = changeAiSearch
		? createAiSettings(tabs.search, t, changeAiSearch, hints.field)
		: undefined;
	const properties = createProperties(
		dom,
		tabs.properties,
		t,
		glyph,
		hints.field,
		signal,
		ai,
		finishSession,
		(locked) => {
			const close =
				header.querySelector<HTMLButtonElement>(".gg-panel-close");
			if (close) {
				close.disabled = locked;
			}
		},
	);
	const privacy = dom.html("div", "gg-ai-privacy", tabs.models);
	privacy.append(glyph(lockIcon));
	labels.set(dom.html("p", "", privacy), "aiPrivacy");
	const features = dom.html("div", "gg-ai-features", tabs.models);
	labels.set(dom.html("strong", "", features), "aiFeatures");
	function feature(
		title: keyof Messages,
		description: keyof Messages,
		icon: string,
	) {
		const row = dom.html("div", "gg-ai-feature", features);
		dom.html("div", "gg-ai-icon", row).append(glyph(icon));
		const copy = dom.html("div", "gg-ai-copy", row);
		const line = dom.html("div", "gg-ai-feature-title", copy);
		labels.set(dom.html("strong", "", line), title);
		modelBadge(line, title === "aiSearch" ? "search" : "properties");
		labels.set(dom.html("p", "", copy), description);
	}
	feature("aiSearch", "aiSearchDescription", searchIcon);
	feature("aiNoteProperties", "aiPropertiesDescription", propertiesIcon);

	const footer = dom.html("div", "gg-ai-footer", tabs.models);
	const caption = dom.html("div", "gg-ai-caption", footer);
	const listTitle = dom.html("strong", "", caption);
	const count = dom.html("span", "gg-ai-count", caption);
	count.setAttribute("aria-live", "polite");
	const entry = dom.html("div", "gg-ai-entry", footer);
	const summary = dom.html("div", "gg-ai-summary", entry);
	const group = dom.html("div", "gg-ai-model", summary);
	const choice = dom.html("label", "gg-ai-choice", group);
	const pick = dom.html("input", "gg-ai-pick", choice);
	pick.type = "checkbox";
	pick.checked = true;
	pick.disabled = !ai;
	choice.append(MODEL);
	const { button: help, name: helpName } = hints.question(
		group,
		"gg-ai-help",
		element.id + "-info",
	);
	const tip = dom.html("div", "gg-ai-tip", group);
	tip.id = element.id + "-info";
	help.setAttribute("aria-controls", tip.id);
	dom.html("strong", "", tip).textContent = MODEL;
	labels.set(dom.html("p", "", tip), "aiAbout");
	const link = dom.html("a", "", tip);
	link.href = MODEL_URL;
	link.target = "_blank";
	link.rel = "noopener noreferrer";
	labels.set(dom.html("span", "", link), "aiLink");
	link.append(glyph("M14 4h6v6M20 4 10 14M10 5H5v15h14v-6"));
	const hideHelp = hints.bind(help, tip);
	const size = dom.html("span", "gg-ai-size", summary);
	const meta = dom.html("div", "gg-ai-meta", entry);
	const status = dom.html("strong", "gg-ai-status", meta);
	status.setAttribute("role", "status");
	const progress = dom.html("progress", "gg-ai-progress", entry);
	progress.max = 100;
	const warning = dom.html("div", "gg-ai-warning", entry);
	labels.set(dom.html("strong", "", warning), "aiRemove");
	labels.set(dom.html("p", "", warning), "aiRemoveDescription");
	const controls = dom.html("div", "gg-ai-actions gg-ai-manage", meta);
	const actions = dom.html("div", "gg-ai-actions", footer);
	const action = (key: keyof Messages, cls: string) => {
		const el = button(actions, cls);
		labels.set(dom.html("span", "", el), key);
		return el;
	};
	const install = button(
		actions,
		"gg-ai-primary",
		"M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4",
	);
	const installLabel = dom.html("span", "", install);
	const toggle = button(
		controls,
		"gg-ai-disable",
		"M12 2v10M6 5a9 9 0 1 0 12 0",
	);
	const toggleLabel = dom.html("span", "", toggle);
	const remove = button(
		controls,
		"gg-ai-remove",
		"M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15M10 10v7m4-7v7",
	);
	labels.set(dom.html("span", "", remove), "deleteGraphItem");

	const cancel = action("cancelFolderAction", "gg-ai-cancel");
	const confirm = action("deleteGraphItem", "gg-ai-danger");
	const notice = dom.html("p", "gg-ai-notice", footer);
	notice.setAttribute("role", "status");
	const problem = dom.html("p", "gg-ai-notice gg-ai-error", footer);
	problem.setAttribute("role", "alert");
	const retry = action("aiRetry", "gg-ai-secondary");
	retry.addEventListener("click", () => ai?.retrySearch?.(), { signal });

	let state: AiState = { phase: "initial" };
	let confirming: string | undefined;
	const formatSize = (bytes: number) => {
		const value = (bytes / 1e6).toFixed(2).replace(".", t("aiDecimal"));
		return t("aiSize", { value });
	};
	const choices = [{ pick, bytes: MODEL_SIZE }];
	const updateSelection = () => {
		const available = choices.filter((item) => !item.pick.hidden);
		const selected = available.filter((item) => item.pick.checked);
		const bytes = selected.reduce((sum, item) => sum + item.bytes, 0);
		count.hidden = available.length === 0;
		count.textContent = t("aiSelected", {
			count: selected.length,
			total: available.length,
		});
		const repair = state.phase === "damaged";
		install.disabled = !ai || (!repair && !selected.length);
		const label = t(
			repair ? "aiReinstall" : state.error ? "aiRetry" : "aiInstall",
		);
		installLabel.textContent = bytes
			? label + " · " + formatSize(bytes)
			: label;
	};
	const render = () => {
		const {
			phase,
			id,
			received = 0,
			error,
			remote,
			switching = false,
		} = state;
		const initial = phase === "initial";
		const damaged = phase === "damaged";
		const enabled = phase === "enabled";
		const disabled = phase === "disabled";
		const downloading = phase === "installing";
		const busy = !initial && !damaged && !enabled && !disabled;
		const warningOpen = !!confirming;
		trigger.dataset.state = element.dataset.state = phase;
		trigger.classList.toggle(
			"is-uninstalled",
			!!ai && initial && error !== "aiStorage",
		);
		if (!enabled && !disabled) {
			hints.close();
		}
		tabs.installed(enabled || disabled);
		search?.setModelEnabled(enabled);
		for (const [badge, feature] of badges) {
			const name = (ai?.models ?? defaultModels)[feature].name;
			if (badge.textContent !== name) {
				badge.textContent = name;
			}
		}
		properties.setModelEnabled(enabled, id);
		pick.hidden = !initial;
		help.hidden = busy || warningOpen;
		if (help.hidden) {
			hideHelp();
		}
		listTitle.textContent = t(
			initial
				? "aiAvailable"
				: enabled || disabled
					? "aiInstalled"
					: "aiModels",
		);
		if (initial || damaged) {
			updateSelection();
		} else {
			count.hidden = true;
		}
		warning.hidden = !warningOpen;
		status.hidden = initial || warningOpen;
		const names = {
			initial: "aiInstall",
			installing: "aiInstalling",
			saving: "aiSaving",
			verifying: "aiVerifying",
			enabled: "aiEnabled",
			disabled: "aiDisabled",
			damaged: "aiDamaged",
			reading: "aiReading",
			removing: "aiRemoving",
		} as const;
		const index = state.index;
		retry.hidden = !enabled || index !== "failed" || warningOpen;
		notice.textContent = ai?.preview
			? t("aiPreview")
			: !ai
				? t("aiUnavailable")
				: enabled && index === "off"
					? t("aiNeedText")
					: enabled && index === "partial"
						? t("searchIncomplete")
						: enabled && index === "failed"
							? t("aiIndexError")
							: enabled && typeof index === "object"
								? t("aiIndexing", index)
								: "";
		notice.hidden = warningOpen || !notice.textContent;
		status.textContent = initial
			? ""
			: switching
				? t("aiSaving")
				: enabled && index === "ready"
					? t("aiReady")
					: t(names[phase]);
		pick.setAttribute("aria-label", t("aiModel", { model: MODEL }));
		const total = formatSize(MODEL_SIZE);
		size.textContent =
			downloading && received > 0
				? formatSize(received) +
					" / " +
					total +
					" · " +
					Math.floor((received * 100) / MODEL_SIZE) +
					"%"
				: total;
		progress.hidden = !downloading;
		if (received) {
			progress.value = (received * 100) / MODEL_SIZE;
		} else {
			progress.removeAttribute("value");
		}
		install.hidden = (!initial && !damaged) || warningOpen;
		remove.hidden = !id || busy || warningOpen;
		remove.disabled = switching;
		toggle.hidden = (!enabled && !disabled) || warningOpen;
		toggle.setAttribute("aria-disabled", String(switching));
		toggle.classList.toggle("gg-ai-disable", enabled);
		toggle.classList.toggle("gg-ai-primary", disabled);
		toggleLabel.textContent = t(disabled ? "aiEnable" : "aiDisable");
		cancel.hidden =
			!warningOpen && (remote || (!downloading && phase !== "verifying"));
		confirm.hidden = !warningOpen;
		controls.hidden = remove.hidden && toggle.hidden;
		meta.hidden = status.hidden && controls.hidden;
		actions.hidden =
			install.hidden && cancel.hidden && confirm.hidden && retry.hidden;
		problem.hidden = !error || warningOpen;
		problem.textContent = error ? t(error) : "";
	};
	const localize = () => {
		for (const [el, key] of labels) {
			el.textContent = t(key);
		}
		tabs.localize();
		properties.localize();
		helpName.textContent = t("aiHelp", { model: MODEL });
		progress.setAttribute("aria-label", t("aiInstalling"));
		render();
	};
	const reset = () => {
		hints.close();
		if (confirming) {
			confirming = undefined;
			render();
		}
	};
	const closeWarning = () => {
		reset();
		remove.focus({ preventScroll: true });
	};
	element.addEventListener(
		"keydown",
		(event) => {
			if (event.key !== "Escape" || event.isComposing || event.repeat) {
				return;
			}
			if (!tip.hidden) {
				help.focus({ preventScroll: true });
			}
			if (!hints.close()) {
				if (!confirming) {
					return;
				}
				closeWarning();
			}
			event.preventDefault();
			event.stopPropagation();
		},
		{ signal },
	);

	for (const item of choices) {
		item.pick.addEventListener("change", updateSelection, { signal });
	}
	const brain = ai?.subscribeActivity
		? bindBrain(trigger, ai, signal)
		: undefined;
	if (ai) {
		const unsubscribe = ai.subscribe((next) => {
			if (
				next.phase !== "enabled" ||
				next.index === "failed" ||
				(state.id && next.id !== state.id)
			) {
				brain?.stop();
			}
			const focused = element.ownerDocument.activeElement;
			if (
				next.id !== confirming ||
				next.switching ||
				next.phase === "removing"
			) {
				confirming = undefined;
			}
			if (
				next.phase === "initial" &&
				(state.phase === "removing" ||
					state.phase === "enabled" ||
					state.phase === "disabled") &&
				!next.error
			) {
				pick.checked = false;
			}
			state = next;
			render();
			if (
				!element.hidden &&
				focused &&
				footer.contains(focused) &&
				focused.closest("[hidden]")
			) {
				const target = [
					cancel,
					toggle,
					pick,
					install,
					remove,
					retry,
				].find((item) => !item.disabled && !item.closest("[hidden]"));
				(target ?? tabs.currentTab()).focus({ preventScroll: true });
			}
		});
		signal.addEventListener("abort", unsubscribe, { once: true });
		install.addEventListener(
			"click",
			() => {
				if (!install.disabled && !install.hidden) {
					ai.install();
				}
			},
			{ signal },
		);
		toggle.addEventListener(
			"click",
			() => {
				if (!state.switching) {
					ai.setEnabled(state.phase === "disabled");
				}
			},
			{ signal },
		);
		remove.addEventListener(
			"click",
			() => {
				confirming = state.id;
				render();
				cancel.focus();
			},
			{ signal },
		);
		cancel.addEventListener(
			"click",
			() => {
				if (confirming) {
					closeWarning();
				} else {
					ai.cancel();
				}
			},
			{ signal },
		);
		confirm.addEventListener(
			"click",
			() => {
				if (confirming) {
					const id = confirming;
					confirming = undefined;
					render();
					ai.remove(id);
				}
			},
			{ signal },
		);
	}
	let release: (() => void) | void;
	const close = () => {
		release?.();
		release = undefined;
		properties.reset();
		reset();
	};
	signal.addEventListener("abort", close, { once: true });
	return {
		search,
		currentTab: tabs.currentTab,
		syncDocument: brain?.syncDocument,
		localize,
		reset: close,
		locked: properties.locked,
		refresh: () => {
			release ??= ai?.refresh();
			tabs.open();
		},
	};
}
