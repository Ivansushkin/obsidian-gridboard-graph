import { GraphRenderer } from "../../src/renderer.ts";
import { getTranslator } from "../../src/i18n.ts";
import { assert, note, settle } from "./fixture.mjs";

export async function runViewport({ check, checkGraph }) {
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
					Number(folder("C/Other").getAttribute("width")) === 560,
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
