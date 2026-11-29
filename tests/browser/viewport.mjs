import { GraphRenderer } from "../../src/renderer.ts";
import { getTranslator } from "../../src/i18n.ts";
import { assert, note, pressKey, settle } from "./fixture.mjs";

export async function runViewport({ check, checkGraph }) {
	await checkGraph(
		"creation waits for layout, then fits and briefly highlights its own card",
		async ({ host, graph }) => {
			const old = host.querySelector('[data-note="Old.md"]');
			old.querySelector('input[type="checkbox"]').click();
			const stage = host.querySelector(".gg-stage");
			const updating = graph.setData({
				folders: ["Far/Nested"],
				notes: [note("Old.md"), note("Far/Nested/New.md")],
				links: [],
			});
			graph.captureCreationReveal()({
				kind: "file",
				path: "Far/Nested/New.md",
			});
			await updating;
			const created = host.querySelector(
				'[data-note="Far/Nested/New.md"]',
			);
			const fitted = stage.getAttribute("transform");
			assert(
				created.classList.contains("is-active"),
				"created file never lit up",
			);
			assert(
				!created.querySelector('input[type="checkbox"]').checked &&
					old.querySelector('input[type="checkbox"]').checked,
				"creation changed user pins",
			);
			const card = created.getBoundingClientRect();
			const canvas = host
				.querySelector(".gg-canvas")
				.getBoundingClientRect();
			assert(
				card.left >= canvas.left &&
					card.right <= canvas.right &&
					card.top >= canvas.top &&
					card.bottom <= canvas.bottom,
				"created card was outside the viewport",
			);
			await new Promise((resolve) => setTimeout(resolve, 650));
			assert(
				created.classList.contains("is-active"),
				"creation highlight ended early",
			);
			const expires = performance.now() + 1200;
			while (
				created.classList.contains("is-active") &&
				performance.now() < expires
			) {
				await new Promise(requestAnimationFrame);
			}
			if (
				matchMedia("(prefers-reduced-motion: no-preference)").matches &&
				typeof SVGElement.prototype.moveBefore === "function"
			) {
				assert(
					created.getAnimations().length > 0,
					"created file jumped to its dimmed layer",
				);
			}
			assert(
				!created.classList.contains("is-active") &&
					old.classList.contains("is-active"),
				"only the creation highlight should expire",
			);
			assert(
				stage.getAttribute("transform") === fitted,
				"expiry moved the camera",
			);
		},
		{ folders: [], notes: [note("Old.md")], links: [] },
	);

	await checkGraph(
		"the latest creation fits its full folder and manual zoom cancels a waiting reveal",
		async ({ host, graph }) => {
			const stage = host.querySelector(".gg-stage");
			const data = {
				folders: ["A/Nested", "Other"],
				notes: [
					note("A/Nested/one.md"),
					note("A/two.md"),
					note("Other/three.md"),
				],
				links: [],
			};
			const updating = graph.setData(data);
			const older = graph.captureCreationReveal();
			graph.captureCreationReveal()({ kind: "folder", path: "A" });
			older({ kind: "file", path: "Other/three.md" });
			await updating;
			const frame = host.querySelector('[data-folder-frame="A"]');
			const child = host.querySelector('[data-folder-frame="A/Nested"]');
			const view = host.querySelector(".gg-canvas");
			const bounds = view.getBoundingClientRect();
			const rect = frame.getBoundingClientRect();
			assert(
				frame.classList.contains("is-pin-highlighted") &&
					child.classList.contains("is-pin-highlighted"),
				"folder emphasis did not cover its branch",
			);
			assert(
				rect.left >= bounds.left &&
					rect.right <= bounds.right &&
					rect.top >= bounds.top &&
					rect.bottom <= bounds.bottom,
				"folder fit cut off part of the frame",
			);
			assert(
				!host.querySelector(".gg-note.is-active") &&
					host.querySelector(".gg-fit-pins").hidden,
				"an older creation or a pin remained active",
			);
			host.style.display = "none";
			await new Promise((resolve) =>
				requestAnimationFrame(() => requestAnimationFrame(resolve)),
			);
			assert(
				!frame.classList.contains("is-pin-highlighted"),
				"hiding the scene did not clear the creation",
			);
			host.style.display = "";
			const slowCreation = graph.captureCreationReveal();
			const next = graph.setData({
				...data,
				notes: [...data.notes, note("Later.md")],
			});
			graph.captureCreationReveal()({ kind: "file", path: "Later.md" });
			host.querySelector('[aria-label="Уменьшить"]').click();
			const manual = stage.getAttribute("transform");
			await next;
			slowCreation({ kind: "file", path: "Later.md" });
			assert(
				!host
					.querySelector('[data-note="Later.md"]')
					.classList.contains("is-active"),
				"manual zoom did not cancel a waiting creation",
			);
			assert(
				stage.getAttribute("transform") === manual,
				"waiting creation overrode the manual view",
			);
		},
	);

	await checkGraph(
		"Fit pins shares the Fit frame and centers a dot in the folder pin color",
		({ host }) => {
			host.querySelector(".gg-folder-pin").click();
			const button = host.querySelector(".gg-fit-pins");
			const frame = button.querySelector("svg path");
			const dot = button.querySelector("svg circle");
			const regularFrame =
				button.previousElementSibling.querySelector("svg path");
			assert(dot, "Fit pins needs a circular center");
			assert(
				frame.getAttribute("d") === regularFrame.getAttribute("d"),
				"the two Fit buttons have different frames",
			);
			const center = (element) => {
				const { x, y, width, height } = element.getBoundingClientRect();
				return { x: x + width / 2, y: y + height / 2 };
			};
			const target = center(button);
			for (const element of [frame, dot]) {
				const { x, y } = center(element);
				assert(
					Math.abs(x - target.x) < 0.01 &&
						Math.abs(y - target.y) < 0.01,
					"a part of the icon is off-center",
				);
			}
			const folder = host.querySelector(".gg-folder-frame");
			for (const light of [false, true]) {
				host.classList.toggle("theme-light", light);
				const color = getComputedStyle(folder).stroke;
				const { fill, stroke } = getComputedStyle(dot);
				assert(
					color !== "none" && fill === color && stroke === "none",
					"the dot should use the folder pin fill in both themes",
				);
			}
		},
		{ folders: ["Empty"], notes: [], links: [] },
	);

	await checkGraph(
		"Fit pins centers the selected cards and full folder frames",
		async ({ host, graph }) => {
			const fit = host.querySelector(".gg-fit-pins");
			assert(fit && fit.hidden, "Fit pins must start hidden");
			const fitAll = host.querySelector(
				'[aria-label="Вписать граф в окно"]',
			);
			const stage = host.querySelector(".gg-stage");
			const card = (path) => host.querySelector(`[data-note="${path}"]`);
			const file = card("Far/preview.png");
			const folder = host.querySelector('[data-folder="A"]');
			const empty = host.querySelector('[data-folder="Only empty"]');
			const folderFrame = (path) =>
				host.querySelector(`[data-folder-frame="${path}"]`);
			const pin = (element) =>
				element.querySelector('input[type="checkbox"]');
			const pinBox = (element) => pin(element).closest("foreignObject");
			const frame = file.querySelector(".gg-note-card");
			const preferences = { layoutBalance: 0, blockSpacing: 112 };
			await graph.applyLayoutState(preferences, preferences, "idle", {
				imagePreviews: true,
			});
			assert(
				file.querySelector(".gg-image-preview"),
				"fixture needs an image preview card",
			);
			fitAll.click();
			const transform = () => stage.getAttribute("transform");
			const whole = transform();
			const assertFit = (elements, fillsViewport = false) => {
				const axis = (edge, calc) =>
					calc(
						...elements.map(
							(element) => element.getBoundingClientRect()[edge],
						),
					);
				const left = axis("left", Math.min);
				const right = axis("right", Math.max);
				const top = axis("top", Math.min);
				const bottom = axis("bottom", Math.max);
				const viewport = host
					.querySelector(".gg-canvas")
					.getBoundingClientRect();
				const safeRight = host
					.querySelector(".gg-zoom-controls")
					.getBoundingClientRect().left;
				const safeTop = host
					.querySelector(".gg-search-panel")
					.getBoundingClientRect().bottom;
				assert(
					left >= viewport.left &&
						right <= safeRight &&
						top >= safeTop &&
						bottom <= viewport.bottom &&
						Math.abs(left + right - viewport.left - safeRight) <
							1 &&
						Math.abs(top + bottom - safeTop - viewport.bottom) < 1,
					"pinned bounds were cropped or off-center",
				);
				if (fillsViewport) {
					const occupancy = Math.max(
						(right - left) / (safeRight - viewport.left),
						(bottom - top) / (viewport.bottom - safeTop),
					);
					assert(
						occupancy >= 0.899,
						"the pinned folder left too much unused space",
					);
				}
			};
			pin(file).click();
			assert(
				!fit.hidden &&
					fit.previousElementSibling === fitAll &&
					transform() === whole,
				"pinning should reveal the button without moving the camera",
			);
			fit.click();
			assert(
				stage.getScreenCTM().a === 1 && transform() !== whole,
				"a single small card should fit at 100%",
			);
			assertFit([frame, pinBox(file)]);
			pin(file).click();
			pin(folder).click();
			fit.click();
			assertFit(
				[folderFrame("A"), pinBox(folder), folderFrame("A/Child")],
				true,
			);
			pin(folder).click();
			pin(empty).click();
			fit.click();
			assertFit([folderFrame("Only empty"), pinBox(empty)], true);
			const enlarged = stage.getScreenCTM().a;
			assert(
				enlarged > 2.5,
				"the empty folder fixture should exceed the manual zoom limit",
			);
			host.querySelector('[aria-label="Увеличить"]').click();
			assert(
				stage.getScreenCTM().a === enlarged,
				"zooming in reduced the fitted scale",
			);
			host.querySelector('[aria-label="Уменьшить"]').click();
			assert(
				Math.abs(stage.getScreenCTM().a - enlarged / 1.2) < 0.001,
				"zooming out jumped to the manual zoom limit",
			);
			host.querySelector('[aria-label="Увеличить"]').click();
			assert(
				Math.abs(stage.getScreenCTM().a - enlarged) < 0.001,
				"zooming back in did not restore the fitted scale",
			);
			const search = host.querySelector(".gg-search");
			search.value = "unrelated";
			search.dispatchEvent(new Event("input"));
			pressKey(search, "Enter");
			fitAll.click();
			search.focus();
			pressKey(search, "Escape");
			host.querySelector('[aria-label="Уменьшить"]').click();
			host.querySelector('[aria-label="Увеличить"]').click();
			assert(
				Math.abs(stage.getScreenCTM().a - enlarged) < 0.001,
				"restoring the camera from search lost the fitted zoom limit",
			);
			pin(empty).click();
			pin(file).click();
			pin(folder).click();
			search.value = "unrelated";
			search.dispatchEvent(new Event("input"));
			fit.click();
			assertFit(
				[frame, pinBox(file), folderFrame("A"), pinBox(folder)],
				true,
			);
			assert(
				pin(file).checked &&
					pin(folder).checked &&
					search.value === "unrelated",
				"Fit pins changed search or pin state",
			);
			fitAll.click();
			assert(
				transform() === whole,
				"ordinary Fit changed its whole-graph behavior",
			);
			host.querySelector(".gg-canvas").dispatchEvent(
				new WheelEvent("wheel", { deltaY: -2000, cancelable: true }),
			);
			assert(
				stage.getScreenCTM().a === 2.5,
				"ordinary Fit retained the enlarged folder's zoom limit",
			);
			const pending = graph.setLayoutBalance(-100);
			assert(
				host.querySelector(".gg-canvas").getAttribute("aria-busy") ===
					"true",
				"fixture needs an in-flight layout",
			);
			fit.click();
			await pending;
			assertFit(
				[frame, pinBox(file), folderFrame("A"), pinBox(folder)],
				true,
			);
		},
		{
			folders: ["A/Child", "Only empty"],
			notes: [
				note("A/Child/index.md"),
				note("Far/preview.png"),
				note("Unrelated.md"),
			],
			links: [{ source: "Far/preview.png", target: "Unrelated.md" }],
		},
		{
			imageResource: () =>
				"data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
		},
	);

	await checkGraph(
		"the Fit pins button is reachable in a short pane and hides with focus recovery",
		async ({ host, graph }) => {
			host.style.cssText = "width:300px;height:140px";
			const fit = host.querySelector(".gg-fit-pins");
			const fitAll = host.querySelector(
				'[aria-label="Вписать граф в окно"]',
			);
			const zoom = host.querySelector(".gg-zoom-controls");
			const pin = host.querySelector(
				'[data-folder="Empty"] .gg-folder-pin',
			);
			const visible = () => fit.getClientRects().length > 0;
			assert(fit && !visible(), "Fit pins occupies space without pins");
			pin.click();
			fit.focus();
			const fitBounds = fit.getBoundingClientRect();
			const viewport = host
				.querySelector(".gg-viewport")
				.getBoundingClientRect();
			assert(
				visible() &&
					document.activeElement === fit &&
					fitBounds.top >= zoom.getBoundingClientRect().top &&
					fitBounds.bottom <=
						Math.min(
							viewport.bottom,
							zoom.getBoundingClientRect().bottom,
						) +
							0.5,
				"Fit pins cannot be reached or is clipped in a short pane",
			);
			fit.click();
			host.querySelector(".gg-clear-pins").click();
			assert(
				!visible() &&
					document.activeElement === fitAll &&
					fitAll.getBoundingClientRect().bottom <=
						zoom.getBoundingClientRect().bottom + 0.5 &&
					zoom.getBoundingClientRect().bottom <=
						viewport.bottom + 0.5,
				"clearing the last pin did not hide the button and restore focus",
			);
			pin.click();
			fit.focus();
			await graph.setData({ folders: ["Renamed"], notes: [], links: [] });
			assert(
				!visible() && document.activeElement === fitAll,
				"deleting the last pinned path left the action visible or focus lost",
			);
		},
		{ folders: ["Empty"], notes: [], links: [] },
	);

	await checkGraph(
		"Fit pins uses the space below a settings panel in a narrow tall pane",
		({ host }) => {
			host.style.cssText = "width:300px;height:1400px";
			host.querySelector(".gg-note-pin").click();
			host.querySelector(".gg-settings-toggle").click();
			host.querySelector(".gg-fit-pins").click();
			const panel = host
				.querySelector(".gg-settings-panel")
				.getBoundingClientRect();
			const card = host
				.querySelector(".gg-note-card")
				.getBoundingClientRect();
			const canvas = host
				.querySelector(".gg-canvas")
				.getBoundingClientRect();
			assert(
				card.width > 190 &&
					card.top > panel.bottom &&
					card.bottom <= canvas.bottom,
				"the camera used a sliver beside Settings instead of the open canvas below it",
			);
		},
		{ folders: [], notes: [note("A.md")], links: [] },
	);

	await checkGraph(
		"the clicked folder header stays in place when packing moves its block",
		async ({ host, graph }) => {
			const folders = ["A/history", "B"];
			await graph.setData({
				folders,
				notes: folders.flatMap((path) =>
					Array.from({ length: 4 }, (_, i) =>
						note(`${path}/${i}.md`),
					),
				),
				links: [],
			});
			const folder = host.querySelector('[data-folder="A/history"]');
			const button = folder.querySelector(".gg-folder-toggle");
			const stage = host.querySelector(".gg-stage");
			const canvas = host.querySelector(".gg-canvas");
			canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "+" }));
			const position = () => button.getBoundingClientRect();
			const original = position();
			const world = folder.getAttribute("transform");
			const zoom = stage.getScreenCTM().a;
			for (const expanded of [false, true]) {
				button.click();
				await settle(host);
				assert(
					button.getAttribute("aria-expanded") === String(expanded),
					"folder did not toggle",
				);
				assert(
					(folder.getAttribute("transform") === world) === expanded,
					"fixture must move and restore the folder in world space",
				);
				assert(
					Math.abs(position().right - original.right) < 0.1 &&
						Math.abs(position().top - original.top) < 0.1,
					"folder header jumped on screen",
				);
				assert(
					stage.getScreenCTM().a === zoom,
					"folder toggle changed zoom",
				);
			}
			button.click();
			canvas.dispatchEvent(
				new KeyboardEvent("keydown", { key: "ArrowRight" }),
			);
			const manual = stage.getAttribute("transform");
			await settle(host);
			assert(
				stage.getAttribute("transform") === manual,
				"late calculation overrode manual navigation",
			);
			// An external settings update reverses the next local click before its worker responds.
			const sliders = { layoutBalance: 0, blockSpacing: 112 };
			button.click();
			await graph.applyLayoutState(sliders, sliders, "idle", {
				collapsedFolders: ["A/history"],
			});
			await graph.applyLayoutState(sliders, sliders, "idle", {
				collapsedFolders: [],
			});
			assert(
				stage.getAttribute("transform") === manual,
				"a cancelled click moved a later external update",
			);
			button.click();
			await graph.setLayoutBalance(100);
			const fitted = stage.getAttribute("transform");
			canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "0" }));
			assert(
				stage.getAttribute("transform") === fitted,
				"a pending folder anchor swallowed a newer fit",
			);
		},
	);
	await check(
		"zero spacing fits backward side arrows without cropping them",
		async () => {
			const container = document.createElement("div");
			container.style.cssText = "width:632px;height:400px";
			document.body.append(container);
			const renderer = new GraphRenderer(
				container,
				{ open() {} },
				getTranslator("en", "en"),
			);
			try {
				container.style.display = "none";
				await renderer.setBlockSpacing(0);
				await renderer.setData({
					folders: ["A"],
					notes: [note("A/a.md"), note("A/b.md")],
					links: [{ source: "A/b.md", target: "A/a.md" }],
				});
				container.style.display = "block";
				renderer.resize();
				for (const spacing of [0, 4, 112]) {
					await renderer.setBlockSpacing(spacing);
					const viewport = container
						.querySelector(".gg-canvas")
						.getBoundingClientRect();
					const edge = container
						.querySelector(".gg-edge")
						.getBoundingClientRect();
					assert(
						edge.right <= viewport.right - 39.9,
						`${spacing}px: fitted side arrow lost the camera margin`,
					);
				}
			} finally {
				renderer.dispose();
				container.remove();
			}
		},
	);

	await checkGraph(
		"Fit also works when an empty mounted view later receives only folders",
		async ({ host, graph }) => {
			await graph.setData({
				folders: ["Empty/Child"],
				notes: [],
				links: [],
			});
			host.querySelector(
				'button[aria-label="Вписать граф в окно"]',
			).click();
			const svg = host
				.querySelector(".gg-canvas")
				.getBoundingClientRect();
			const frame = host
				.querySelector('[data-folder-frame="Empty"]')
				.getBoundingClientRect();
			assert(
				frame.width > 0 &&
					frame.left >= svg.left &&
					frame.right <= svg.right + 0.01,
				"folder-only Fit is skipped",
			);
		},
		null,
	);

	await checkGraph(
		"Fit uses the full canvas when the toolbar wraps past the pane",
		({ host }) => {
			host.style.cssText = "width:220px;height:140px";
			const viewport = host
				.querySelector(".gg-canvas")
				.getBoundingClientRect();
			const searchPanel = host.querySelector(".gg-search-panel");
			assert(
				searchPanel.getBoundingClientRect().bottom >= viewport.bottom,
				"test toolbar does not cover the full canvas height",
			);
			const stage = host.querySelector(".gg-stage");
			host.querySelector('[aria-label="Увеличить"]').click();
			const before = stage.getAttribute("transform");
			host.querySelector('[aria-label="Вписать граф в окно"]').click();
			assert(
				stage.getAttribute("transform") !== before,
				"Fit left the camera unchanged",
			);
			for (const item of host.querySelectorAll(
				".gg-folder-frame, .gg-note-card",
			)) {
				const box = item.getBoundingClientRect();
				assert(
					box.width > 0 &&
						box.height > 0 &&
						box.left >= viewport.left &&
						box.right <= viewport.right &&
						box.top >= viewport.top &&
						box.bottom <= viewport.bottom,
					"Fit cropped graph content",
				);
			}
		},
	);

	await checkGraph(
		"compact folder frames fill gaps and resize preserves scene geometry",
		async ({ host, graph }) => {
			await graph.setLayoutBalance(-50);
			await graph.setData({
				folders: [],
				notes: [
					...Array.from({ length: 9 }, (_, i) => note(`A/${i}.md`)),
					note("B/one.md"),
					note("C/Nested/one.md"),
					note("C/Other/Deep/one.md"),
					note("D/one.md"),
				],
				links: [{ source: "A/0.md", target: "A/1.md" }],
			});
			const folder = (path) =>
				host.querySelector(`[data-folder-frame="${path}"]`);
			const top = (path) =>
				folder(path).transform.baseVal.consolidate().matrix.f;
			const bottom = (path) =>
				top(path) + Number(folder(path).getAttribute("height"));
			assert(
				folder("D").transform.baseVal.consolidate().matrix.e ===
					folder("B").transform.baseVal.consolidate().matrix.e &&
					top("D") >= bottom("B") &&
					bottom("D") <= bottom("A"),
				"small block did not fill the gap below B beside the tall A block",
			);
			assert(
				Number(folder("C/Nested").getAttribute("width")) === 236 &&
					Number(folder("C/Other").getAttribute("width")) === 524,
				"nested frames stretched to the parent width",
			);
			const elements = [...host.querySelectorAll(".gg-note, .gg-folder")];
			const transforms = elements.map((element) =>
				element.getAttribute("transform"),
			);
			const camera = host
				.querySelector(".gg-stage")
				.getAttribute("transform");
			const originalWidth = host.style.width;
			host.style.width = "480px";
			try {
				graph.resize();
				assert(
					elements.every(
						(element, index) =>
							element.getAttribute("transform") ===
							transforms[index],
					),
					"resize rearranged the scene",
				);
				assert(
					host
						.querySelector(".gg-stage")
						.getAttribute("transform") === camera,
					"resize reset the camera",
				);
				host.querySelector(
					'[aria-label="Вписать граф в окно"]',
				).click();
				assert(
					folder("A").getBoundingClientRect().top >=
						host
							.querySelector(".gg-search-panel")
							.getBoundingClientRect().bottom,
					"Fit placed the graph under the wrapped toolbar",
				);
			} finally {
				host.style.width = originalWidth;
			}
		},
	);
}
