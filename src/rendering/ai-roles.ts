import { modelKeys, type FeatureModel } from "../ai/features";
import type { AiActions, AiState } from "../ai/manager";
import { MODEL_BUNDLES, type ModelKey } from "../ai/manifest";
import type { Translate } from "../i18n";
import { usesModel, type AiSearchPreferences } from "../settings/ai-search";
import type { GraphDom } from "./dom";

const propertyLabels = {
	enabled: "aiPropChosen",
	available: "aiPropChoose",
	disabled: "aiRoleDisabled",
} as const;

const stateLabels = {
	enabled: "aiRoleEnabled",
	disabled: "aiRoleDisabled",
	off: "aiSearchOff",
} as const;

/** Update only changed text, especially in live regions shared with progress updates. */
export function setModelText(element: HTMLElement, value: string) {
	if (element.textContent !== value) {
		element.textContent = value;
	}
}

function createModelRow<T extends HTMLElement>(
	dom: GraphDom,
	role: T,
	model: ModelKey,
	glyph: (path: string) => SVGSVGElement,
) {
	role.dataset.model = model;
	role.append(
		glyph(
			model === "blink"
				? "M13 2 3 14h8l-1 8 11-13h-9z"
				: "M11 3c1 6 3 8 9 9-6 1-8 3-9 9-1-6-3-8-9-9 6-1 8-3 9-9Zm8-2v6m-3-3h6",
		),
	);
	const label = dom.html("b", "", role);
	label.textContent = model === "blink" ? "Blink" : "BGE";
	const description = dom.html("span", "gg-ai-role-description", role);
	const state = dom.html("span", "gg-ai-state", role);
	return { role, model, label, description, state };
}

export function enabledModel(item: AiState | undefined) {
	return item?.phase === "enabled" && !!item.id;
}

/** Report active search indexes separately from the available settings. */
export function searchRole(
	model: ModelKey,
	item: AiState | undefined,
	options: AiSearchPreferences,
	fullText: boolean,
) {
	if (!item || !enabledModel(item)) {
		return {
			mode: "disabled",
			index: undefined,
			configured: false,
		} as const;
	}
	const configured = fullText && usesModel(options, model);
	const index = configured ? item.index : "off";
	const mode =
		index === "off" ||
		index === "failed" ||
		(index === "partial" && !(model === "bge" && item.coverage?.done))
			? "off"
			: "enabled";
	return { mode, index, configured } as const;
}

