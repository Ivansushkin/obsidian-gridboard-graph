import type { Translate } from "../i18n";
import {
	levels,
	modes,
	searchMode,
	weightLimits,
	defaultAiSearch,
	blendsResults,
	usesModel,
	type AiSearchPreferences,
	type ChangeAiSearch,
} from "../settings/ai-search";
import type { FieldHelp } from "./ai-help";
import { GraphDom } from "./dom";

type HintTarget = HTMLElement | ((hint: string) => void);

/** The panel has dedicated help buttons. Obsidian settings keep native titles. */
export function setAiHint(control: HTMLElement, row: HintTarget, hint: string) {
	if (typeof row === "function") {
		row(hint);
		return;
	}
	row.title = hint;
	control.title = hint;
	control.setAttribute("aria-description", hint);
}

/** Update option labels and the selected mode's explanation without replacing the select. */
export function bindAiMode(
	select: HTMLSelectElement,
	row: HintTarget,
	t: Translate,
) {
	const entries = modes.map((value) => {
		const option = GraphDom.mount(select, "option", "");
		option.value = value;
		return { option, value };
	});
	return (mode: AiSearchPreferences["aiSearchMode"]) => {
		select.setAttribute("aria-label", t("aiMode"));
		for (const { option, value } of entries) {
			option.textContent = t(value);
			option.title = t(`${value}Hint`);
		}
		setAiHint(select, row, t(`${mode}Hint`));
	};
}

/** A drag is a local draft. Never commit an event delivered after a scope or value change. */
export function bindAiRange(
	input: HTMLInputElement,
	row: HintTarget,
	output: HTMLOutputElement,
	key: "aiWeight" | "aiStrictness",
	t: Translate,
	change: ChangeAiSearch,
	editing?: (active: boolean) => void,
) {
	const weight = key === "aiWeight";
	input.type = "range";
	input.classList.add("gg-ai-range");
	input.min = String(weight ? weightLimits.min : 0);
	input.max = String(weight ? weightLimits.max : levels.length - 1);
	input.step = String(weight ? weightLimits.step : 1);
	let scope = 0,
		base = -1;
	let draft: { scope: number; base: number; changed: boolean } | undefined;
	let cancelled = false;
	const show = () => {
		const fraction =
			(input.valueAsNumber - Number(input.min)) /
			(Number(input.max) - Number(input.min));
		input.style.setProperty("--gg-range-fill", fraction * 100 + "%");
		output.value = weight
			? input.value + "%"
			: t(levels[input.valueAsNumber]!);
		input.setAttribute("aria-valuetext", output.value);
	};
	const begin = () => {
		cancelled = false;
		draft = { scope, base, changed: false };
		editing?.(true);
		return draft;
	};
	const finish = () => {
		draft = undefined;
		editing?.(false);
	};
	const cancel = () => {
		if (draft) {
			finish();
			cancelled = true;
			input.valueAsNumber = base;
			show();
		}
	};
	input.addEventListener("pointerdown", (event) => {
		if (event.button === 0 && event.isPrimary) {
			begin();
		}
	});
	const valueKey = /^(Arrow(Left|Right|Up|Down)|Home|End|PageUp|PageDown)$/;
	input.addEventListener("keydown", (event) => {
		if (valueKey.test(event.key)) {
			begin();
		}
	});
	const finishUnchanged = () => {
		if (draft && !draft.changed) {
			finish();
		}
	};
	input.addEventListener("pointerup", finishUnchanged);
	input.addEventListener("keyup", (event) => {
		if (valueKey.test(event.key)) {
			finishUnchanged();
		}
	});
	input.addEventListener("pointercancel", cancel);
	input.addEventListener("blur", cancel);
	input.addEventListener("input", () => {
		if (cancelled || input.disabled) {
			input.valueAsNumber = base;
		} else {
			// Assistive input can change the range without a preceding key or pointer event.
			const current = draft ?? begin();
			current.changed = input.valueAsNumber !== base;
		}
		show();
	});
	input.addEventListener("change", () => {
		const commit = draft;
		finish();
		cancelled = false;
		if (commit?.changed && !input.disabled) {
			change(
				weight
					? { aiSearchWeight: input.valueAsNumber }
					: { aiSearchStrictness: levels[input.valueAsNumber]! },
				commit.scope,
			);
		} else {
			input.valueAsNumber = base;
			show();
		}
	});
	return (p: AiSearchPreferences, revision: number, locked: boolean) => {
		const value = weight
			? p.aiSearchWeight
			: levels.indexOf(p.aiSearchStrictness);
		scope = revision;
		base = value;
		input.disabled =
			locked || (weight ? p.aiSearchMode !== "hybrid" : !usesModel(p));
		if (
			draft &&
			(draft.scope !== scope || draft.base !== base || input.disabled)
		) {
			cancel();
		}
		if (!draft) {
			input.valueAsNumber = value;
		}
		input.setAttribute("aria-label", t(key));
		const hint = !weight
			? "aiStrictHint"
			: p.aiSearchMode === "hybrid"
				? "aiWeightHint"
				: "aiWeightUnavailable";
		setAiHint(input, row, t(hint));
		show();
	};
}

