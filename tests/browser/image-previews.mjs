import { assert, note, settle } from "./fixture.mjs";

function imageData(width, height) {
	const canvas = document.createElement("canvas");
	canvas.width = width;
	canvas.height = height;
	const context = canvas.getContext("2d");
	context.fillStyle = "#b45309";
	context.fillRect(0, 0, width, height);
	return canvas.toDataURL();
}

async function waitForImage(image) {
	const deadline = performance.now() + 3000;
	while (image && !image.complete) {
		assert(performance.now() < deadline, "visible preview did not settle");
		await new Promise(requestAnimationFrame);
	}
	await new Promise(requestAnimationFrame);
}

export async function runImagePreviews({ checkGraph }) {
	const images = new Map([
		["large.png", imageData(640, 200)],
		["A/small.png", imageData(24, 12)],
		["A/tall.png", imageData(100, 240)],
		["A/invalid.png", "data:image/png,invalid"],
	]);
	const resolved = [];
	await checkGraph(
		"image cards fit and round previews through density changes",
		async ({ host, graph, opened }) => {
			const card = (path) => host.querySelector(`[data-note="${path}"]`);
			const height = (path) =>
				Number(
					card(path)
						.querySelector(".gg-note-card")
						.getAttribute("height"),
				);
			const preview = (path) =>
				card(path).querySelector(".gg-image-preview");
			const preferences = { layoutBalance: 0, blockSpacing: 112 };
			const select = (enabled, folders = []) =>
				graph.applyLayoutState(preferences, preferences, "idle", {
					collapsedFolders: folders,
					imagePreviews: enabled,
				});
			const edge = host.querySelector(".gg-edge");
			const settings = host.querySelector(".gg-settings-toggle");
			settings.click();
			const toggle = host.querySelector(
				'.gg-settings-panel [role="switch"]',
			);
			assert(
				toggle?.getAttribute("aria-label") ===
					"Отображать превью картинок",
				"missing localized image preview switch",
			);
			assert(
				toggle.getAttribute("aria-checked") === "true" &&
					resolved.includes("large.png") &&
					preview("large.png"),
				"previews did not start enabled",
			);
			toggle.closest("details").open = true;
			graph.setSettingsState(true, true);
			toggle.click();
			assert(
				toggle.getAttribute("aria-checked") === "true",
				"busy switch accepted a change",
			);
			graph.setSettingsState(true, false);
			await select(false);
			assert(
				!preview("large.png"),
				"a saved off preference left a preview",
			);
			const plainRoute = edge.getAttribute("d");
			const link = card("large.png").querySelector(".gg-note-link");
			link.focus();
			await select(true);
			assert(
				toggle.getAttribute("aria-checked") === "true",
				"switch did not reflect the saved preference",
			);
			assert(
				document.activeElement === link,
				"mode change lost card focus",
			);
			settings.click();
			host.scrollIntoView({ block: "start" });
			assert(
				height("large.png") > 100,
				"root image did not span two rows",
			);
			assert(height("A/note.md") === 48, "ordinary note height changed");
			assert(
				edge.getAttribute("d") !== plainRoute,
				"link did not follow the taller card",
			);
			host.querySelector('[aria-label="Вписать граф в окно"]').click();
			for (const path of ["large.png", "A/small.png", "A/tall.png"]) {
				const image = preview(path);
				const pin = card(path).querySelector(".gg-note-pin");
				assert(
					image?.loading === "lazy",
					`missing lazy image for ${path}`,
				);
				assert(
					pin.getBoundingClientRect().bottom <=
						image.parentElement.getBoundingClientRect().top,
					`checkbox overlaps the image at ${path}`,
				);
				pin.click();
				assert(
					pin.checked && opened.path === "",
					`image pin opened ${path}`,
				);
				pin.click();
				await waitForImage(image);
				assert(image.naturalWidth > 0, `failed to decode ${path}`);
				const bounds = image.getBoundingClientRect();
				const area = image.parentElement.getBoundingClientRect();
				const scale = image.closest("foreignObject").getScreenCTM().a;
				const fit = Math.min(
					scale,
					area.width / image.naturalWidth,
					area.height / image.naturalHeight,
				);
				assert(
					Math.abs(bounds.width - image.naturalWidth * fit) < 0.1 &&
						Math.abs(bounds.height - image.naturalHeight * fit) <
							0.1,
					`image does not fit at its original proportions: ${path}`,
				);
				assert(
					Math.abs(
						bounds.left -
							area.left -
							(area.width - bounds.width) / 2,
					) < 0.1 &&
						Math.abs(
							bounds.top -
								area.top -
								(area.height - bounds.height) / 2,
						) < 0.1,
					`image is not centered: ${path}`,
				);
				assert(
					getComputedStyle(image).borderRadius === "4px",
					`image has square corners: ${path}`,
				);
			}
			await waitForImage(preview("A/invalid.png"));
			assert(
				!preview("A/invalid.png"),
				"broken image indicator is visible",
			);
			assert(!preview("A/missing.png"), "missing image has a preview");
			assert(
				card("A/invalid.png").textContent.includes("invalid.png"),
				"missing fallback name",
			);
			assert(
				height("A/invalid.png") === height("large.png"),
				"failed image changed layout",
			);
			const stage = host.querySelector(".gg-stage");
			const canvas = host.querySelector(".gg-canvas");
			const fittedCamera = stage.getAttribute("transform");
			for (const key of ["-", "ArrowRight"]) {
				canvas.dispatchEvent(new KeyboardEvent("keydown", { key }));
			}
			const userCamera = stage.getAttribute("transform");
			assert(
				userCamera !== fittedCamera,
				"camera did not move in fixture",
			);
			const focusedCard =
				card("A/invalid.png").querySelector(".gg-note-link");
			focusedCard.focus({ preventScroll: true });
			assert(
				document.activeElement === focusedCard,
				"image card did not receive focus in fixture",
			);
			const previewRoute = edge.getAttribute("d");
			images.set("A/invalid.png", imageData(120, 60));
			graph.refreshImagePreview("A/invalid.png");
			const recovered = preview("A/invalid.png");
			await waitForImage(recovered);
			assert(
				recovered?.naturalWidth === 120,
				"recoverable image stayed on its fallback",
			);
			assert(
				edge.getAttribute("d") === previewRoute,
				"refreshing an image moved its link",
			);
			assert(
				stage.getAttribute("transform") === userCamera,
				"refreshing an image moved the camera",
			);
			assert(
				document.activeElement === focusedCard,
				"refreshing an image lost card focus",
			);
			preview("A/small.png").click();
			assert(
				opened.path === "A/small.png",
				"click on preview did not open the full path",
			);
			link.dispatchEvent(
				new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
			);
			assert(
				opened.path === "large.png",
				"keyboard did not open the root image",
			);

			host.querySelector(
				'[data-folder="A"] [data-display-mode="compact"]',
			).dispatchEvent(new MouseEvent("click", { bubbles: true }));
			await settle(host);
			assert(
				height("A/small.png") === 24 && !preview("A/small.png"),
				"compacting left an image preview",
			);
			assert(
				preview("large.png"),
				"compacting a folder removed the root preview",
			);
			await select(true);
			assert(
				preview("A/small.png"),
				"expanding the folder did not restore its preview",
			);
			settings.click();
			toggle.focus();
			toggle.click();
			await settle(host);
			assert(
				toggle.getAttribute("aria-checked") === "false",
				"the panel did not turn off previews",
			);
			assert(
				document.activeElement === toggle,
				"switch lost focus after the change",
			);
			assert(
				!host.querySelector(".gg-image-preview"),
				"disabling previews left image elements",
			);
			assert(
				edge.getAttribute("d") === plainRoute,
				"disabling previews did not restore link geometry",
			);
		},
		{
			folders: ["A"],
			notes: [...images.keys(), "A/missing.png", "A/note.md"].map(note),
			links: [{ source: "large.png", target: "A/note.md" }],
		},
		{
			imageResource(path) {
				resolved.push(path);
				return images.get(path);
			},
		},
	);

	const gridImages = new Map([
		["wide.png", imageData(320, 100)],
		["A/tall.png", imageData(100, 240)],
		["A/broken.png", "data:image/png,invalid"],
	]);
	await checkGraph(
		"grid image previews cover both square sizes and fall back when unavailable",
		async ({ host, graph, opened }) => {
			const card = (path) => host.querySelector(`[data-note="${path}"]`);
			const preview = (path) =>
				card(path).querySelector(".gg-image-preview");
			const preferences = { layoutBalance: 0, blockSpacing: 112 };
			const select = (compact, enabled) =>
				graph.applyLayoutState(preferences, preferences, "idle", {
					grid: {
						enabled: true,
						exceptions: [],
						rootCollapsed: compact,
					},
					collapsedFolders: compact ? ["A"] : [],
					imagePreviews: enabled,
				});
			const ready = (path) =>
				card(path).classList.contains("has-grid-image-preview");
			const paths = ["wide.png", "A/tall.png"];
			host.scrollIntoView({ block: "start" });

			for (const compact of [false, true]) {
				await select(compact, true);
				host.querySelector(
					'[aria-label="Вписать граф в окно"]',
				).click();
				for (const path of paths) {
					const image = preview(path);
					await waitForImage(image);
					assert(
						image?.naturalWidth > 0 && ready(path),
						`preview not ready in grid: ${path}`,
					);
					const frame = card(path).querySelector(".gg-note-card");
					const box = image.closest("foreignObject");
					const expandedSize = path === "wide.png" ? 88 : 120;
					const style = getComputedStyle(image);
					assert(
						box.x.baseVal.value === 0 &&
							box.y.baseVal.value === 0 &&
							box.width.baseVal.value ===
								frame.width.baseVal.value &&
							box.height.baseVal.value ===
								frame.height.baseVal.value &&
							image.width === box.width.baseVal.value &&
							image.height === box.height.baseVal.value &&
							frame.width.baseVal.value ===
								(compact ? 63 : expandedSize) &&
							box.nextElementSibling === frame &&
							style.objectFit === "cover" &&
							style.objectPosition === "50% 50%" &&
							image.loading === "lazy",
						`preview did not cover the square under its outline: ${path}`,
					);
					assert(
						getComputedStyle(
							card(path).querySelector(".gg-note-icon"),
						).display === "none" &&
							getComputedStyle(
								card(path).querySelector(".gg-note-label"),
							).display === "none" &&
							card(path)
								.querySelector(".gg-note-link")
								.getAttribute("aria-label")
								.includes(path),
						`full-card preview obscured the file name or fallback contents: ${path}`,
					);
				}
				await waitForImage(preview("A/broken.png"));
				assert(
					!preview("A/broken.png") &&
						!ready("A/broken.png") &&
						!preview("A/missing.png") &&
						!ready("A/missing.png") &&
						getComputedStyle(
							card("A/broken.png").querySelector(".gg-note-icon"),
						).display !== "none",
					"missing or broken image removed the ordinary card fallback",
				);
			}

			const portrait = card("A/tall.png");
			const bounds = portrait
				.querySelector(".gg-note-card")
				.getBoundingClientRect();
			const hit = document.elementFromPoint(
				bounds.left + bounds.width / 2,
				bounds.top + bounds.height / 2,
			);
			assert(
				hit?.closest("[data-note]") === portrait,
				"preview blocked the card hit target",
			);
			hit.dispatchEvent(new MouseEvent("click", { bubbles: true }));
			assert(
				opened.path === "A/tall.png",
				"clicking the grid preview did not open the file",
			);

			const edge = host.querySelector(".gg-edge");
			const route = edge.getAttribute("d");
			gridImages.set("A/broken.png", imageData(30, 60));
			graph.refreshImagePreview("A/broken.png");
			await waitForImage(preview("A/broken.png"));
			assert(
				ready("A/broken.png") &&
					preview("A/broken.png").naturalWidth === 30,
				"refresh did not recover a grid preview",
			);

			await select(true, false);
			assert(
				!host.querySelector(".gg-image-preview") &&
					getComputedStyle(portrait.querySelector(".gg-note-icon"))
						.display !== "none" &&
					edge.getAttribute("d") === route,
				"turning off a grid preview did not restore the icon with the same geometry",
			);
			await select(true, true);
			await waitForImage(preview("A/tall.png"));
			assert(
				ready("A/tall.png") && edge.getAttribute("d") === route,
				"enabling previews in the same grid lost the image or moved the edge",
			);
		},
		{
			folders: ["A"],
			notes: [...gridImages.keys(), "A/missing.png", "A/note.md"].map(
				note,
			),
			links: [{ source: "wide.png", target: "A/tall.png" }],
		},
		{ imageResource: (path) => gridImages.get(path) },
	);
}
