import { assert, note, withGraph } from "./fixture.mjs";

const first = "One/topic.md";
const second = "Two/topic.md";
const shared = "Two/image.png";
const other = "Three/other.md";
const neighbor = "Three/neighbor.md";
const graphData = {
	folders: [],
	notes: [first, second, shared, other, neighbor].map(note),
	links: [
		{ source: first, target: second },
		{ source: first, target: shared },
		{ source: shared, target: second },
		{ source: other, target: neighbor },
	],
};

export async function runPins({ checkGraph }) {
	await checkGraph(
		"corner pins keep the full label width and reveal on keyboard focus or when checked",
		({ host, opened }) => {
			const card = host.querySelector(`[data-note="${first}"]`);
			const frame = card.querySelector(".gg-note-card");
			const label = card
				.querySelector(".gg-note-label")
				.closest("foreignObject");
			const box = card.querySelector(".gg-note-pin-box");
			const pin = box.querySelector(".gg-note-pin");
			const visible = () => getComputedStyle(box).opacity === "1";
			assert(
				label.width.baseVal.value === frame.width.baseVal.value - 48,
				"the pin still reserves room in the filename",
			);
			assert(
				box.x.baseVal.value < 0 &&
					box.y.baseVal.value < 0 &&
					box.x.baseVal.value + box.width.baseVal.value > 0 &&
					box.y.baseVal.value + box.height.baseVal.value > 0,
				"the pin does not overlap the top-left frame corner",
			);
			assert(
				!visible() && getComputedStyle(box).pointerEvents === "none",
				"an idle pin is visible or steals mouse clicks",
			);
			pin.focus({ preventScroll: true, focusVisible: true });
			assert(
				visible() && document.activeElement === pin,
				"keyboard focus did not reveal the pin",
			);
			const iconStyle = getComputedStyle(
				box.querySelector(".gg-note-pin-icon"),
			);
			assert(
				iconStyle.outlineStyle === "solid" &&
					parseFloat(iconStyle.outlineWidth) > 0,
				"the pin has no visible focus outline",
			);
			const focusDiameter =
				parseFloat(iconStyle.width) +
				2 *
					(parseFloat(iconStyle.outlineWidth) +
						parseFloat(iconStyle.outlineOffset));
			assert(
				getComputedStyle(box).overflow === "visible" ||
					focusDiameter <=
						Math.min(
							box.width.baseVal.value,
							box.height.baseVal.value,
						),
				"the SVG container clips the focus ring",
			);
			const head = box.querySelector(".gg-note-pin-head");
			assert(
				getComputedStyle(head).fill === "none",
				"the unpinned icon should be an outline",
			);
			pin.click();
			pin.blur();
			assert(
				pin.checked &&
					visible() &&
					getComputedStyle(head).fill !== "none" &&
					opened.path === "",
				"the filled pin did not stay visible or opened the file",
			);
			host.querySelector(".gg-clear-pins").click();
			assert(
				!pin.checked && !visible(),
				"clearing did not hide the idle pin",
			);
		},
		graphData,
	);

	await checkGraph(
		"outlined and filled pins follow the file-type palette",
		({ host, graph }) => {
			const card = (path) => host.querySelector(`[data-note="${path}"]`);
			const pin = (path) => card(path).querySelector(".gg-note-pin");
			const icon = (path) =>
				card(path).querySelector(".gg-note-pin-icon");
			const frame = (path) => card(path).querySelector(".gg-note-card");
			const fileColor = (path) => getComputedStyle(frame(path)).stroke;
			const assertPinColor = (path) => {
				const color = fileColor(path);
				const style = getComputedStyle(icon(path));
				const pinColor = pin(path).checked
					? style.backgroundColor
					: style.color;
				assert(
					style.borderTopColor === color && pinColor === color,
					`pin for ${path} has ${pinColor} and border ${style.borderTopColor}, expected ${color}`,
				);
			};
			frame(first).style.transition = "none";
			frame(shared).style.transition = "none";
			assert(
				fileColor(first) !== fileColor(shared),
				"fixture needs two file colors",
			);
			assertPinColor(first);
			assertPinColor(shared);
			pin(first).click();
			assertPinColor(first);
			graph.setColorOverrides({
				dark: { markdown: "#ffffff", image: "#124324" },
				light: { markdown: "#000000", image: "#617082" },
			});
			assertPinColor(first);
			assertPinColor(shared);
			if (CSS.supports("color", "contrast-color(black)")) {
				assert(
					getComputedStyle(icon(first)).color === "rgb(0, 0, 0)",
					"white pin needs a dark glyph",
				);
			}
			host.classList.add("theme-light");
			assertPinColor(first);
			assertPinColor(shared);
			assert(pin(first).checked, "changing palettes cleared the pin");
			if (CSS.supports("color", "contrast-color(black)")) {
				assert(
					getComputedStyle(icon(first)).color ===
						"rgb(255, 255, 255)",
					"black pin needs a light glyph",
				);
			}
		},
		graphData,
	);

	await checkGraph(
		"pins combine incoming and outgoing links with the transient neighborhood",
		({ host, opened }) => {
			const card = (path) => host.querySelector(`[data-note="${path}"]`);
			const pin = (path) =>
				card(path).querySelector('input[type="checkbox"]');
			const clear = host.querySelector(
				'.gg-quick-actions-panel [aria-label="Снять все пины"]',
			);
			assert(
				clear?.getAttribute("aria-disabled") === "true",
				"clear pins should start disabled",
			);
			assert(
				graphData.notes.every(({ id }) =>
					pin(id)?.getAttribute("aria-label")?.includes(id),
				),
				"each file needs a named checkbox",
			);
			const active = (path) => card(path).classList.contains("is-active");
			const related = (path) =>
				card(path).classList.contains("is-related");
			const activeEdges = () =>
				host.querySelectorAll(".gg-edge.is-active").length;
			const snapshot = () =>
				[...host.querySelectorAll(".gg-stage, [data-note]")]
					.map((element) => element.getAttribute("transform"))
					.join("|");
			const geometry = snapshot();
			const hitTarget = pin(first).closest("label");
			assert(hitTarget, "the checkbox needs a clickable label");
			hitTarget.click();
			pin(second).click();
			assert(
				active(first) &&
					active(second) &&
					related(shared) &&
					!active(other) &&
					activeEdges() === 3,
				"pins did not combine paths and their incident edges",
			);
			card(other).dispatchEvent(
				new PointerEvent("pointerover", { bubbles: true }),
			);
			assert(
				active(first) &&
					active(second) &&
					active(other) &&
					related(neighbor) &&
					activeEdges() === 4,
				"hover did not extend the pinned neighborhood",
			);
			card(other).dispatchEvent(
				new PointerEvent("pointerout", { bubbles: true }),
			);
			assert(
				active(first) &&
					active(second) &&
					!active(other) &&
					!related(neighbor) &&
					activeEdges() === 3,
				"pointer exit changed the pinned neighborhood",
			);
			pin(first).click();
			assert(
				!active(first) &&
					related(first) &&
					active(second) &&
					related(shared) &&
					activeEdges() === 2,
				"unpinning dropped an edge or neighbor still used by a pin",
			);
			const search = host.querySelector(".gg-search");
			search.value = "neighbor";
			search.dispatchEvent(new Event("input"));
			assert(
				pin(second).checked &&
					active(second) &&
					card(second).classList.contains("is-dim") &&
					host
						.querySelector(".gg-edges")
						.classList.contains("has-search-query"),
				"search changed pins or skipped its normal dimming",
			);
			search.value = "";
			search.dispatchEvent(new Event("input"));
			assert(
				!card(second).classList.contains("is-dim") && active(second),
				"pin did not survive search",
			);
			pin(first).click();
			assert(
				clear.getAttribute("aria-disabled") === "false",
				"clear pins stayed disabled",
			);
			clear.focus();
			clear.click();
			assert(
				!pin(first).checked &&
					!pin(second).checked &&
					activeEdges() === 0 &&
					!host
						.querySelector(".gg-stage")
						.classList.contains("has-active-card") &&
					clear.getAttribute("aria-disabled") === "true" &&
					document.activeElement === clear,
				"clear did not reset all pins and leave toolbar focus",
			);
			assert(
				opened.path === "" && snapshot() === geometry,
				"pin changes opened a file or moved the graph",
			);
		},
		graphData,
	);

	await checkGraph(
		"pins and checkbox focus survive layout updates and belong to one open graph",
		async ({ host, graph, opened }) => {
			const pin = host.querySelector(
				`[data-note="${shared}"] .gg-note-pin`,
			);
			assert(pin, "attachment checkbox is missing");
			pin.focus();
			assert(
				pin.dispatchEvent(
					new KeyboardEvent("keydown", {
						key: " ",
						bubbles: true,
						cancelable: true,
					}),
				),
				"the scene canceled the checkbox's native Space action",
			);
			pin.click();
			assert(
				opened.path === "" && pin.checked,
				"checkbox keyboard path opened the attachment",
			);
			host.style.width = "330px";
			const clear = host.querySelector(".gg-clear-pins");
			const search = host.querySelector(".gg-search");
			const settings = host.querySelector(".gg-settings-toggle");
			assert(
				clear.getBoundingClientRect().right <=
					settings.getBoundingClientRect().left &&
					clear.getBoundingClientRect().bottom <=
						search.getBoundingClientRect().top,
				"clear pins overlaps settings or search in a narrow graph",
			);
			const preferences = { layoutBalance: 0, blockSpacing: 112 };
			await graph.applyLayoutState(preferences, preferences, "idle", {
				collapsedFolders: ["Two"],
				imagePreviews: true,
				fileSortOrder: "name-desc",
			});
			assert(
				pin ===
					host.querySelector(
						`[data-note="${shared}"] .gg-note-pin`,
					) &&
					pin.checked &&
					document.activeElement === pin &&
					pin.closest(".gg-note").classList.contains("is-compact"),
				"sorting or density replaced the checkbox, focus, or pin",
			);
			await graph.setData({
				...graphData,
				links: [{ source: shared, target: other }],
			});
			assert(
				host
					.querySelector(`[data-note="${other}"]`)
					.classList.contains("is-related") &&
					!host
						.querySelector(`[data-note="${first}"]`)
						.classList.contains("is-related") &&
					host.querySelectorAll(".gg-edge.is-active").length === 1,
				"the pin kept obsolete neighbors after updating links",
			);
			const expectFresh = ({ host: otherHost }) => {
				assert(
					!otherHost.querySelector(
						`[data-note="${shared}"] .gg-note-pin`,
					).checked &&
						otherHost
							.querySelector(".gg-clear-pins")
							.getAttribute("aria-disabled") === "true",
					"a fresh graph inherited pins",
				);
			};
			await withGraph(expectFresh, graphData);
			assert(
				pin.checked,
				"opening or closing another graph cleared this view",
			);
			const renamed = "Two/renamed.png";
			await graph.setData({
				...graphData,
				notes: graphData.notes.map((file) =>
					file.id === shared ? note(renamed) : file,
				),
				links: [],
			});
			assert(
				document.activeElement === host.querySelector(".gg-canvas") &&
					!host.querySelector(`[data-note="${renamed}"] .gg-note-pin`)
						.checked &&
					clear.getAttribute("aria-disabled") === "true",
				"rename kept a stale pin or lost focus fallback",
			);
			await graph.setData(graphData);
			const restored = host.querySelector(
				`[data-note="${shared}"] .gg-note-pin`,
			);
			restored.click();
			assert(restored.checked, "restored card could not be pinned");
			graph.dispose();
			await withGraph(expectFresh, graphData);
		},
		graphData,
	);
}
