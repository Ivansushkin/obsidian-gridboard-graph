import { defaultModels, modelKeys } from "../ai/features";
import { canCancelInstallation } from "../ai/installation";
import type { Messages, Translate } from "../i18n";
import { defaultAiSearch, type ChangeAiSearch } from "../settings/ai-search";
import {
	createPropertyRoles,
	createSearchRoles,
	enabledModel,
	setModelText,
} from "./ai-roles";
import { createTaskStatus, formatModelSize } from "./task-status";
import { createAiHelp } from "./ai-help";
import { createAiSettings } from "./ai-settings";
import { createProperties } from "./ai-properties";
import { createAiTabs, modelIcon, lockIcon } from "./ai-tabs";
import type { GraphDom } from "./dom";

import type { AiActions, AiActivity, AiState } from "../ai/manager";
import { MODEL_BUNDLES, type ModelKey } from "../ai/manifest";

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
	emblem: SVGSVGElement,
	signal: AbortSignal,
) {
	const small = trigger.querySelector<SVGSVGElement>(".gg-ai-brain")!;
	let icon = small;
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
			activity === "query" ? 700 : 2150,
		);
		cycle.onfinish = () => {
			cycle = undefined;
			play();
		};
	};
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
			cancel();
		},
		{ once: true },
	);
	return {
		syncDocument,
		update(
			this: void,
			next: AiActivity,
			open: boolean,
			immediate: boolean,
		) {
			const target = open ? emblem : small;
			if (icon !== target || immediate) {
				cancel();
				icon = target;
			}
			activity = next;
			play();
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
	overlay: HTMLElement,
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
	const large = aiIcon(dom, "emblem");
	emblem.append(large);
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
	let state: AiState = { phase: "initial" };
	const currentModels = () => state.catalog ?? { blink: state };
	let searchOptions = defaultAiSearch;
	let fullText = true;
	let rolesLocked = false;
	const hints = createAiHelp(dom, body, t, glyph, signal);
	const brain = bindBrain(trigger, large, signal);
	const tasks = createTaskStatus(
		dom,
		overlay,
		panel,
		t,
		signal,
		ai,
		brain.update,
		tabs.currentTab,
	);

	let searchEditable = !!changeAiSearch;
	const searchRoles = createSearchRoles(
		dom,
		tabs.search,
		t,
		glyph,
		signal,
		(model) => {
			search?.toggleModel(model);
		},
	);
	function renderRoles() {
		searchRoles(
			currentModels(),
			searchOptions,
			fullText,
			rolesLocked || !searchEditable,
		);
		tasks.models(currentModels(), searchOptions, fullText, rolesLocked);
	}
	const propertyList = createPropertyRoles(
		dom,
		tabs.properties,
		t,
		glyph,
		signal,
		ai,
	);
	let inSession = false;
	const propertyModel = dom.html("div", "gg-prop-model", tabs.properties);
	const propertyBadge = dom.html("span", "gg-ai-badge", propertyModel);
	propertyBadge.hidden = true;
	propertyBadge.append(glyph(modelIcon));
	const propertyName = dom.html("span", "", propertyBadge);
	const intro = dom.html("span", "gg-prop-intro", propertyModel);
	labels.set(intro, "aiPropIntro");
	const search = changeAiSearch
		? createAiSettings(
				tabs.search,
				t,
				changeAiSearch,
				hints.field,
				signal,
				(options, text, editable) => {
					searchOptions = options;
					fullText = text;
					searchEditable = editable;
					renderRoles();
				},
			)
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
		(active) => {
			if (active === inSession) {
				return;
			}
			inSession = active;
			propertyList.wrap.hidden = active;
			propertyBadge.hidden = !active;
			intro.hidden = active;
			renderPropertyControls();
		},
		tasks.properties,
	);
	labels.set(dom.html("p", "gg-ai-model-intro", tabs.models), "aiModelIntro");
	const privacy = dom.html("div", "gg-ai-privacy", tabs.models);
	privacy.append(glyph(lockIcon));
	labels.set(dom.html("p", "", privacy), "aiPrivacy");
	/** Protect the current binding, including a fallback that would be replaced on enable. */
	function protectedModel(key: ModelKey, enable = false) {
		return (
			inSession &&
			(key ===
				(ai?.models ?? defaultModels).properties.encoding.adapter ||
				(enable && key === ai?.preferredPropertiesModel))
		);
	}
	function renderPropertyControls() {
		const bound = ai?.models?.properties ?? defaultModels.properties;
		const models = state.catalog ?? { [bound.encoding.adapter]: state };
		propertyList.update(models, bound, rolesLocked || inSession);
		for (const { key, toggle, remove, pick, choice } of cards) {
			const enabling = stateOf(key).phase === "disabled";
			toggle.setAttribute(
				"aria-disabled",
				String(rolesLocked || protectedModel(key, enabling)),
			);
			remove.disabled = rolesLocked || protectedModel(key);
			pick.disabled = !ai || rolesLocked || protectedModel(key, true);
			choice.classList.toggle(
				"is-selectable",
				!pick.hidden && !pick.disabled,
			);
		}
		confirm.disabled = !!confirming && !canConfirm();
		const selected = selectedCards();
		install.disabled =
			!ai ||
			rolesLocked ||
			!selected.length ||
			selected.some(({ pick }) => pick.disabled);
	}
	const footer = dom.html("div", "gg-ai-footer", tabs.models);
	const caption = dom.html("div", "gg-ai-caption", footer);
	labels.set(dom.html("strong", "", caption), "aiModels");
	const count = dom.html("span", "gg-ai-count", caption);
	count.setAttribute("aria-live", "polite");
	let confirming: { key: ModelKey; id: string } | undefined;
	let busy = false;
	const stateOf = (key: ModelKey, current = state) =>
		current.catalog?.[key] ?? current;
	function canConfirm() {
		return (
			!!confirming &&
			!busy &&
			!protectedModel(confirming.key) &&
			stateOf(confirming.key).id === confirming.id
		);
	}
	// Keep card elements stable while progress or bindings change in another window.
	const cards = modelKeys.map((key) => {
		const { name, size: bytes, url } = MODEL_BUNDLES[key];
		const entry = dom.html("div", "gg-ai-entry", footer);
		entry.dataset.model = key;
		const prefix = element.id + "-" + key;
		const summary = dom.html("div", "gg-ai-summary", entry);
		const group = dom.html("div", "gg-ai-model", summary);
		const choice = dom.html("label", "gg-ai-choice", group);
		const pick = dom.html("input", "gg-ai-pick", choice);
		pick.type = "checkbox";
		pick.checked = key === "blink";

		const title = dom.html("span", "", choice);
		title.textContent = name;
		title.id = prefix + "-name";
		entry.setAttribute("role", "group");
		entry.setAttribute("aria-labelledby", title.id);
		const { button: help, name: helpName } = hints.question(
			group,
			"gg-ai-help",
			prefix + "-info",
		);
		const tip = dom.html("div", "gg-ai-tip", group);
		tip.id = prefix + "-info";
		help.setAttribute("aria-controls", tip.id);
		dom.html("strong", "", tip).textContent = name;
		labels.set(
			dom.html("p", "", tip),
			key === "bge" ? "aiBgeAbout" : "aiAbout",
		);
		const link = dom.html("a", "", tip);
		link.href = url;
		link.target = "_blank";
		link.rel = "noopener noreferrer";
		labels.set(dom.html("span", "", link), "aiLink");
		link.append(glyph("M14 4h6v6M20 4 10 14M10 5H5v15h14v-6"));
		const hideHelp = hints.bind(help, tip);
		const description = dom.html("p", "gg-ai-model-description", summary);
		description.id = prefix + "-model-description";
		labels.set(
			description,
			key === "bge" ? "aiBgeDescription" : "aiBlinkDescription",
		);
		const details = [description.id];
		if (key === "bge") {
			const caution = dom.html("p", "gg-ai-model-warning", summary);
			caution.id = prefix + "-model-warning";
			caution.append(
				glyph(
					"M10.3 4a2 2 0 0 1 3.4 0l8 14a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3zM12 9v4m0 4h.01",
				),
			);
			labels.set(dom.html("span", "", caution), "aiBgeWarning");
			details.push(caution.id);
		}
		pick.setAttribute("aria-describedby", details.join(" "));
		const size = dom.html("span", "gg-ai-size", summary);
		const meta = dom.html("div", "gg-ai-meta", entry);
		const status = dom.html("strong", "gg-ai-status", meta);
		status.setAttribute("role", "status");
		const warning = dom.html("div", "gg-ai-warning", entry);
		labels.set(dom.html("strong", "", warning), "aiRemove");
		labels.set(dom.html("p", "", warning), "aiRemoveDescription");
		const controls = dom.html("div", "gg-ai-actions gg-ai-manage", meta);
		const toggle = button(
			controls,
			"gg-ai-model-toggle",
			"M12 2v10M6 5a9 9 0 1 0 12 0",
		);
		const toggleLabel = dom.html("span", "", toggle);
		const remove = button(
			controls,
			"gg-ai-remove",
			"M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15M10 10v7m4-7v7",
		);
		labels.set(dom.html("span", "", remove), "deleteGraphItem");

		pick.addEventListener("change", () => render(), { signal });
		toggle.addEventListener(
			"click",
			() => {
				if (
					toggle.getAttribute("aria-disabled") !== "true" &&
					!toggle.hidden
				) {
					ai?.setEnabled(stateOf(key).phase === "disabled", key);
				}
			},
			{ signal },
		);
		remove.addEventListener(
			"click",
			() => {
				const { id } = stateOf(key);
				if (!id || remove.hidden || remove.disabled) {
					return;
				}
				confirming = { key, id };
				render();
				cancel.focus();
			},
			{ signal },
		);
		function renderCard(available: boolean) {
			const { phase, id, switching } = stateOf(key);
			entry.hidden = !available;
			entry.dataset.state = phase;
			const canPick = phase === "initial" || phase === "damaged";
			const enabled = phase === "enabled";
			const disabled = phase === "disabled";
			const warningOpen = confirming?.key === key;
			pick.hidden = !available || !canPick;
			entry.classList.toggle("is-picked", !pick.hidden && pick.checked);
			help.hidden = !available || !!confirming || phase === "removing";
			if (help.hidden) {
				hideHelp();
			}
			warning.hidden = !warningOpen;
			status.hidden =
				(!enabled && !disabled && phase !== "damaged") || warningOpen;
			entry.setAttribute("aria-busy", String(!!switching));
			setModelText(
				status,
				status.hidden
					? ""
					: t(
							enabled
								? "aiEnabled"
								: disabled
									? "aiDisabled"
									: "aiDamaged",
						),
			);
			setModelText(helpName, t("aiHelp", { model: name }));
			pick.setAttribute("aria-label", t("aiModel", { model: name }));
			setModelText(size, formatModelSize(bytes, t));
			remove.hidden =
				!available ||
				!id ||
				(!canPick && !enabled && !disabled) ||
				warningOpen;
			toggle.hidden =
				!available || (!enabled && !disabled) || warningOpen;
			toggle.classList.toggle("gg-ai-disable", enabled);
			toggle.classList.toggle("gg-ai-primary", disabled);
			setModelText(toggleLabel, t(disabled ? "aiEnable" : "aiDisable"));
			controls.hidden = remove.hidden && toggle.hidden;
			meta.hidden = status.hidden && controls.hidden;
		}
		return {
			key,
			entry,
			choice,
			pick,
			toggle,
			remove,
			tip,
			help,
			warning,
			bytes,
			renderCard,
		};
	});
	const actions = dom.html("div", "gg-ai-actions", footer);
	const action = (key: keyof Messages, cls: string) => {
		const el = button(actions, cls);
		labels.set(dom.html("span", "", el), key);
		return el;
	};
	const install = button(
		actions,
		"gg-ai-primary gg-ai-install",
		"M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4",
	);
	const installLabel = dom.html("span", "", install);
	const cancel = action("cancelFolderAction", "gg-ai-cancel");
	const confirm = action("deleteGraphItem", "gg-ai-danger");
	const notice = dom.html("p", "gg-ai-notice", footer);
	notice.setAttribute("role", "status");
	const selectedCards = () =>
		cards.filter(({ pick }) => !pick.hidden && pick.checked);
	function render() {
		const { phase, catalog } = state;
		const bindings = ai?.models ?? defaultModels;
		const shown = cards.filter(
			({ key }) => catalog || !ai || key === "blink",
		);
		const states = shown.map(({ key }) => stateOf(key));
		const installed = states.some(
			({ phase }) => phase === "enabled" || phase === "disabled",
		);
		busy = states.some(
			({ phase, switching }) =>
				switching ||
				!["initial", "enabled", "disabled", "damaged"].includes(phase),
		);
		const warning = cards.find(
			({ key }) => key === confirming?.key,
		)?.warning;
		trigger.dataset.state = element.dataset.state = phase;
		trigger.classList.toggle(
			"is-uninstalled",
			!!ai &&
				states.every(
					({ phase, error }) =>
						phase === "initial" && error !== "aiStorage",
				),
		);
		tabs.installed(installed);
		rolesLocked =
			busy ||
			!!warning ||
			!!state.switching ||
			!!state.assigningProperties;
		renderRoles();
		search?.setModels(currentModels());
		const propertyState = stateOf(bindings.properties.encoding.adapter);
		const enabled = enabledModel(propertyState);
		properties.setModelEnabled(
			enabled,
			propertyState.id,
			state.assigningProperties,
		);
		propertyModel.hidden = !enabled;
		setModelText(propertyName, bindings.properties.name);
		for (const card of cards) {
			card.renderCard(shown.includes(card));
		}
		renderPropertyControls();
		if (warning && actions.parentElement !== warning) {
			warning.append(actions);
		} else if (!warning && actions.parentElement !== footer) {
			footer.insertBefore(actions, notice);
		}
		const available = cards.filter(({ pick }) => !pick.hidden);
		const selected = selectedCards();
		const bytes = selected.reduce((sum, item) => sum + item.bytes, 0);
		count.hidden = available.length === 0 || !!warning;
		setModelText(
			count,
			t("aiSelected", {
				count: selected.length,
				total: available.length,
			}),
		);
		install.hidden = !available.length || busy || !!warning;
		const repair = selected.some(
			({ key }) => stateOf(key).phase === "damaged",
		);
		const failed = selected.some(({ key }) => stateOf(key).error);
		const label = t(
			repair ? "aiReinstall" : failed ? "aiRetry" : "aiInstall",
		);
		setModelText(
			installLabel,
			bytes ? label + " · " + formatModelSize(bytes, t) : label,
		);
		cancel.hidden = !warning && !states.some(canCancelInstallation);
		confirm.hidden = !warning;
		setModelText(
			notice,
			ai?.preview ? t("aiPreview") : !ai ? t("aiUnavailable") : "",
		);
		notice.hidden = !!warning || !notice.textContent;
		actions.hidden = install.hidden && cancel.hidden && confirm.hidden;
	}
	const localize = () => {
		for (const [el, key] of labels) {
			el.textContent = t(key);
		}
		tabs.localize();
		properties.localize();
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
		const card = cards.find(({ key }) => key === confirming?.key);
		reset();
		card?.remove.focus({ preventScroll: true });
	};
	element.addEventListener(
		"keydown",
		(event) => {
			if (event.key !== "Escape" || event.isComposing || event.repeat) {
				return;
			}
			cards
				.find(({ tip }) => !tip.hidden)
				?.help.focus({ preventScroll: true });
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
	if (ai) {
		const unsubscribe = ai.subscribe((next) => {
			if (
				!next.catalog &&
				(next.phase !== "enabled" ||
					next.index === "failed" ||
					(state.id && next.id !== state.id))
			) {
				tasks.clearActivity();
			}
			const focused = element.ownerDocument.activeElement;
			if (confirming) {
				const current = stateOf(confirming.key, next);
				if (
					current.id !== confirming.id ||
					current.switching ||
					current.phase === "removing"
				) {
					confirming = undefined;
				}
			}
			for (const { key, pick } of cards) {
				const previous = stateOf(key);
				const current = stateOf(key, next);
				if (
					current.phase === "initial" &&
					["removing", "enabled", "disabled", "damaged"].includes(
						previous.phase,
					) &&
					!current.error
				) {
					pick.checked = false;
				}
			}
			state = next;
			render();
			if (
				!element.hidden &&
				focused &&
				footer.contains(focused) &&
				focused.closest("[hidden]")
			) {
				const source = cards.find(({ entry }) =>
					entry.contains(focused),
				);
				const target = [
					cancel,
					...(source ? [source.toggle, source.pick] : []),
					install,
					...cards.flatMap(({ toggle, pick, remove }) => [
						toggle,
						pick,
						remove,
					]),
				].find((item) => !item.disabled && !item.closest("[hidden]"));
				(target ?? tabs.currentTab()).focus({ preventScroll: true });
			}
		});
		signal.addEventListener("abort", unsubscribe, { once: true });
		install.addEventListener(
			"click",
			() => {
				if (!install.disabled && !install.hidden) {
					ai.install(selectedCards().map(({ key }) => key));
				}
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
				if (confirming && canConfirm()) {
					const { id, key } = confirming;
					confirming = undefined;
					render();
					cards
						.find((card) => card.key === key)
						?.remove.focus({ preventScroll: true });
					ai.remove(id);
				}
			},
			{ signal },
		);
	}
	let release: (() => void) | void;
	// Dismiss transient UI only. The board owns the property session.
	const hide = () => {
		release?.();
		release = undefined;
		reset();
	};
	signal.addEventListener("abort", hide, { once: true });
	return {
		search,
		currentTab: tabs.currentTab,
		syncDocument: brain.syncDocument,
		tasks,
		localize,
		hide,
		refresh: () => {
			release ??= ai?.refresh();
			const resume =
				inSession ||
				properties.hasFeedback() ||
				state.assigningProperties;
			tabs.open(resume ? "properties" : busy ? "models" : "search");
		},
	};
}
