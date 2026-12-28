import type { Translate } from "../i18n";
import {
	levels,
	modes,
	selectionPatch,
	weightLimits,
	profileKeys,
	profiles,
	blends,
	usesModel,
	sameAiOptions,
	type AiSearchPreferences,
	type ChangeAiSearch,
} from "../settings/ai-search";
import { GraphDom } from "./dom";

export function profileOf(p: AiSearchPreferences) {
	return (
		profileKeys.find((key) => sameAiOptions(p, profiles[key])) ?? "custom"
	);
}
export function disabledField(
	p: AiSearchPreferences,
	key: "aiWeight" | "aiStrictness" | "aiExact",
) {
	if (key === "aiWeight") {
		return !blends(p);
	}
	return (
		!usesModel(p) || (key === "aiExact" && p.aiSearchMode === "fallback")
	);
}

/** Keep both forms' choices in place while translating an active settings draft. */
export function bindAiOptions(
	select: HTMLSelectElement,
	key: "aiProfile" | "aiMode",
	t: Translate,
) {
	const choices =
		key === "aiProfile" ? [...profileKeys, "custom" as const] : modes;
	const entries = choices.map((value) => {
		const option = GraphDom.mount(select, "option", "");
		option.value = value;
		option.disabled = value === "custom";
		return { option, value };
	});
	return () => {
		select.setAttribute("aria-label", t(key));
		for (const { option, value } of entries) {
			option.textContent = t(value);
		}
	};
}

/** A drag is a local draft. Never commit an event delivered after a scope or value change. */
export function bindAiRange(
	input: HTMLInputElement,
	output: HTMLOutputElement,
	key: "aiWeight" | "aiStrictness",
	t: Translate,
	change: ChangeAiSearch,
	editing?: (active: boolean) => void,
) {
	const weight = key === "aiWeight";
	input.type = "range";
	input.min = String(weight ? weightLimits.min : 0);
	input.max = String(weight ? weightLimits.max : levels.length - 1);
	input.step = String(weight ? weightLimits.step : 1);
	let scope = 0,
		base = -1;
	let draft: { scope: number; base: number; changed: boolean } | undefined;
	let cancelled = false;
	const show = () => {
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
		input.disabled = locked || disabledField(p, key);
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
		input.title = t(weight ? "aiWeightHint" : "aiStrictHint");
		show();
	};
}

/** Update the board in place so changing the search order preserves focus and scroll. */
export function createAiSettings(
	parent: HTMLElement,
	t: Translate,
	change: ChangeAiSearch,
) {
	const section = GraphDom.mount(
		parent,
		"details",
		"gg-settings-section gg-ai-settings",
	);
	const header = GraphDom.mount(section, "summary", "gg-settings-heading");
	const title = GraphDom.mount(header, "span", "");
	const summary = GraphDom.mount(header, "span", "gg-ai-profile-summary");
	const body = GraphDom.mount(section, "div", "gg-ai-fields");
	const note = GraphDom.mount(body, "p", "gg-ai-hint");
	let current: AiSearchPreferences = profiles.balanced,
		scope = 0,
		locked = false,
		fullText = true,
		enabled = false;
	const bindings: ((profile: ReturnType<typeof profileOf>) => void)[] = [];
	function dropdown(key: "aiProfile" | "aiMode") {
		const row = GraphDom.mount(body, "label", "gg-ai-field");
		const label = GraphDom.mount(row, "span", "");
		const select = GraphDom.mount(row, "select", "dropdown gg-" + key);
		const localize = bindAiOptions(select, key, t);
		bindings.push((profile) => {
			label.textContent = t(key);
			localize();
			select.value = key === "aiProfile" ? profile : current.aiSearchMode;
			select.disabled = locked;
		});
		select.addEventListener("change", () => {
			const patch = selectionPatch(key, select.value);
			if (patch) {
				change(patch, scope);
			}
		});
	}
	dropdown("aiProfile");
	dropdown("aiMode");
	for (const key of ["aiWeight", "aiStrictness"] as const) {
		const row = GraphDom.mount(body, "label", "gg-ai-field");
		const label = GraphDom.mount(row, "span", "");
		const output = GraphDom.mount(row, "output", "");
		const input = GraphDom.mount(row, "input", "gg-" + key);
		const bind = bindAiRange(input, output, key, t, change);
		const hint = GraphDom.mount(row, "span", "gg-ai-hint");
		bindings.push(() => {
			label.textContent = t(key);
			bind(current, scope, locked);
			hint.textContent = input.title;
		});
	}
	const exact = GraphDom.mount(
		body,
		"button",
		"gg-settings-switch gg-ai-exact",
	);
	exact.type = "button";
	exact.setAttribute("role", "switch");
	exact.addEventListener("click", () =>
		change({ aiSearchPreferExact: !current.aiSearchPreferExact }, scope),
	);
	const reset = GraphDom.mount(body, "button", "gg-ai-reset");
	reset.type = "button";
	reset.addEventListener("click", () => change(profiles.balanced, scope));
	function refresh() {
		const profile = profileOf(current);
		title.textContent = t("aiSettings");
		summary.textContent = t(profile);
		note.hidden = fullText && enabled;
		note.textContent = t(fullText ? "aiNeedModel" : "aiNeedText");
		for (const bind of bindings) {
			bind(profile);
		}
		exact.disabled = locked || disabledField(current, "aiExact");
		exact.setAttribute("aria-checked", String(current.aiSearchPreferExact));
		exact.title = t("aiExactHint");
		exact.textContent = t("aiExact");
		reset.textContent = t("aiReset");
		reset.disabled = locked;
	}
	return {
		refresh,
		setActive(active: boolean) {
			enabled = active;
			note.hidden = fullText && enabled;
		},
		sync(
			p: AiSearchPreferences,
			revision: number,
			text: boolean,
			active: boolean,
		) {
			current = p;
			scope = revision;
			fullText = text;
			enabled = active;
			refresh();
		},
		editable(value: boolean) {
			if (locked === !value) {
				return;
			}
			locked = !value;
			refresh();
		},
	};
}
