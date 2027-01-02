import type { ModelKey } from "../ai/manifest";
import type { AiState } from "../ai/manager";
import type { Translate } from "../i18n";
import {
	cardModes,
	defaultAiSearch,
	modes,
	searchMode,
	type AiSearchPreferences,
	type ChangeAiSearch,
} from "../settings/ai-search";
import type { FieldHelp } from "./ai-help";
import { enabledModel } from "./ai-roles";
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

/** Show the effective list without overwriting Blink preferences when only BGE is available. */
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
	return (options: AiSearchPreferences, blink: boolean, bge: boolean) => {
		const cardOnly = !blink && bge && options.aiCardMode !== "off";
		const preferred = options.aiSearchMode;
		const mode =
			blink || (cardOnly && preferred === "semantic")
				? preferred
				: "textOnly";
		const hint = (value: typeof mode) =>
			t(
				cardOnly && value === "semantic"
					? "aiCardOnlyHint"
					: `${value}Hint`,
			);
		select.setAttribute("aria-label", t("aiMainList"));
		for (const { option, value } of entries) {
			option.textContent = t(value);
			option.title = hint(value);
			option.disabled =
				!blink &&
				(value === "hybrid" || (value === "semantic" && !cardOnly));
		}
		setAiHint(select, row, hint(mode));
		return mode;
	};
}

const cardLabels = {
	auto: "aiCardAuto",
	manual: "aiCardManual",
	off: "aiCardOff",
} as const;

export function bindCardMode(select: HTMLSelectElement, t: Translate) {
	const entries = cardModes.map((value) => {
		const option = GraphDom.mount(select, "option", "");
		option.value = value;
		return { option, value };
	});
	return (options: AiSearchPreferences) => {
		select.setAttribute("aria-label", t("aiMeaningCards"));
		for (const { option, value } of entries) {
			option.textContent = t(cardLabels[value]);
		}
		return options.aiCardMode;
	};
}

/** With no Blink, disabling a card-only search must also bring back the text list. */
export function cardSelection(
	options: AiSearchPreferences,
	value: string,
	blink: boolean,
) {
	const selected = cardModes.find((mode) => mode === value);
	if (!selected) {
		return;
	}
	const patch: Partial<AiSearchPreferences> = { aiCardMode: selected };
	if (!blink && selected === "off" && options.aiSearchMode === "semantic") {
		patch.aiSearchMode = "textOnly";
	}
	return patch;
}

/** Keep controls in place even when an index is busy or a search role is off. */
export function createAiSettings(
	parent: HTMLElement,
	t: Translate,
	change: ChangeAiSearch,
	field: FieldHelp,
	signal: AbortSignal,
	onSync: (
		options: AiSearchPreferences,
		fullText: boolean,
		editable: boolean,
	) => void,
) {
	const body = GraphDom.mount(parent, "div", "gg-ai-settings gg-ai-fields");
	let current: AiSearchPreferences = defaultAiSearch,
		scope = 0,
		editable = true,
		fullText = true,
		blink = false,
		bge = false;
	// Restore the last active modes when a badge is switched back on in this scope.
	let listOn: "hybrid" | "semantic" = "hybrid";
	let cardOn: "auto" | "manual" = "auto";
	const modeRow = GraphDom.mount(
		body,
		"div",
		"gg-ai-field gg-ai-select-field",
	);
	const select = GraphDom.mount(modeRow, "select", "dropdown gg-aiMode");
	const localize = bindAiMode(select, field(select, "aiMainList"), t);
	select.addEventListener(
		"change",
		() => {
			const mode = searchMode(select.value);
			if (
				mode &&
				!select.disabled &&
				!select.selectedOptions[0]?.disabled
			) {
				change({ aiSearchMode: mode }, scope);
			}
		},
		{ signal },
	);
	const exactRow = GraphDom.mount(body, "div", "gg-ai-exact-row");
	const exact = GraphDom.mount(
		exactRow,
		"button",
		"gg-settings-switch gg-ai-exact",
	);
	exact.type = "button";
	exact.setAttribute("role", "switch");
	exact.addEventListener(
		"click",
		() => {
			if (!exact.disabled) {
				change(
					{ aiSearchPreferExact: !current.aiSearchPreferExact },
					scope,
				);
			}
		},
		{ signal },
	);
	const exactHint = field(exact, "aiExact");
	const cardGroup = GraphDom.mount(body, "div", "gg-ai-card-settings");
	const cardRow = GraphDom.mount(
		cardGroup,
		"label",
		"gg-ai-field gg-ai-select-field",
	);
	const label = GraphDom.mount(cardRow, "span", "gg-ai-label");
	const card = GraphDom.mount(cardRow, "select", "dropdown gg-aiCardMode");
	const localizeCard = bindCardMode(card, t);
	const caption = GraphDom.mount(cardGroup, "p", "gg-ai-hint");
	caption.id = parent.id + "-card-hint";
	card.setAttribute("aria-describedby", caption.id);
	card.addEventListener(
		"change",
		() => {
			const patch = cardSelection(current, card.value, blink);
			if (patch && !card.disabled) {
				change(patch, scope);
			}
		},
		{ signal },
	);
	function refresh() {
		const locked = !editable || !fullText || (!blink && !bge);
		body.hidden = !fullText || (!blink && !bge);
		select.value = localize(current, blink, bge);
		select.disabled = locked || (!blink && current.aiCardMode === "off");
		exactRow.hidden =
			!fullText || !blink || current.aiSearchMode !== "hybrid";
		exact.disabled = locked || exactRow.hidden;
		exact.setAttribute("aria-checked", String(current.aiSearchPreferExact));
		exactHint(t("aiExactHint"));
		cardGroup.hidden = !bge;
		card.disabled = locked || !bge;
		card.value = localizeCard(current);
		label.textContent = t("aiMeaningCards");
		caption.textContent = t("aiCardHint");
	}
	return {
		refresh,
		toggleModel(model: ModelKey) {
			if (model === "blink") {
				if (blink && !select.disabled) {
					const mode =
						current.aiSearchMode === "textOnly"
							? listOn
							: "textOnly";
					change({ aiSearchMode: mode }, scope);
				}
			} else if (!card.disabled) {
				const mode = current.aiCardMode === "off" ? cardOn : "off";
				const patch = cardSelection(current, mode, blink);
				if (patch) {
					change(patch, scope);
				}
			}
		},
		sync(p: AiSearchPreferences, revision: number, text: boolean) {
			if (revision !== scope) {
				listOn = "hybrid";
				cardOn = "auto";
			}
			if (p.aiSearchMode !== "textOnly") {
				listOn = p.aiSearchMode;
			}
			if (p.aiCardMode !== "off") {
				cardOn = p.aiCardMode;
			}
			current = p;
			scope = revision;
			fullText = text;
			onSync(current, fullText, editable);
			refresh();
		},
		editable(value: boolean) {
			if (editable !== value) {
				editable = value;
				onSync(current, fullText, editable);
				refresh();
			}
		},
		setModels(next: Partial<Record<ModelKey, AiState>>) {
			const fast = enabledModel(next.blink);
			const deep = enabledModel(next.bge);
			if (blink !== fast || bge !== deep) {
				blink = fast;
				bge = deep;
				refresh();
			}
		},
	};
}
