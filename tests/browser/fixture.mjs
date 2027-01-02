import { GraphRenderer } from "../../src/renderer.ts";
import { getTranslator } from "../../src/i18n.ts";

export function readyModels(...keys) {
	return (key) => (keys.includes(key) ? "ready" : "off");
}

export async function settle(target) {
	const start = performance.now();
	while (
		target.querySelector(".gg-canvas")?.getAttribute("aria-busy") === "true"
	) {
		if (performance.now() - start > 15000) {
			throw new Error("layout did not settle");
		}
		await new Promise(requestAnimationFrame);
	}
}

export function assert(condition, message) {
	if (!condition) {
		throw new Error(message);
	}
}

/** Simulate input separately from focus for scenarios that retain focus on the graph. */
export function setSearchInput(
	input,
	value,
	{ focus = false, bubbles = false } = {},
) {
	if (focus) {
		input.focus();
	}
	input.value = value;
	input.dispatchEvent(new Event("input", { bubbles }));
}

export function pressKey(target, key, options) {
	return !target.dispatchEvent(
		new KeyboardEvent("keydown", {
			key,
			bubbles: true,
			cancelable: true,
			...options,
		}),
	);
}

/** Collect both delivered and pending mutations around a scene update. */
export async function sceneChanges(stage, update) {
	const changes = [];
	const observer = new MutationObserver((records) =>
		changes.push(...records),
	);
	observer.observe(stage, {
		subtree: true,
		attributes: true,
		childList: true,
		characterData: true,
	});
	try {
		await update();
		changes.push(...observer.takeRecords());
		return changes;
	} finally {
		observer.disconnect();
	}
}

export function note(id) {
	const separator = id.lastIndexOf("/");
	return {
		id,
		label: id.slice(separator + 1),
		folder: separator < 0 ? "" : id.slice(0, separator),
	};
}
export const fixture = {
	folders: ["A/B", "Empty"],
	notes: [note("A/one.md"), note("A/B/two.md")],
	links: [{ source: "A/one.md", target: "A/B/two.md" }],
};

/** Mount each independent scenario in a fresh scene and release its worker even on failure. */
export async function withGraph(run, data = fixture, actions = {}) {
	const host = document
		.getElementById("host")
		.appendChild(document.createElement("div"));
	host.style.cssText = "width:100%;height:100%";
	const opened = { path: "", count: 0 };
	const graph = new GraphRenderer(
		host,
		{
			...actions,
			open(id, newLeaf, match, search) {
				opened.count++;
				opened.search = search;
				opened.match = match;
				opened.newLeaf = newLeaf;
				opened.path = id;
			},
		},
		getTranslator("ru", "ru"),
	);
	try {
		if (data) {
			await graph.setData(data);
		}
		await run({ host, graph, opened });
	} finally {
		graph.dispose();
		host.remove();
	}
}

export function noteOpacity(card) {
	return (
		Number(getComputedStyle(card).opacity) *
		Number(getComputedStyle(card.parentElement).opacity)
	);
}

export async function finishHighlights(host) {
	const stage = host.querySelector(".gg-stage");
	for (const animation of stage.getAnimations({ subtree: true })) {
		animation.finish();
	}
	await new Promise(requestAnimationFrame);
}

export const isolatedNotes = {
	folders: ["Folder"],
	notes: Array.from({ length: 12 }, (_, i) => note("Folder/N" + i + ".md")),
	links: [],
};
