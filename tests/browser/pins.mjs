import {
	finishHighlights,
	noteOpacity,
	setSearchInput,
	assert,
	note,
	pressKey,
	settle,
	withGraph,
} from "./fixture.mjs";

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

const folderData = {
	folders: ["Projects/Archive/Empty", "Other/Archive", "Projects backup"],
	notes: [note("Projects/index.md"), note("Other/index.md")],
	links: [{ source: "Projects/index.md", target: "Other/index.md" }],
};

export async function runPins({ checkGraph }) {
	await checkGraph(
		"an unrelated pin or hover cannot hide the only matching file",
		async ({ host }) => {
			const a = host.querySelector('[data-note="a.md"]'),
				b = host.querySelector('[data-note="b.md"]');
			const pin = a.querySelector(".gg-note-pin"),
				input = host.querySelector(".gg-search");
			pin.click();
			setSearchInput(input, "b.md", { focus: true });
			await finishHighlights(host);
			assert(
				noteOpacity(a) === 0.2 && noteOpacity(b) === 1 && pin.checked,
				"pin hid the only match",
			);
			setSearchInput(input, ".md");
			await finishHighlights(host);
			assert(
				noteOpacity(a) === 1 && noteOpacity(b) === 0.2,
				"related matches lost priority",
			);
			pin.click();
			setSearchInput(input, "b.md");
			a.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
			await finishHighlights(host);
			assert(noteOpacity(b) === 1, "hover hid the only match");
			setSearchInput(input, "");
			await finishHighlights(host);
			assert(noteOpacity(b) === 0.2, "clearing search lost hover");
		},
		{ folders: [], notes: ["a.md", "b.md"].map(note), links: [] },
	);

	await checkGraph(
		"hovering the folder body and its cards reveals the innermost folder pin",
		({ host }) => {
			host.scrollIntoView({ block: "center" });
			const stage = host.querySelector(".gg-stage");
			const canvas = host.querySelector(".gg-canvas");
			const scale = stage.getScreenCTM().a;
			const hit = (selector, bottomInset) => {
				const box = host
					.querySelector(selector)
					.getBoundingClientRect();
				return document.elementFromPoint(
					box.left + box.width / 2,
					bottomInset === undefined
						? box.top + box.height / 2
						: box.bottom - bottomInset * scale,
				);
			};
			const visible = () =>
				[...host.querySelectorAll(".gg-folder-pin-box")]
					.filter((box) => getComputedStyle(box).opacity === "1")
					.map((box) => box.closest("[data-folder]").dataset.folder)
					.join("|");
			let previous = null;
			const hover = (element) => {
				element.dispatchEvent(
					new PointerEvent("pointerover", {
						bubbles: true,
						pointerType: "mouse",
						relatedTarget: previous,
					}),
				);
				previous = element;
			};
			hover(hit('[data-folder-frame="Projects"]', 4));
			assert(
				visible() === "Projects",
				"the folder backdrop did not reveal its pin",
			);
			hover(hit('[data-note="Projects/index.md"] .gg-note-card'));
			assert(
				visible() === "Projects",
				"the pin disappeared over its own card",
			);
			hover(hit('[data-folder="Projects"] .gg-folder-pin-box'));
			assert(
				visible() === "Projects",
				"the pin hid while moving onto it",
			);
			hover(hit('[data-note="Projects/Archive/index.md"] .gg-note-card'));
			assert(
				visible() === "Projects/Archive",
				"a nested card revealed the wrong folder pin",
			);
			hover(hit('[data-folder-frame="Projects/Archive/Empty"]', 4));
			assert(
				visible() === "Projects/Archive/Empty",
				"an empty nested folder revealed the wrong pin",
			);
			hover(hit('[data-note="Root.md"] .gg-note-card'));
			assert(
				visible() === "",
				"the pin stayed visible over a root-level card",
			);
			hover(hit('[data-folder-frame="Projects"]', 4));
			canvas.dispatchEvent(
				new PointerEvent("pointerleave", { pointerType: "mouse" }),
			);
			assert(
				visible() === "",
				"the pin stayed visible after leaving the graph",
			);
		},
		{
			...folderData,
			notes: [
				...folderData.notes,
				note("Projects/Archive/index.md"),
				note("Root.md"),
			],
		},
	);

	await checkGraph(
		"folder pins highlight branches by full path and overlap independently",
		({ host }) => {
			const parent = folderPin(host, "Projects");
			const child = folderPin(host, "Projects/Archive");
			const empty = folderPin(host, "Projects/Archive/Empty");
			const clear = host.querySelector(".gg-clear-pins");
			const highlighted = () =>
				[
					...host.querySelectorAll(
						"[data-folder-frame].is-pin-highlighted",
					),
				]
					.map((frame) => frame.dataset.folderFrame)
					.join("|");
			const geometry = () =>
				[
					...host.querySelectorAll(
						".gg-stage, [data-folder], [data-note]",
					),
				]
					.map((element) => element.getAttribute("transform"))
					.join("|");
			const before = geometry();
			const branch = "Projects|Projects/Archive|Projects/Archive/Empty";
			const [root, archive, leaf] = branch
				.split("|")
				.map((path) =>
					getComputedStyle(
						host.querySelector(`[data-folder-frame="${path}"]`),
					),
				);
			const idleFill = archive.fill;
			assert(
				parent && child && empty,
				"folders need their own checkboxes",
			);
			parent.closest("label").click();
			assert(
				parent.checked &&
					!child.checked &&
					!empty.checked &&
					highlighted() === branch &&
					clear.getAttribute("aria-disabled") === "false" &&
					!host.querySelector(
						".gg-note.is-active, .gg-edge.is-active",
					),
				"pinning the parent changed a file or missed part of its branch",
			);
			assert(
				root.stroke !== "none" &&
					archive.fill !== idleFill &&
					archive.fill === root.fill &&
					leaf.fill === root.fill &&
					archive.stroke === "none" &&
					leaf.stroke === "none",
				"nested folders should inherit only the pin tint",
			);
			child.click();
			assert(
				child.checked && archive.stroke === "none",
				"overlapping pins drew a second border inside the branch",
			);
			child.click();
			assert(
				highlighted() === branch,
				"unpinning a child lost its inherited highlight",
			);
			child.click();
			parent.click();
			assert(
				highlighted() === "Projects/Archive|Projects/Archive/Empty" &&
					root.stroke === "none" &&
					archive.stroke !== "none" &&
					leaf.stroke === "none",
				"unpinning the parent lost the child's explicit pin",
			);
			child.click();
			assert(
				highlighted() === "" &&
					clear.getAttribute("aria-disabled") === "true" &&
					geometry() === before,
				"unpinning the last folder left highlighting or moved the graph",
			);
		},
		folderData,
	);

	await checkGraph(
		"folder pin colors stay visible across search changes in both themes",
		({ host }) => {
			const parent = folderPin(host, "Projects");
			assert(parent, "folder pin is missing");
			const file = host.querySelector(".gg-note-pin");
			const clear = host.querySelector(".gg-clear-pins");
			const search = host.querySelector(".gg-search");
			const status = host.querySelector(
				'.gg-search-panel [role="status"]',
			);
			const frame = host.querySelector('[data-folder-frame="Projects"]');
			const focusResult = (path) => {
				host.querySelector(
					`.gg-search-result[data-path="${path}"]`,
				).dispatchEvent(
					new PointerEvent("pointermove", {
						bubbles: true,
						pointerType: "mouse",
					}),
				);
			};
			const child = host.querySelector(
				'[data-folder-frame="Projects/Archive"]',
			);
			const query = (value) => {
				search.value = value;
				search.dispatchEvent(new Event("input"));
			};
			for (const light of [false, true]) {
				host.classList.toggle("theme-light", light);

				query("backup");
				const other = host.querySelector(
					'[data-folder-frame="Projects backup"]',
				);
				const normal = getComputedStyle(other).fill;
				focusResult("Projects backup");
				const green = getComputedStyle(other).fill;
				assert(
					green !== normal &&
						getComputedStyle(other).stroke === "none",
					"the focused folder needs only a background",
				);
				const matches = status.textContent;
				parent.click();
				const amber = getComputedStyle(frame).stroke;
				const amberFill = getComputedStyle(frame).fill;
				assert(
					amber !== "none" &&
						amberFill !== green &&
						getComputedStyle(frame).strokeWidth === "3px" &&
						getComputedStyle(frame).opacity === "1" &&
						status.textContent === matches,
					"search dimmed a pinned folder or counted it as a result",
				);
				query("projects");
				assert(
					getComputedStyle(frame).fill === amberFill &&
						getComputedStyle(frame).stroke === amber,
					"matching a pin changed its color before focus",
				);
				focusResult("Projects");
				assert(
					getComputedStyle(frame).stroke === amber &&
						getComputedStyle(frame).fill === green &&
						getComputedStyle(child).fill === amberFill &&
						getComputedStyle(child).stroke === "none",
					"search replaced the pin outline or tinted a nested match",
				);
				query("archive");
				focusResult("Projects/Archive");
				assert(
					getComputedStyle(child).stroke === "none" &&
						getComputedStyle(child).fill === green &&
						getComputedStyle(frame).fill === amberFill &&
						getComputedStyle(frame).stroke === amber,
					"a nested result should only replace its own fill",
				);
				query("index.md");
				assert(
					parent.checked && getComputedStyle(frame).stroke === amber,
					"changing the query lost the pin",
				);
				query("");
				assert(
					parent.checked && getComputedStyle(frame).stroke === amber,
					"clearing the query lost the pin",
				);

				query("projects");
				file.click();
				clear.click();
				assert(
					!parent.checked &&
						!file.checked &&
						clear.getAttribute("aria-disabled") === "true" &&
						search.value === "projects" &&
						getComputedStyle(frame).stroke === "none" &&
						getComputedStyle(frame).fill === normal,
					"clearing mixed pins cleared the query or left a pin outline",
				);
			}
		},
		folderData,
	);

	await checkGraph(
		"folder pin is a native focus stop and survives layout only while its path exists",
		async ({ host, graph }) => {
			const folder = host.querySelector('[data-folder="Projects"]');
			const heading = folder.querySelector('[data-display-mode="full"]');
			const pin = folderPin(host, "Projects");
			assert(pin, "folder pin is missing");
			const box = pin.closest("foreignObject");
			const visible = () => getComputedStyle(box).opacity === "1";
			const clear = host.querySelector(".gg-clear-pins");
			assert(
				pin.getAttribute("aria-label") ===
					"Закрепить папку — Projects" &&
					box.x.baseVal.value < 0 &&
					box.y.baseVal.value < 0 &&
					!visible(),
				"the idle pin needs a name and a placement over the upper-left corner",
			);
			host.scrollIntoView({ block: "center" });
			const corner = box.getBoundingClientRect();
			assert(
				folder.contains(
					document.elementFromPoint(
						corner.left + corner.width / 2,
						corner.top + corner.height / 2,
					),
				),
				"the folder heading has no hit area beneath the idle corner pin",
			);
			heading.focus({ focusVisible: true });
			const stops = [
				...host.querySelectorAll('.gg-canvas [tabindex="0"]'),
			];
			assert(
				stops.length === 6 &&
					stops[0] ===
						folder.querySelector(".gg-folder-grid-toggle") &&
					stops[1] ===
						folder.querySelector(".gg-folder-properties-toggle") &&
					stops[2] === heading &&
					stops[3].dataset.displayMode === "compact" &&
					stops[4].dataset.displayMode === "folded" &&
					stops[5] === pin &&
					visible(),
				"Tab order or focus visibility is wrong",
			);
			pin.focus({ focusVisible: true });
			assert(!pressKey(pin, " "), "the native Space action was canceled");
			assert(
				getComputedStyle(pin.nextElementSibling).outlineStyle ===
					"solid",
				"the focused checkbox has no visible outline",
			);
			pin.dispatchEvent(
				new PointerEvent("pointerdown", {
					bubbles: true,
					button: 0,
					pointerId: 1,
				}),
			);
			pin.click();
			assert(
				!host.querySelector(".gg-canvas.is-dragging") &&
					heading.getAttribute("aria-pressed") === "true",
				"using the pin started a drag or changed folder density",
			);
			const layout = { layoutBalance: 0, blockSpacing: 112 };
			await graph.applyLayoutState(layout, layout, "idle", {
				collapsedFolders: ["Projects"],
				fileSortOrder: "name-desc",
				imagePreviews: false,
			});
			assert(
				pin === folderPin(host, "Projects") &&
					pin.checked &&
					document.activeElement === pin,
				"layout updates replaced the pin or lost its state and focus",
			);
			await withGraph(({ host: secondHost }) => {
				assert(
					!folderPin(secondHost, "Projects").checked,
					"a new graph inherited a folder pin",
				);
			}, folderData);
			pin.focus({ preventScroll: true });
			await graph.setData({ folders: ["Renamed"], notes: [], links: [] });
			assert(
				!folderPin(host, "Renamed").checked &&
					document.activeElement ===
						host.querySelector(".gg-canvas") &&
					clear.getAttribute("aria-disabled") === "true",
				"the old pin survived removal or lost the canvas focus fallback",
			);
		},
		folderData,
	);

	await checkGraph(
		"a pinned compact card's top hit area stays clickable below a hovered card",
		async ({ host, opened }) => {
			host.scrollIntoView({ block: "center" });
			const [upper, lower] = host.querySelectorAll(".gg-note");
			const compact = host.querySelector(
				'.gg-folder-display [data-display-mode="compact"]',
			);
			const full = host.querySelector(
				'.gg-folder-display [data-display-mode="full"]',
			);
			const pin = lower.querySelector(".gg-note-pin");
			const box = pin.closest("foreignObject");
			const checkPin = () => {
				pin.click();
				upper.dispatchEvent(
					new PointerEvent("pointerover", { bubbles: true }),
				);
				const { left, top, width, height } =
					pin.getBoundingClientRect();
				const hit = document.elementFromPoint(
					left + width * 0.7,
					top + height * 0.14,
				);
				assert(hit === pin, "the hovered card intercepted the pin hit");
				hit.click();
				assert(!pin.checked && !opened.path, "the click opened a file");
				upper.dispatchEvent(
					new PointerEvent("pointerout", { bubbles: true }),
				);
			};
			compact.click();
			await settle(host);
			assert(
				lower.classList.contains("is-compact"),
				"folder stayed expanded",
			);
			const compactTop = box.y.baseVal.value;
			checkPin();
			full.click();
			await settle(host);
			assert(
				box.y.baseVal.value < compactTop,
				"expanding did not restore the corner pin position",
			);
			compact.click();
			await settle(host);
			checkPin();
		},
		{
			folders: ["Compact"],
			notes: [note("Compact/one.md"), note("Compact/two.md")],
			links: [],
		},
	);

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
					.map((element) =>
						[
							element.dataset.note,
							element.getAttribute("transform"),
						].join("="),
					)
					.sort()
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

function folderPin(host, path) {
	return host.querySelector(`[data-folder="${path}"] .gg-folder-pin`);
}