/** Show the confirmed assignment until the settings store accepts a new choice. */
export function createPropertyRoles(
	dom: GraphDom,
	parent: HTMLElement,
	t: Translate,
	glyph: (path: string) => SVGSVGElement,
	signal: AbortSignal,
	ai: AiActions | undefined,
) {
	const wrap = dom.html("div", "gg-ai-role-summary", parent);
	const select = dom.html("select", "gg-ai-roles gg-ai-property-roles", wrap);
	const summary = dom.html("button", "", select);
	summary.type = "button";
	const richOptions = CSS.supports("appearance", "base-select");
	const parts = modelKeys.map((model) => {
		const role = dom.html("span", "gg-ai-role", summary);
		const current = createModelRow(dom, role, model, glyph);
		const option = dom.html("option", "gg-ai-role", select);
		option.value = model;
		const choice = createModelRow(dom, option, model, glyph);
		return { model, current, choice };
	});
	let confirmed: ModelKey | undefined;
	select.addEventListener(
		"change",
		() => {
			const model = parts.find(
				({ choice }) => choice.role.selected && !choice.role.disabled,
			)?.model;
			select.value = confirmed ?? "";
			if (!select.disabled && model && model !== confirmed) {
				ai?.assignModel?.("properties", model);
			}
		},
		{ signal },
	);
	select.addEventListener(
		"keydown",
		(event) => {
			if (event.key === "Escape" && event.target !== select) {
				// Let the native picker close without dismissing the AI panel.
				event.stopPropagation();
			}
		},
		{ signal },
	);
	const note = dom.html("p", "", wrap);
	return {
		wrap,
		update(
			models: Partial<Record<ModelKey, AiState>>,
			bound: FeatureModel,
			locked: boolean,
		) {
			select.setAttribute("aria-label", t("aiNoteProperties"));
			select.setAttribute(
				"aria-description",
				t("aiPropertiesDescription"),
			);
			const enabled = modelKeys.filter((key) =>
				enabledModel(models[key]),
			);
			confirmed = enabled.includes(bound.encoding.adapter)
				? bound.encoding.adapter
				: undefined;
			for (const { model, current, choice } of parts) {
				const selected = model === confirmed;
				const caption = t(
					model === "blink" ? "aiPropFast" : "aiPropContext",
				);
				const mode = selected
					? "enabled"
					: enabled.includes(model)
						? "available"
						: "disabled";
				const status = t(propertyLabels[mode]);
				current.role.hidden = !selected;
				current.role.title = selected
					? bound.name
					: MODEL_BUNDLES[model].name;
				current.role.dataset.state = mode;
				setModelText(current.description, caption);
				setModelText(current.state, status);
				const option = choice.role;
				option.disabled = mode === "disabled";
				option.hidden =
					option.disabled && models[model]?.phase !== "disabled";
				option.dataset.state = mode;
				option.setAttribute("aria-label", current.role.title);
				option.setAttribute(
					"aria-description",
					caption + " · " + status,
				);
				setModelText(choice.description, caption);
				setModelText(choice.state, status);
				if (!richOptions) {
					option.label = choice.label.textContent + " · " + caption;
				}
			}
			select.disabled = locked || !ai?.assignModel || enabled.length < 2;
			if (select.value !== (confirmed ?? "")) {
				select.value = confirmed ?? "";
			}
			select.hidden = !confirmed;
			note.hidden = !!confirmed;
			setModelText(note, t("aiNoModels"));
		},
	};
}

/** Toggle search preferences without disabling an installation used for properties. */
export function createSearchRoles(
	dom: GraphDom,
	parent: HTMLElement,
	t: Translate,
	glyph: (path: string) => SVGSVGElement,
	signal: AbortSignal,
	toggle: (model: ModelKey) => void,
) {
	const wrap = dom.html("div", "gg-ai-role-summary", parent);
	const list = dom.html("div", "gg-ai-roles gg-ai-search-roles", wrap);
	list.setAttribute("role", "group");
	const parts = modelKeys.map((model) => {
		const role = dom.html("button", "gg-ai-role", list);
		role.type = "button";
		role.addEventListener(
			"click",
			() => {
				if (!role.disabled && !role.hidden) {
					toggle(model);
				}
			},
			{ signal },
		);
		return createModelRow(dom, role, model, glyph);
	});
	const note = dom.html("p", "", wrap);
	return (
		models: Partial<Record<ModelKey, AiState>>,
		options: AiSearchPreferences,
		fullText: boolean,
		locked: boolean,
	) => {
		list.setAttribute("aria-label", t("aiSearch"));
		for (const { role, model, label, description, state } of parts) {
			const item = models[model];
			const { mode, configured } = searchRole(
				model,
				item,
				options,
				fullText,
			);
			role.hidden = mode === "disabled" && item?.phase !== "disabled";
			if (role.hidden) {
				continue;
			}
			const caption = t(model === "blink" ? "aiFastRole" : "aiDeepRole");
			role.dataset.state = mode;
			role.disabled =
				locked ||
				!fullText ||
				mode === "disabled" ||
				(configured && mode === "off");
			role.setAttribute(
				"aria-label",
				label.textContent + " · " + caption,
			);
			role.setAttribute("aria-pressed", String(mode === "enabled"));
			role.title =
				mode === "disabled"
					? t("aiNeedModelTab")
					: role.disabled
						? ""
						: t(configured ? "aiDisable" : "aiEnable") +
							" · " +
							caption;
			setModelText(description, caption);
			setModelText(state, t(stateLabels[mode]));
		}
		list.hidden = parts.every(({ role }) => role.hidden);
		const hint = !fullText
			? t("aiNeedText")
			: !Object.values(models).some(enabledModel)
				? t("aiNeedModelTab")
				: "";
		setModelText(note, hint);
		note.hidden = !hint;
	};
}