/** Update the board in place so changing the search order preserves focus and scroll. */
export function createAiSettings(
	parent: HTMLElement,
	t: Translate,
	change: ChangeAiSearch,
	field: FieldHelp,
) {
	const body = GraphDom.mount(parent, "div", "gg-ai-settings gg-ai-fields");
	const note = GraphDom.mount(body, "p", "gg-ai-hint");
	let current: AiSearchPreferences = defaultAiSearch,
		scope = 0,
		editable = true,
		modelEnabled = false,
		fullText = true;
	const bindings: ((locked: boolean) => void)[] = [];
	const exactRow = GraphDom.mount(body, "div", "gg-ai-exact-row");
	const exact = GraphDom.mount(
		exactRow,
		"button",
		"gg-settings-switch gg-ai-exact",
	);
	exact.type = "button";
	exact.setAttribute("role", "switch");
	exact.addEventListener("click", () =>
		change({ aiSearchPreferExact: !current.aiSearchPreferExact }, scope),
	);
	const exactHint = field(exact, "aiExact");
	const modeRow = GraphDom.mount(body, "div", "gg-ai-field");
	const select = GraphDom.mount(modeRow, "select", "dropdown gg-aiMode");
	const localize = bindAiMode(select, field(select, "aiMode"), t);
	select.addEventListener("change", () => {
		const mode = searchMode(select.value);
		if (mode && !select.disabled) {
			change({ aiSearchMode: mode }, scope);
		}
	});
	for (const key of ["aiWeight", "aiStrictness"] as const) {
		const row = GraphDom.mount(body, "div", "gg-ai-field");
		const output = GraphDom.mount(row, "output", "");
		const input = GraphDom.mount(row, "input", "gg-" + key);
		const bind = bindAiRange(
			input,
			field(input, key),
			output,
			key,
			t,
			change,
		);
		bindings.push((locked) => bind(current, scope, locked));
	}
	function refresh() {
		const locked = !editable || !modelEnabled;
		localize(current.aiSearchMode);
		select.value = current.aiSearchMode;
		select.disabled = locked;
		note.hidden = modelEnabled && (fullText || !usesModel(current));
		note.textContent = t(modelEnabled ? "aiNeedText" : "aiDisabled");
		for (const bind of bindings) {
			bind(locked);
		}
		exact.disabled = locked || !blendsResults(current);
		exact.setAttribute("aria-checked", String(current.aiSearchPreferExact));
		exactHint(t("aiExactHint"));
	}
	return {
		refresh,
		sync(p: AiSearchPreferences, revision: number, text: boolean) {
			current = p;
			scope = revision;
			fullText = text;
			refresh();
		},
		editable(value: boolean) {
			if (editable !== value) {
				editable = value;
				refresh();
			}
		},
		setModelEnabled(value: boolean) {
			if (modelEnabled !== value) {
				modelEnabled = value;
				refresh();
			}
		},
	};
}
