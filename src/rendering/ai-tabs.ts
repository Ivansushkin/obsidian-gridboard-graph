import type { Messages, Translate } from "../i18n";
import type { GraphDom } from "./dom";

const searchIcon = "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0M16 16l5 5";
const propertiesIcon =
	"M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2M3 10h18M3 15h18M10 10v10";
export const modelIcon = "m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10";
export const lockIcon =
	"M7 10V7a5 5 0 0 1 10 0v3M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2M12 14v3";

/** Keep Models reachable even when another window removes or replaces a model. */
export function createAiTabs(
	dom: GraphDom,
	body: HTMLElement,
	heading: HTMLElement,
	t: Translate,
	signal: AbortSignal,
	reset: () => void,
) {
	const list = dom.html("div", "gg-ai-tabs", body.parentElement!);
	body.before(list);
	list.setAttribute("role", "tablist");
	list.setAttribute("aria-labelledby", heading.id);
	function tab(name: string, label: keyof Messages, icon: string) {
		const button = dom.html("button", "gg-button gg-ai-tab", list);
		button.type = "button";
		button.id = heading.id + "-" + name;
		button.setAttribute("role", "tab");
		const svg = dom.strokeIcon(1.8);
		const path = dom.vector("path", { d: icon });
		svg.append(path);
		button.append(svg);
		const text = dom.html("span", "", button);
		const page = dom.html("div", "gg-ai-page gg-ai-" + name, body);
		page.id = button.id + "-page";
		page.setAttribute("role", "tabpanel");
		page.setAttribute("aria-labelledby", button.id);
		button.setAttribute("aria-controls", page.id);
		return { button, page, label, text, icon, path };
	}
	const search = tab("search", "settingsSearch", searchIcon);
	const properties = tab("properties", "aiProperties", propertiesIcon);
	const models = tab("models", "aiModels", modelIcon);
	const tabs = [search, properties, models];
	let current = models;
	function select(next: typeof models) {
		if (next.button.disabled) {
			return;
		}
		if (current !== next) {
			body.scrollTop = 0;
			current = next;
		}
		for (const item of tabs) {
			item.button.tabIndex = item === next ? 0 : -1;
			item.button.setAttribute("aria-selected", String(item === next));
			item.page.hidden = item !== next;
		}
	}
	function activate(next: typeof models) {
		if (next.button.disabled) {
			return;
		}
		reset();
		select(next);
		next.button.focus();
	}
	for (const item of tabs) {
		item.button.addEventListener("click", () => activate(item), { signal });
		item.button.addEventListener(
			"keydown",
			(event) => {
				const available = tabs.filter(
					(entry) => !entry.button.disabled,
				);
				const i = available.indexOf(item),
					n = available.length;
				let index: number;
				switch (event.key) {
					case "ArrowRight":
						index = (i + 1) % n;
						break;
					case "ArrowLeft":
						index = (i + n - 1) % n;
						break;
					case "Home":
						index = 0;
						break;
					case "End":
						index = n - 1;
						break;
					default:
						return;
				}
				event.preventDefault();
				event.stopPropagation();
				activate(available[index]!);
			},
			{ signal },
		);
	}
	select(models);
	return {
		search: search.page,
		properties: properties.page,
		models: models.page,
		currentTab: () => current.button,
		localize() {
			for (const item of tabs) {
				item.text.textContent = t(item.label);
			}
		},
		open(preferred: "search" | "properties" | "models") {
			const target = { search, properties, models }[preferred];
			select(target.button.disabled ? models : target);
		},
		installed(ready: boolean) {
			const focused = body.ownerDocument.activeElement;
			const move =
				!ready &&
				current !== models &&
				(current.page.contains(focused) || list.contains(focused));
			for (const item of tabs) {
				const disabled = item !== models && !ready;
				if (item.button.disabled !== disabled) {
					item.button.disabled = disabled;
					item.path.setAttribute(
						"d",
						disabled ? lockIcon : item.icon,
					);
				}
			}
			if (!ready && current !== models) {
				select(models);
				if (move) {
					models.button.focus({ preventScroll: true });
				}
			}
		},
	};
}
