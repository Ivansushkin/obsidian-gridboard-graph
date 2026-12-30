import type { Messages, Translate } from "../i18n";
import type { GraphDom } from "./dom";

const questionIcon =
	"M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0M9.3 9a2.8 2.8 0 1 1 4.2 2.5c-1 .6-1.5 1-1.5 2.1M12 17h.01";

export type FieldHelp = (
	control: HTMLElement,
	key: keyof Messages,
) => (hint: string) => void;

/** Share a single open hint across the panel, including model and beta help. */
export function createAiHelp(
	dom: GraphDom,
	body: HTMLElement,
	t: Translate,
	glyph: (path: string) => SVGSVGElement,
	signal: AbortSignal,
) {
	let active: (() => void) | undefined;
	let serial = 0;
	function close() {
		if (!active) {
			return false;
		}
		active();
		return true;
	}
	/** Show help on hover or keyboard focus and let a click keep it open. */
	function bind(button: HTMLButtonElement, tip: HTMLElement) {
		let pinned = false;
		const show = () => {
			if (!tip.hidden) {
				return;
			}
			close();
			active = hide;
			tip.hidden = false;
			if (tip.popover) {
				tip.showPopover();
			}
			button.setAttribute("aria-expanded", "true");
		};
		const hide = () => {
			pinned = false;
			if (active === hide) {
				active = undefined;
			}
			if (tip.matches(":popover-open")) {
				tip.hidePopover();
			}
			tip.hidden = true;
			button.setAttribute("aria-expanded", "false");
		};
		hide();
		for (const element of [button, tip]) {
			element.addEventListener(
				"pointerenter",
				(event) => {
					if (event.pointerType !== "touch") {
						show();
					}
				},
				{ signal },
			);
		}
		const group = button.parentElement!;
		group.addEventListener(
			"pointerleave",
			() => {
				if (!pinned && !group.matches(":focus-within")) {
					hide();
				}
			},
			{ signal },
		);
		group.addEventListener(
			"focusout",
			(event) => {
				if (!group.contains(event.relatedTarget as Node | null)) {
					hide();
				}
			},
			{ signal },
		);
		button.addEventListener(
			"focus",
			() => {
				if (button.matches(":focus-visible")) {
					show();
				}
			},
			{ signal },
		);
		button.addEventListener(
			"click",
			() => {
				if (pinned) {
					hide();
				} else {
					pinned = true;
					show();
				}
			},
			{ signal },
		);
		return hide;
	}

	/** Obsidian shows aria-label as a second tooltip. Name the button by reference. */
	function question(parent: HTMLElement, cls: string, id: string) {
		const button = dom.html("button", "gg-button " + cls, parent);
		button.type = "button";
		button.append(glyph(questionIcon));
		const name = dom.html("span", "", button);
		name.hidden = true;
		name.id = id + "-name";
		button.setAttribute("aria-labelledby", name.id);
		return { button, name };
	}

	// Keep the help button outside the label so it cannot change the setting.
	const field: FieldHelp = (control, key) => {
		const row = control.parentElement!;
		const caption = dom.html("span", "gg-ai-label", row);
		row.prepend(caption);
		const label = dom.html("label", "", caption);
		control.id =
			body.getAttribute("aria-labelledby") + "-field-" + ++serial;
		label.htmlFor = control.id;
		const group = dom.html("span", "gg-ai-question", caption);
		const { button, name } = question(
			group,
			"gg-ai-field-help",
			control.id,
		);
		const tip = dom.html("span", "gg-ai-field-tip", group);
		tip.id = control.id + "-hint";
		tip.popover = "manual";
		tip.setAttribute("role", "tooltip");
		button.setAttribute("aria-describedby", tip.id);
		const hide = bind(button, tip);
		return (hint) => {
			label.textContent = t(key);
			name.textContent = t("aiSettingHelp", {
				setting: label.textContent,
			});
			tip.textContent = hint;
			group.hidden = !hint;
			if (hint) {
				control.setAttribute("aria-describedby", tip.id);
			} else {
				hide();
				control.removeAttribute("aria-describedby");
			}
		};
	};
	return { bind, close, field, question };
}
