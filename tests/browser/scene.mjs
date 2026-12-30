import {
	withGraph,
	finishHighlights,
	isolatedNotes,
	noteOpacity,
	assert,
	fixture,
	note,
	sceneChanges,
	settle,
} from "./fixture.mjs";

export async function runScene({ checkGraph }) {
	let releaseOnHide;
	let previews = 0;

	await checkGraph(
		"ordinary pointer movement repairs missed exits without repeating previews",
		async ({ host }) => {
			const svg = host.querySelector(".gg-canvas");
			const first = host.querySelector('[data-note="Folder/N0.md"]');
			const send = (el, type, id = 1, pointerType = "mouse") =>
				el.dispatchEvent(
					new PointerEvent(type, {
						bubbles: true,
						pointerType,
						pointerId: id,
					}),
				);
			for (const type of [
				"pointermove",
				"pointerleave",
				"pointercancel",
			]) {
				send(first, "pointerover");
				send(first.querySelector(".gg-note-card"), "pointermove");
				send(first, "pointerout", 2, "touch");
				assert(
					first.classList.contains("is-active"),
					"another pointer cancelled hover",
				);
				send(svg, type);
				assert(
					!host.querySelector(".gg-note.is-active"),
					"hover survived " + type,
				);
			}
			send(first, "pointerover", 2, "touch");
			await finishHighlights(host);
			assert(
				[...host.querySelectorAll(".gg-note")].every(
					(card) => noteOpacity(card) === 1,
				),
				"touch left the graph dim",
			);
			assert(previews === 3, "duplicated or missing preview");
		},
		isolatedNotes,
		{
			hover() {
				previews++;
			},
		},
	);

	await checkGraph(
		"a second board and a document exit recover a missed SVG leave",
		async ({ host }) =>
			withGraph(async ({ host: other }) => {
				const first = host.querySelector(".gg-note");
				const second = other.querySelector(".gg-note");
				const send = (el, type) =>
					el.dispatchEvent(
						new PointerEvent(type, {
							bubbles: type !== "pointerleave",
							pointerId: 5,
							pointerType: "mouse",
						}),
					);
				send(first, "pointerover");
				send(second, "pointermove");
				assert(
					!first.matches(".is-active") &&
						second.matches(".is-active"),
					"both boards retained hover",
				);
				send(document.documentElement, "pointerleave");
				assert(
					!second.matches(".is-active"),
					"window exit did not clear the board",
				);
			}, isolatedNotes),
		isolatedNotes,
	);
	await checkGraph(
		"moving a held menu to another document discards callbacks from its former owner",
		({ host, graph }) => {
			const frame = document.body.appendChild(
				document.createElement("iframe"),
			);
			const parent = host.parentElement;
			const card = host.querySelector(".gg-note");
			try {
				card.dispatchEvent(
					new PointerEvent("pointerover", { bubbles: true }),
				);
				card.dispatchEvent(
					new MouseEvent("contextmenu", {
						bubbles: true,
						cancelable: true,
						button: 2,
					}),
				);
				assert(
					host.querySelector(".is-hover-held"),
					"missing menu hold",
				);
				frame.contentDocument.body.append(host);
				graph.resize();
				assert(
					!host.querySelector(".is-hover-held,.gg-note.is-active"),
					"transferred hover survived",
				);
				card.dispatchEvent(
					new PointerEvent("pointerover", { bubbles: true }),
				);
				window.dispatchEvent(new Event("blur"));
				releaseOnHide();
				assert(
					card.matches(".is-active"),
					"a former window cleared the current hover",
				);
			} finally {
				parent.append(host);
				frame.remove();
			}
		},
		isolatedNotes,
		{
			contextMenu: (_, anchor) => {
				releaseOnHide = anchor.holdHover();
			},
		},
	);
	await checkGraph(
		"window blur clears hover even if menu hide runs later",
		({ host }) => {
			host.scrollIntoView({ block: "center" });
			const first = host.querySelector(".gg-note");
			const box = first
				.querySelector(".gg-note-card")
				.getBoundingClientRect();
			first.dispatchEvent(
				new PointerEvent("pointerover", { bubbles: true }),
			);
			first.dispatchEvent(
				new MouseEvent("contextmenu", {
					bubbles: true,
					button: 2,
					clientX: box.left + box.width / 2,
					clientY: box.top + box.height / 2,
					cancelable: true,
				}),
			);
			window.dispatchEvent(new Event("blur"));
			releaseOnHide();
			assert(
				!host.querySelector(".is-active,.is-hover-held"),
				"blur restored the menu hover",
			);
		},
		isolatedNotes,
		{
			contextMenu: (_, anchor) => {
				releaseOnHide = anchor.holdHover();
			},
		},
	);

	await checkGraph(
		"hiding a pane cancels stale hover without clearing pins",
		async ({ host }) => {
			const [a, b] = host.querySelectorAll(".gg-note");
			const pin = b.querySelector(".gg-note-pin");
			pin.click();
			a.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
			assert(a.matches(".is-active"), "missing hover");
			host.style.display = "none";
			await new Promise(requestAnimationFrame);
			await new Promise(requestAnimationFrame);
			host.style.display = "";
			await finishHighlights(host);
			assert(
				!a.matches(".is-active") &&
					pin.checked &&
					b.matches(".is-active"),
				"hidden tab retained hover or lost pins",
			);
		},
		isolatedNotes,
	);
	await checkGraph(
		"a menu callback cannot reclaim another keyboard target",
		({ host }) => {
			const [a, b] = host.querySelectorAll(".gg-note-link");
			a.focus();
			a.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "ContextMenu",
					bubbles: true,
				}),
			);
			b.focus();
			releaseOnHide();
			assert(
				document.activeElement === b,
				"stale menu stole focus from next link",
			);
		},
		isolatedNotes,
		{
			contextMenu: (_, anchor) => {
				releaseOnHide = anchor.keyboard.restore;
			},
		},
	);
	await checkGraph(
		"the split outline tracks one card across layout changes without activating its links",
		async ({ host, graph }) => {
			const stage = host.querySelector(".gg-stage");
			const camera = stage.getAttribute("transform");
			const card = (path) =>
				host.querySelector(`[data-note="${path}"] .gg-note-card`);
			const first = "A/one.md";
			const second = "A/B/two.md";
			const fill = getComputedStyle(card(first)).fill;
			const originalStroke = getComputedStyle(card(first)).stroke;
			graph.setSplitFile(first);
			const outline = host.querySelector(".gg-split-outline");
			const coversBorder = (path) => {
				const frame = card(path);
				const style = getComputedStyle(outline);
				const matrix = outline.getScreenCTM();
				const box = frame.getBoundingClientRect();
				const outer = outline.getBoundingClientRect();
				const half = Number.parseFloat(style.strokeWidth) / 2;
				return (
					getComputedStyle(frame).stroke === style.stroke &&
					outer.left + half * matrix.a >= box.left - 0.01 &&
					outer.top + half * matrix.d >= box.top - 0.01 &&
					outer.right - half * matrix.a <= box.right + 0.01 &&
					outer.bottom - half * matrix.d <= box.bottom + 0.01
				);
			};
			const surrounds = (path) => {
				const box = card(path).getBoundingClientRect();
				const outer = outline.getBoundingClientRect();
				return (
					outer.left < box.left &&
					outer.right > box.right &&
					outer.top < box.top &&
					outer.bottom > box.bottom
				);
			};
			const style = getComputedStyle(outline);
			assert(
				style.stroke !== originalStroke && coversBorder(first),
				"the file-type border is visible inside the split outline",
			);
			assert(
				surrounds(first) &&
					style.fill === "none" &&
					style.stroke !== "none" &&
					style.pointerEvents === "none" &&
					getComputedStyle(card(first)).fill === fill,
				"the outline must be external, transparent and inert",
			);
			assert(
				!host.querySelector(
					".gg-note.is-active, .gg-edge.is-active, .gg-note.is-pinned",
				) && stage.getAttribute("transform") === camera,
				"a split file changed pins, links or camera",
			);
			graph.setSplitFile(second);
			assert(
				surrounds(second) &&
					host.querySelectorAll(".gg-split-outline").length === 1,
				"switching tabs left an old outline",
			);
			const display = (mode) =>
				host
					.querySelector(
						`[data-folder="A/B"] [data-display-mode="${mode}"]`,
					)
					.click();
			display("folded");
			await settle(host);
			assert(!outline.isConnected, "a folded card kept its outline");
			display("compact");
			await settle(host);
			assert(
				surrounds(second) && coversBorder(second),
				"the compact card lost its continuous outline after unfolding",
			);
			host.querySelector(".gg-grid-toggle").click();
			await settle(host);
			assert(
				surrounds(second),
				"the outline did not resize with the grid",
			);
			const search = host.querySelector(".gg-search");
			search.value = "one";
			search.dispatchEvent(new Event("input", { bubbles: true }));
			assert(
				surrounds(second) &&
					!outline.closest(".gg-notes") &&
					!card(second).closest(".is-match"),
				"search moved the outline into a dimmed layer or marked the file as a match",
			);
			search.value = "";
			search.dispatchEvent(new Event("input", { bubbles: true }));
			const pin = card(second)
				.closest(".gg-note")
				.querySelector(".gg-note-pin");
			pin.click();
			assert(
				coversBorder(second),
				"pinning exposed the original grid card border",
			);
			graph.setSplitFile();
			await Promise.all(
				card(second)
					.getAnimations()
					.map((animation) => animation.finished),
			);
			assert(
				!outline.isConnected &&
					getComputedStyle(card(second)).stroke === originalStroke &&
					pin.checked &&
					host.querySelector(".gg-edge.is-active"),
				"closing the split disturbed the pin",
			);
		},
	);

	await checkGraph(
		"bulk density compacts root-only lists and stays selected when switching layouts",
		async ({ host }) => {
			const density = host.querySelector(".gg-density-panel");
			const full = density.querySelector('[data-display-mode="full"]');
			const compact = density.querySelector(
				'[data-display-mode="compact"]',
			);
			const hide = density.querySelector('[data-display-mode="folded"]');
			const grid = host.querySelector(".gg-grid-toggle");
			const card = host.querySelector(
				'[data-note="Root.md"] .gg-note-card',
			);
			assert(
				full.getAttribute("aria-pressed") === "true" &&
					compact.getAttribute("aria-disabled") === "false" &&
					hide.getAttribute("aria-disabled") === "true",
				"a root-only list must offer density but disable hiding",
			);
			compact.click();
			await settle(host);
			assert(
				card.height.baseVal.value === 24 &&
					compact.getAttribute("aria-pressed") === "true",
				"bulk collapse skipped the list root",
			);
			grid.click();
			await settle(host);
			assert(card.height.baseVal.value === 63, "grid lost root density");
			grid.click();
			await settle(host);
			assert(card.height.baseVal.value === 24, "list lost root density");
			full.click();
			await settle(host);
			assert(
				card.height.baseVal.value === 48,
				"bulk expand skipped the root",
			);
		},
		{ folders: [], notes: [note("Root.md")], links: [] },
	);

	await checkGraph(
		"bulk density includes a root file added during layout calculation",
		async ({ host, graph }) => {
			const root = note("Root.md");
			const pending = graph.setData({
				...fixture,
				notes: [...fixture.notes, root],
			});
			assert(
				host.querySelector(".gg-canvas").getAttribute("aria-busy") ===
					"true",
				"expected a pending layout before collapsing",
			);
			host.querySelector(
				'.gg-density-panel [data-display-mode="compact"]',
			).click();
			await pending;
			await settle(host);
			const card = host.querySelector(
				'[data-note="Root.md"] .gg-note-card',
			);
			assert(
				card?.height.baseVal.value === 24,
				"bulk collapse skipped the newly added root file",
			);
		},
	);

	await checkGraph(
		"square grid controls preserve geometry, focus, search and density in mixed folders",
		async ({ host }) => {
			const local = host.querySelector(
				'[data-folder="A"] .gg-folder-grid-toggle',
			);
			const global = host.querySelector(".gg-grid-toggle");
			const glyph = (button) => {
				const paths = [...button.querySelectorAll("svg path")].filter(
					(path) => getComputedStyle(path).display !== "none",
				);
				assert(
					paths.length === 1,
					"the mode button shows more than one icon",
				);
				return paths[0].getAttribute("d");
			};
			const gridGlyph = glyph(local);
			assert(
				(gridGlyph.match(/M/gu) ?? []).length === 4 &&
					glyph(global) === gridGlyph &&
					local.title === "Показать сеткой" &&
					global.title === "Показать сеткой",
				"list mode should offer the grid at both levels",
			);
			const globalPanel = host.querySelector(".gg-density-panel");
			const localPanel = host.querySelector(
				'[data-folder="A"] .gg-folder-display',
			);
			const globalDensity = globalPanel.querySelector(
				'[data-display-mode="compact"]',
			);
			const density = localPanel.querySelector(
				'[data-display-mode="compact"]',
			);
			const getIcons = (panel) =>
				[...panel.querySelectorAll("button")].map(glyph);
			const listIcons = getIcons(localPanel);
			assert(
				new Set(listIcons).size === 3 &&
					getIcons(globalPanel).join("|") === listIcons.join("|"),
				"both list panels must use the same three distinct icons",
			);
			const first = host.querySelector('[data-note="A/1.md"]');
			const last = host.querySelector('[data-note="A/4.md"]');
			const root = host.querySelector('[data-note="Root.md"]');
			const nested = host.querySelector('[data-note="A/B/1.md"]');
			const width = (card) =>
				Number(
					card.querySelector(".gg-note-card").getAttribute("width"),
				);
			const icon = (card) => card.querySelector(".gg-note-icon");
			const search = host.querySelector(".gg-search");
			search.value = "1";
			search.dispatchEvent(new Event("input", { bubbles: true }));
			const pin = first.querySelector(".gg-note-pin");
			pin.checked = true;
			pin.dispatchEvent(new Event("change", { bubbles: true }));
			const heading = local.closest(".gg-folder-header");
			local.focus();
			local.click();
			await settle(host);
			assert(
				document.activeElement === local && local.tabIndex === 0,
				"grid control lost keyboard focus",
			);
			assert(
				global.getAttribute("aria-pressed") === "mixed",
				"toolbar did not reflect the folder override",
			);
			local.blur();
			const gridIcons = getIcons(localPanel);
			assert(
				gridIcons[0] !== listIcons[0] &&
					gridIcons[1] !== listIcons[1] &&
					gridIcons[2] === listIcons[2] &&
					getIcons(globalPanel).join("|") === listIcons.join("|"),
				"switching one folder changes its Full and Compact icons but preserves Hide",
			);
			const listGlyph = glyph(local);
			assert(
				(listGlyph.match(/M/gu) ?? []).length === 3 &&
					listGlyph !== gridGlyph &&
					local.title === "Показать списком" &&
					glyph(global) === gridGlyph &&
					global.title === "Показать всё сеткой",
				"an enabled folder should offer a list and a mixed toolbar should offer the grid",
			);
			assert(
				heading === local.closest(".gg-folder-header"),
				"folder controls were remounted",
			);
			assert(
				width(first) === 120 &&
					width(root) === 204 &&
					width(nested) === 204,
				"local grid changed the wrong owners",
			);
			const label = first.querySelector(".gg-note-label");
			const title = label.firstElementChild.getBoundingClientRect();
			const frame = first
				.querySelector(".gg-note-card")
				.getBoundingClientRect();
			const pinBox = first
				.querySelector(".gg-note-pin-icon")
				.getBoundingClientRect();
			assert(
				getComputedStyle(icon(first)).display === "none" &&
					title.top >= pinBox.bottom - 0.5 &&
					title.top < frame.top + frame.height / 4 &&
					title.left > frame.left &&
					title.right < frame.right &&
					getComputedStyle(label).textAlign === "start",
				"plain square lost its top-left title or overlaps the pin",
			);
			assert(
				pin.checked && first.classList.contains("is-match"),
				"layout lost the pin or search match",
			);
			const vertical = host.querySelector(
				'.gg-edge[marker-end$="-vertical)"]',
			);
			assert(
				vertical &&
					vertical
						.closest(".gg-edges")
						.compareDocumentPosition(first) &
						Node.DOCUMENT_POSITION_FOLLOWING,
				"wide edge must paint below the note",
			);

			density.click();
			await settle(host);
			assert(
				width(first) === 63 &&
					width(last) === 63 &&
					getComputedStyle(icon(first)).display !== "none" &&
					icon(first).getAttribute("y") === "19.5",
				"compact grid geometry is wrong",
			);
			assert(
				getComputedStyle(label.parentElement).display === "none",
				"compact tiles display a title",
			);
			assert(
				first
					.querySelector(".gg-note-link")
					.getAttribute("aria-label")
					.includes("1.md"),
				"compact accessible name is missing",
			);
			local.click();
			await settle(host);
			assert(
				width(first) === 204 &&
					first.classList.contains("is-compact") &&
					getComputedStyle(label.parentElement).display !== "none",
				"list density or title was lost",
			);

			global.click();
			await settle(host);
			assert(
				global.getAttribute("aria-pressed") === "true" &&
					width(root) === 120 &&
					width(nested) === 120,
				"global grid did not include root and nested files",
			);
			assert(
				glyph(local) === listGlyph &&
					glyph(global) === listGlyph &&
					local.title === "Показать списком" &&
					global.title === "Показать списком",
				"grid mode should offer the list at both levels",
			);
			assert(
				getIcons(globalPanel).join("|") === gridIcons.join("|") &&
					density.getAttribute("aria-pressed") === "true",
				"grid mode changed the local density or used different toolbar icons",
			);
			globalDensity.click();
			await settle(host);
			assert(
				width(root) === 63 && width(nested) === 63,
				"global density omitted a square owner",
			);
			global.click();
			await settle(host);
			assert(
				width(root) === 204 && width(nested) === 204,
				"global list did not apply everywhere",
			);
			assert(
				glyph(local) === gridGlyph &&
					glyph(global) === gridGlyph &&
					local.title === "Показать сеткой" &&
					global.title === "Показать сеткой",
				"returning to a list did not restore the grid action",
			);
			global.click();
			await settle(host);
			assert(
				width(root) === 63 && width(first) === 63,
				"global grid lost the previous density",
			);
		},
		{
			folders: ["A", "A/B"],
			notes: [
				"A/1.md",
				"A/2.md",
				"A/3.md",
				"A/4.md",
				"A/B/1.md",
				"Root.md",
			].map(note),
			links: [{ source: "A/1.md", target: "A/4.md" }],
		},
	);

	await checkGraph(
		"grid width previews the latest value, rolls back on Escape, and saves in both densities",
		async ({ host }) => {
			host.querySelector(".gg-grid-toggle").click();
			await settle(host);
			host.querySelector(".gg-settings-toggle").click();
			const slider = host.querySelector(".gg-grid-columns");
			slider.closest("details").open = true;
			const frame = host.querySelector('[data-folder-frame="A"]');
			const width = () => frame.width.baseVal.value;
			const sparseFrame = host.querySelector(
				'[data-folder-frame="Sparse"]',
			);
			const sparseWidth = sparseFrame.width.baseVal.value;
			const fullWidth = (columns) =>
				2 * 16 + columns * 120 + (columns - 1) * 12;
			const sparseHeader = host.querySelector(
				'[data-folder="Sparse"] .gg-folder-header',
			);
			const sparseLabel = sparseHeader.querySelector(".gg-folder-label");
			const density = sparseHeader.querySelector(".gg-folder-display");
			assert(
				sparseWidth < width() &&
					sparseLabel.clientWidth >= sparseLabel.scrollWidth &&
					density.getBoundingClientRect().right <=
						sparseHeader.getBoundingClientRect().right + 0.5,
				"sparse grid should shrink and keep the heading and controls visible",
			);
			const input = (value) => {
				slider.value = String(value);
				slider.dispatchEvent(new Event("input"));
			};
			const waitForFrame = () => new Promise(requestAnimationFrame);
			assert(
				slider.min === "3" && slider.max === "9" && slider.step === "1",
				"grid slider bounds",
			);
			assert(
				slider.value === "3" && width() === fullWidth(3),
				"initial grid width",
			);
			input(6);
			input(9);
			await waitForFrame();
			await settle(host);
			assert(
				width() === fullWidth(9) &&
					slider.getAttribute("aria-valuetext") === "9",
				"latest width was not previewed",
			);
			assert(
				sparseFrame.width.baseVal.value === sparseWidth,
				"unused columns widened a one-card folder",
			);
			slider.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "Escape",
					bubbles: true,
					cancelable: true,
				}),
			);
			await settle(host);
			assert(
				slider.value === "3" && width() === fullWidth(3),
				"Escape did not restore the saved width",
			);
			host.querySelector(".gg-settings-toggle").click();
			host.querySelector(
				'[data-folder="A"] [data-display-mode="compact"]',
			).click();
			await settle(host);
			assert(width() === 245, "compact frame did not shrink");
			host.querySelector(".gg-settings-toggle").click();
			input(6);
			slider.dispatchEvent(new Event("change"));
			await settle(host);
			assert(
				width() === 470 && slider.value === "6",
				"compact grid did not save six columns",
			);
			host.querySelector(
				'[data-folder="A"] [data-display-mode="full"]',
			).click();
			await settle(host);
			assert(
				width() === fullWidth(6) && slider.value === "6",
				"expanded grid lost the saved count",
			);
		},
		{
			folders: ["A", "Sparse"],
			notes: [
				...Array.from({ length: 10 }, (_, i) => note(`A/${i + 1}.md`)),
				note("Sparse/one.md"),
			],
			links: [],
		},
	);

	for (const count of [1000, 1001]) {
		await checkGraph(
			"search does not double-dim unrelated notes at " + count + " cards",
			async ({ host }) => {
				const canvas = host.querySelector(".gg-canvas");
				const a = host.querySelector('[data-note="keep.md"]'),
					b = host.querySelector('[data-note="other0.md"]');
				const input = host.querySelector(".gg-search");
				input.value = "keep";
				input.dispatchEvent(new Event("input"));
				await finishHighlights(host);
				for (const type of ["pointerover", "pointerout"]) {
					a.dispatchEvent(
						new PointerEvent(type, {
							bubbles: true,
							relatedTarget: canvas,
						}),
					);
					for (const time of [0, 20, 90]) {
						for (const anim of b.parentElement.getAnimations()) {
							anim.pause();
							anim.currentTime = time;
						}
						assert(
							Math.abs(noteOpacity(b) - 0.2) < 0.01,
							type + " changed non-match at " + time + " ms",
						);
					}
					await finishHighlights(host);
				}
			},
			{
				folders: [],
				notes: [
					note("keep.md"),
					...Array.from({ length: count - 1 }, (_, i) =>
						note("other" + i + ".md"),
					),
				],
				links: [],
			},
		);
	}
	const hoverNotes = Array.from({ length: 183 }, (_, index) =>
		note(`Graph/Note-${String(index).padStart(3, "0")}.md`),
	);
	await checkGraph(
		"hover fades the background in two transitions and keeps the outgoing highlight bright",
		async ({ host }) => {
			const stage = host.querySelector(".gg-stage");
			const [first, related, background] =
				host.querySelectorAll(".gg-note");
			const edge = host.querySelectorAll(".gg-edge")[1];
			const frame = () => new Promise(requestAnimationFrame);
			const move = (type, card = first) =>
				card.dispatchEvent(new PointerEvent(type, { bubbles: true }));
			const opacityTransitions = () =>
				stage
					.getAnimations({ subtree: true })
					.filter(({ effect }) =>
						effect
							.getKeyframes()
							.some(({ opacity }) => opacity !== undefined),
					);
			await frame();
			await frame();
			move("pointerover");
			if (typeof stage.moveBefore !== "function") {
				assert(
					first.classList.contains("is-active") &&
						related.classList.contains("is-related"),
					"flat rendering lost hover highlighting",
				);
				return;
			}
			const enter = opacityTransitions();
			const prefersMotion = matchMedia(
				"(prefers-reduced-motion: no-preference)",
			).matches;
			assert(
				enter.length === (prefersMotion ? 2 : 0) &&
					enter.every(
						({ effect }) =>
							effect.target.localName === "g" &&
							!effect.target.matches(".gg-note"),
					),
				`expected only group opacity transitions, got ${enter.length}`,
			);
			await Promise.all(enter.map(({ finished }) => finished));
			assert(
				getComputedStyle(background.parentElement).opacity === "0.2" &&
					getComputedStyle(edge.parentElement).opacity === "0.12" &&
					first.parentElement === related.parentElement &&
					getComputedStyle(first.parentElement).opacity === "1",
				"hover did not preserve both dimming levels and the bright neighborhood",
			);
			move("pointerout");
			assert(
				getComputedStyle(first.parentElement).opacity === "1",
				"the outgoing highlight darkened during the fade back",
			);
			move("pointerover", background);
			assert(
				getComputedStyle(background.parentElement).opacity === "1" &&
					first.parentElement !== background.parentElement &&
					opacityTransitions().length <= 2,
				"interrupted fade retained a stale bright card or animated individual cards",
			);
			const search = host.querySelector(".gg-search");
			move("pointerout", background);
			await Promise.all(
				opacityTransitions().map(({ finished }) => finished),
			);
			move("pointerover", background);
			const hoverFade = opacityTransitions().find(({ effect }) =>
				effect.target.matches(".gg-notes-background"),
			);
			const unrelated = host.querySelector(
				'[data-note="Graph/Note-182.md"]',
			);
			const readOpacity = () =>
				Number(getComputedStyle(unrelated).opacity) *
				Number(getComputedStyle(unrelated.parentElement).opacity);
			if (hoverFade) {
				hoverFade.pause();
				hoverFade.currentTime = 90;
			}
			const previousOpacity = readOpacity();
			search.value = "Note-002";
			search.dispatchEvent(new Event("input"));
			assert(
				Math.abs(readOpacity() - previousOpacity) < 0.02,
				"search jumped to dim opacity during a background hover fade",
			);
			hoverFade?.play();
			await Promise.all(
				stage
					.getAnimations({ subtree: true })
					.map(({ finished }) => finished),
			);
			move("pointerout", background);
			await Promise.all(
				opacityTransitions().map(({ finished }) => finished),
			);
			move("pointerover");
			assert(
				opacityTransitions().length <= 2 &&
					opacityTransitions().every(
						({ effect }) => !effect.target.matches(".gg-note"),
					),
				"hovering with an established search animated individual cards",
			);
		},
		{
			folders: ["Graph"],
			notes: hoverNotes,
			links: hoverNotes.slice(1).map(({ id }, index) => ({
				source: hoverNotes[index].id,
				target: id,
			})),
		},
	);

	await checkGraph(
		"folder-only graphs show every folder, fit their frames and hide the empty hint",
		async ({ host, graph }) => {
			await graph.setData({
				folders: ["A/B", "Empty"],
				notes: [],
				links: [],
			});
			assert(
				host.querySelectorAll(".gg-folder").length === 3,
				"missing folder frames",
			);
			assert(
				host.querySelector(".gg-empty").hidden,
				"empty hint covers folder-only graph",
			);
			const svg = host
				.querySelector(".gg-canvas")
				.getBoundingClientRect();
			for (const frame of host.querySelectorAll(".gg-folder-frame")) {
				const box = frame.getBoundingClientRect();
				assert(
					box.left >= svg.left && box.right <= svg.right + 0.01,
					"frame not fitted horizontally",
				);
				assert(
					box.top >= svg.top && box.bottom <= svg.bottom + 0.01,
					"frame not fitted vertically",
				);
			}
		},
	);

	await checkGraph(
		"folder buttons paint above links while backdrops stay behind them",
		async ({ host }) => {
			const layers = [...host.querySelector(".gg-stage").children].map(
				(element) => element.classList.value,
			);
			assert(
				layers.join() ===
					"gg-folder-frames,gg-edges,gg-folders,gg-notes",
				"wrong layer order",
			);
			const folder = host.querySelector('[data-folder="A/B"]');
			assert(
				host.querySelector(
					'.gg-folder-frames > [data-folder-frame="A/B"]',
				) &&
					host.querySelector(".gg-edges .gg-edge") &&
					folder.closest(".gg-folders") &&
					folder.querySelector(".gg-folder-toggle"),
				"folder frame, link or interactive header is in the wrong paint layer",
			);
			assert(
				folder?.getAttribute("aria-label") === "A/B",
				"folder has no accessible path",
			);
			assert(
				folder.querySelector("title").textContent === "A/B",
				"missing full path tooltip",
			);
			const style = getComputedStyle(
				host.querySelector('[data-folder-frame="A/B"]'),
			);
			assert(style.stroke === "none", "folder outline is still visible");
			assert(
				style.fill !== "none" && style.fill !== "transparent",
				"folder backdrop is missing",
			);
			const label = folder.querySelector(".gg-folder-label");
			assert(
				getComputedStyle(label).textOverflow === "ellipsis" &&
					getComputedStyle(label).overflow === "hidden",
				"long names are not truncated with an ellipsis",
			);
		},
	);

	await checkGraph(
		"nested backdrops leave small insets at the parent edges",
		async ({ host }) => {
			const parent = host
				.querySelector('[data-folder-frame="A"]')
				.getBoundingClientRect();
			const child = host
				.querySelector('[data-folder-frame="A/B"]')
				.getBoundingClientRect();
			const gap =
				8 *
				host.querySelector('[data-folder-frame="A"]').getScreenCTM().a;
			assert(
				Math.abs(child.top - parent.top - gap) < 0.01,
				"wrong top inset",
			);
			assert(
				Math.abs(parent.bottom - child.bottom - gap) < 0.01,
				"wrong bottom inset",
			);
			assert(
				Math.abs(parent.right - child.right - gap) < 0.01,
				"wrong right inset",
			);
			const card = host
				.querySelector('[data-note="A/B/two.md"] .gg-note-card')
				.getBoundingClientRect();
			assert(
				Math.abs(child.bottom - card.bottom - (gap / 8) * 17.6) < 0.01,
				"wrong inset below the last card",
			);
		},
	);

	const contextTargets = [];
	let menuHover;
	await checkGraph(
		"right-click targets the file, innermost folder or free canvas at the pointer",
		async ({ host, opened }) => {
			host.scrollIntoView({ block: "center" });
			const canvas = host.querySelector(".gg-canvas");
			const rightClick = (
				element,
				point = (box) => [
					box.left + box.width / 2,
					box.top + box.height / 2,
				],
				button = 2,
			) => {
				const [clientX, clientY] = point(
					element.getBoundingClientRect(),
				);
				const target = document.elementFromPoint(clientX, clientY);
				assert(
					canvas.contains(target),
					"hit-test point is outside the graph",
				);
				const event = new MouseEvent("contextmenu", {
					bubbles: true,
					cancelable: true,
					button,
					clientX,
					clientY,
				});
				target.dispatchEvent(event);
				return event.defaultPrevented;
			};
			const card = (path) =>
				host.querySelector(`[data-note="${path}"] .gg-note-label`);
			const frame = (path) =>
				host.querySelector(`[data-folder-frame="${path}"]`);
			const rightPadding = (rect) => [
				rect.right - 6 * frame("A/B").getScreenCTM().a,
				rect.top + 12 * frame("A/B").getScreenCTM().a,
			];
			const nested = host.querySelector('[data-folder="A/B"]');
			assert(rightClick(card("A/one.md")), "note menu did not open");
			assert(
				rightClick(nested.querySelector(".gg-folder-label")),
				"folder heading menu did not open",
			);
			assert(
				rightClick(frame("A/B"), rightPadding),
				"nested backdrop menu did not open",
			);
			const search = host.querySelector(".gg-search");
			search.value = "A/B";
			search.dispatchEvent(new Event("input"));
			host.querySelector(
				'.gg-search-result[data-path="A/B"]',
			).dispatchEvent(
				new PointerEvent("pointermove", {
					bubbles: true,
					pointerType: "mouse",
				}),
			);
			const beside = (box) => [box.left - 1, box.top + box.height / 2];
			assert(
				rightClick(frame("A/B"), beside) &&
					contextTargets.at(-1) === "folder:A",
				"search tint extended the nested folder's hit area into its parent",
			);
			assert(
				rightClick(frame("A/B"), (box) => [
					box.left + 1,
					box.top + box.height / 2,
				]) && contextTargets.at(-1) === "folder:A/B",
				"the nested folder fill did not target its own menu",
			);
			const pin = nested.querySelector(".gg-folder-pin");
			pin.click();
			assert(
				rightClick(frame("A/B"), beside) &&
					contextTargets.at(-1) === "folder:A/B",
				"the visible pin outline did not target its own menu",
			);
			pin.click();
			search.value = "";
			search.dispatchEvent(new Event("input"));
			assert(
				rightClick(frame("Empty"), rightPadding),
				"empty folder menu did not open",
			);
			assert(
				rightClick(canvas, (rect) => [rect.left + 2, rect.top + 2]),
				"free canvas did not open the root menu",
			);
			assert(
				!rightClick(card("A/one.md"), undefined, 0),
				"non-secondary click opened the menu",
			);
			assert(opened.path === "", "right-click opened a file");
			nested.querySelector('[data-display-mode="compact"]').click();
			await settle(host);
			const attachment = card("A/B/file.pdf");
			assert(
				attachment.closest(".is-compact"),
				"attachment did not collapse to a compact row",
			);
			assert(
				rightClick(attachment),
				"compact attachment menu did not open",
			);
			attachment.click();
			assert(
				opened.path === "A/B/file.pdf",
				"ordinary click no longer opens the file",
			);
			assert(
				contextTargets.join() ===
					"file:A/one.md,folder:A/B,folder:A/B,folder:A,folder:A/B,folder:A/B,folder:Empty,root:/,file:A/B/file.pdf",
				`wrong context menu targets: ${contextTargets.join()}`,
			);
		},
		{ ...fixture, notes: [...fixture.notes, note("A/B/file.pdf")] },
		{
			contextMenu: (target) =>
				contextTargets.push(
					target.kind === "root"
						? "root:/"
						: `${target.kind}:${target.path}`,
				),
		},
	);

	await checkGraph(
		"entity menus preserve hovered cards, links and folders until dismissal",
		async ({ host }) => {
			host.scrollIntoView({ block: "center" });
			const svg = host.querySelector(".gg-canvas");
			const source = host.querySelector('[data-note="A/one.md"]');
			const other = host.querySelector('[data-note="A/B/two.md"]');
			const folder = host.querySelector('[data-folder="A/B"]');
			const heading = folder.querySelector(".gg-folder-label");
			const edge = host.querySelector(".gg-edge");
			const position = (element) => {
				const { x, y, width, height } = element.getBoundingClientRect();
				return { clientX: x + width / 2, clientY: y + height / 2 };
			};
			const pointer = (
				target,
				type,
				coordinates = position(target),
				relatedTarget,
			) =>
				target.dispatchEvent(
					new PointerEvent(type, {
						...coordinates,
						bubbles: true,
						relatedTarget,
						pointerType: "mouse",
					}),
				);
			const open = (target, coordinates = position(target)) =>
				target.dispatchEvent(
					new MouseEvent("contextmenu", {
						...coordinates,
						bubbles: true,
						cancelable: true,
						button: 2,
					}),
				);
			const overlay = host.appendChild(document.createElement("div"));
			pointer(
				source,
				"pointerover",
				position(source.querySelector(".gg-note-label")),
			);
			heading.dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "ContextMenu",
					bubbles: true,
					cancelable: true,
				}),
			);
			assert(
				!menuHover,
				"keyboard menu for a different entity held the note hover",
			);
			source.querySelector(".gg-note-link").dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "ContextMenu",
					bubbles: true,
					cancelable: true,
				}),
			);
			assert(
				menuHover,
				"keyboard menu did not hold the already hovered note",
			);
			menuHover();
			assert(
				source.classList.contains("is-active"),
				"stationary pointer lost hover after keyboard menu closed",
			);
			open(source);
			assert(menuHover, "the hovered note did not acquire a hold");
			const stage = host.querySelector(".gg-stage");
			assert(
				stage.classList.contains("is-hover-held"),
				"native pin hover remained enabled during the hold",
			);
			pointer(source, "pointerout", position(other), overlay);
			pointer(svg, "pointerleave", position(other), overlay);
			pointer(
				overlay,
				"pointermove",
				position(other.querySelector(".gg-note-label")),
			);
			pointer(other, "pointerover", position(other), overlay);
			assert(
				source.classList.contains("is-active") &&
					source.classList.contains("is-hovered") &&
					edge.classList.contains("is-active"),
				"the note or its links lost hover before hide",
			);
			assert(
				!other.classList.contains("is-active"),
				"the menu allowed a second note to become hovered",
			);
			menuHover();
			assert(
				!stage.classList.contains("is-hover-held"),
				"native pin hover did not resume on close",
			);
			assert(
				!source.classList.contains("is-active") &&
					other.classList.contains("is-active"),
				"closing the menu did not hit-test the new pointer position",
			);
			pointer(other, "pointerout", position(heading), heading);
			pointer(heading, "pointerover");
			open(heading);
			assert(menuHover, "the hovered folder did not acquire a hold");
			pointer(overlay, "pointermove", position(heading));
			menuHover();
			assert(
				folder.classList.contains("is-hovered"),
				"hover did not persist under the pointer after hide",
			);
			open(heading);
			document.documentElement.dispatchEvent(
				new PointerEvent("pointerleave", { pointerType: "mouse" }),
			);
			pointer(svg, "pointerleave", position(heading), overlay);
			assert(
				folder.classList.contains("is-hovered"),
				"folder lost hover before hide",
			);
			menuHover();
			assert(
				!folder.classList.contains("is-hovered"),
				"pointer outside the window left a stale folder hover",
			);
			open(svg);
			assert(!menuHover, "a root menu acquired a hover hold");
		},
		undefined,
		{
			contextMenu: (_target, anchor) => {
				menuHover = anchor.holdHover?.();
			},
		},
	);

	await checkGraph(
		"the empty hint passes right-clicks through to the vault root",
		async ({ host, graph }) => {
			await graph.setData({ folders: [], notes: [], links: [] });
			host.scrollIntoView({ block: "center" });
			const hint = host.querySelector(".gg-empty");
			const { x, y, width, height } = hint.getBoundingClientRect();
			const clientX = x + width / 2;
			const clientY = y + height / 2;
			const event = new MouseEvent("contextmenu", {
				bubbles: true,
				cancelable: true,
				button: 2,
				clientX,
				clientY,
			});
			document.elementFromPoint(clientX, clientY).dispatchEvent(event);
			assert(
				event.defaultPrevented && contextTargets.at(-1) === "root",
				"empty hint blocked the root menu",
			);
		},
		undefined,
		{ contextMenu: (target) => contextTargets.push(target.kind) },
	);

	await checkGraph(
		"deleting an isolated note leaves the remaining SVG elements untouched",
		async ({ host, graph }) => {
			const remaining = {
				...fixture,
				notes: [...fixture.notes, note("root.md")],
			};
			await graph.setData({
				...remaining,
				notes: [...remaining.notes, note("z-delete.md")],
			});
			const deleted = host.querySelector('[data-note="z-delete.md"]');
			const changes = await sceneChanges(
				host.querySelector(".gg-stage"),
				() => graph.setData(remaining),
			);
			assert(
				deleted && !deleted.isConnected,
				"deleted note remained in the graph",
			);
			assert(
				changes.length === 1 &&
					changes[0].removedNodes.length === 1 &&
					changes[0].removedNodes[0] === deleted &&
					changes[0].addedNodes.length === 0,
				`deleting one note produced ${changes.length} scene mutations instead of one removal`,
			);
		},
	);

	await checkGraph(
		"arrows meet staggered cards and reciprocal arrows stay straight between aligned cards",
		async ({ host, graph }) => {
			const ys = (path) =>
				path
					.getAttribute("d")
					.match(/-?\d+(?:\.\d+)?/g)
					.map(Number)
					.filter((_, index) => index % 2 === 1);
			const [start, , , end] = ys(host.querySelector(".gg-edge"));
			const center = (id) =>
				host
					.querySelector(`[data-note="${id}"]`)
					.transform.baseVal.consolidate().matrix.f + 24;
			assert(
				start === center("A/one.md") &&
					end === center("A/B/two.md") &&
					end - start === 8,
				"arrow misses the staggered card centers",
			);
			const balance = Number(
				host.querySelector(".gg-layout-balance").value,
			);
			await graph.setLayoutBalance(100);
			await graph.setData({
				...fixture,
				notes: [...fixture.notes, note("Empty/peer.md")],
				links: [
					{ source: "A/one.md", target: "Empty/peer.md" },
					{ source: "Empty/peer.md", target: "A/one.md" },
				],
			});
			const lanes = [...host.querySelectorAll(".gg-edge")].map(ys);
			assert(lanes.length === 2, "reciprocal arrow missing");
			assert(
				lanes.every((lane) => lane.every((y) => y === lane[0])),
				"reciprocal arrow is bowed",
			);
			assert(
				Math.abs(lanes[0][0] - lanes[1][0]) >= 8,
				"reciprocal lanes overlap",
			);
			await graph.setData(fixture);
			await graph.setLayoutBalance(balance);
		},
	);

	await checkGraph(
		"editing an existing link object reroutes the arrow and updates hover neighbors",
		async ({ host, graph }) => {
			const input = {
				folders: [],
				notes: ["A.md", "B.md", "C.md"].map(note),
				links: [{ source: "A.md", target: "B.md" }],
			};
			const card = (id) => host.querySelector(`[data-note="${id}"]`);
			const endY = () => {
				const arrow = host.querySelector(".gg-edge");
				return arrow.getPointAtLength(arrow.getTotalLength()).y;
			};
			const centerY = (id) => {
				const element = card(id);
				const y = element.transform.baseVal.getItem(0).matrix.f;
				return (
					y +
					element.querySelector(".gg-note-card").height.baseVal
						.value /
						2
				);
			};
			try {
				await graph.setData(input);
				assert(
					Math.abs(endY() - centerY("B.md")) < 0.01,
					"initial arrow misses B",
				);
				input.links[0].target = "C.md";
				await graph.setData(input);
				assert(
					Math.abs(endY() - centerY("C.md")) < 0.01,
					"edited arrow misses C",
				);
				card("A.md").dispatchEvent(
					new PointerEvent("pointerover", { bubbles: true }),
				);
				assert(
					card("C.md").classList.contains("is-related"),
					"C is not highlighted as a neighbor",
				);
				assert(
					!card("B.md").classList.contains("is-related"),
					"B is still highlighted as a neighbor",
				);
			} finally {
				await graph.setData(fixture);
			}
		},
	);

	await checkGraph(
		"empty vault hint returns after deleting the last folders and notes",
		async ({ host, graph }) => {
			await graph.setData({ folders: [], notes: [], links: [] });
			assert(
				!host.querySelector(".gg-empty").hidden,
				"empty vault hint hidden",
			);
			assert(
				host.querySelectorAll(
					".gg-folder, .gg-folder-frame, .gg-note, .gg-edge",
				).length === 0,
				"stale scene elements",
			);
		},
	);

	await checkGraph(
		"folder headings share styles and the same gap before their cards at every depth",
		async ({ host, graph }) => {
			await graph.setLayoutBalance(100);
			await graph.setData({
				folders: ["A/B/Deep", "C", "D"],
				notes: [
					note("A/one.md"),
					note("A/B/first.svg"),
					note("A/B/second.md"),
					note("A/B/Deep/one.md"),
					note("C/two.md"),
				],
				links: [],
			});
			const folders = ["A", "C", "D"].map((id) =>
				host.querySelector(`[data-folder="${id}"]`),
			);
			const rootHeading = folders[0].querySelector(".gg-folder-label");
			assert(
				rootHeading?.textContent === "A",
				"root folder heading is missing from its backdrop",
			);
			const nestedHeading = host.querySelector(
				'[data-folder="A/B"] .gg-folder-label',
			);
			const rootStyle = getComputedStyle(rootHeading);
			const nestedStyle = getComputedStyle(nestedHeading);
			const noteStyle = getComputedStyle(
				host.querySelector(".gg-note-label"),
			);
			assert(
				parseFloat(rootStyle.fontSize) > parseFloat(noteStyle.fontSize),
				"folder headings are not larger than file labels",
			);
			for (const property of [
				"color",
				"fontSize",
				"fontWeight",
				"lineHeight",
			]) {
				assert(
					rootStyle[property] === nestedStyle[property],
					`root folder heading has a different ${property}`,
				);
			}
			assert(
				!host.querySelector(".gg-block-title") &&
					host.querySelectorAll(".gg-folder-label").length === 5,
				"duplicate or external folder heading",
			);
			assert(
				!host.querySelector(
					".gg-columns, .gg-column, .gg-column-title, .gg-column-count, .gg-column-rule",
				),
				"level headers, counts and rules must not be rendered",
			);
			for (const folder of host.querySelectorAll(".gg-folder")) {
				const heading = folder.querySelector(".gg-folder-label");
				const bounds = heading.getBoundingClientRect();
				const frame = host
					.querySelector(
						`[data-folder-frame="${folder.dataset.folder}"]`,
					)
					.getBoundingClientRect();
				assert(
					bounds.width > 0 &&
						bounds.height > 0 &&
						bounds.left > frame.left &&
						bounds.top > frame.top &&
						bounds.right < frame.right &&
						bounds.bottom < frame.bottom,
					"folder heading extends outside its backdrop",
				);
				for (const attribute of ["x", "y", "width", "height"]) {
					assert(
						heading
							.closest("foreignObject")
							.getAttribute(attribute) ===
							nestedHeading
								.closest("foreignObject")
								.getAttribute(attribute),
						`folder headings use different ${attribute}`,
					);
				}
			}
			const node = (id) =>
				host.querySelector(`[data-note="${id}"] .gg-note-card`);
			for (const [folder, id] of [
				["A", "A/one.md"],
				["A/B", "A/B/first.svg"],
				["A/B/Deep", "A/B/Deep/one.md"],
				["C", "C/two.md"],
			]) {
				const heading = host.querySelector(
					`[data-folder="${folder}"] .gg-folder-label`,
				);
				const card = node(id);
				const scale = card.getScreenCTM().a;
				const frame = host
					.querySelector('[data-folder-frame="' + folder + '"]')
					.getBoundingClientRect();
				const label = heading.getBoundingClientRect();
				const panel = heading.parentElement
					.querySelector(".gg-folder-actions")
					.getBoundingClientRect();
				const first = card.getBoundingClientRect();
				for (const [length, expected] of [
					[label.top - frame.top, 12],
					[panel.top - label.bottom, 9],
					[first.top - panel.bottom, 12],
					[first.top - frame.top, 73],
					[label.left - frame.left, 16],
					[panel.left - frame.left, 16],
				]) {
					assert(
						Math.abs(length / scale - expected) < 0.1,
						"wrong header spacing in " +
							folder +
							" expected " +
							expected,
					);
				}
			}
			const first = node("A/B/first.svg");
			const second = node("A/B/second.md");
			const gap =
				second.getBoundingClientRect().top -
				first.getBoundingClientRect().bottom;
			assert(
				Math.abs(gap / first.getScreenCTM().a - (25.6 * 2) / 3) < 0.01,
				"attachment and note cards retain the old gap",
			);
		},
	);

	await checkGraph(
		"folded attachment folders grow only when the title actually wraps",
		async ({ host, graph }) => {
			const folder = host.querySelector('[data-folder="pdf"]');
			const frame = host.querySelector('[data-folder-frame="pdf"]');
			const hide = folder.querySelector('[data-display-mode="folded"]');
			hide.click();
			await settle(host);
			const checkSize = () => {
				const label = folder
					.querySelector(".gg-folder-label")
					.getBoundingClientRect();
				const panel = folder
					.querySelector(".gg-folder-actions")
					.getBoundingClientRect();
				const scale = frame.getScreenCTM().a;
				assert(
					frame.height.baseVal.value === 73 &&
						Math.abs((panel.top - label.bottom) / scale - 9) <
							0.1 &&
						Math.abs(
							(frame.getBoundingClientRect().bottom -
								panel.bottom) /
								scale -
								12,
						) < 0.1,
					"one-line title reserved a second line",
				);
			};
			const toggle = () =>
				folder.querySelector(".gg-folder-properties-toggle");
			checkSize();
			assert(!toggle(), "attachment folder offers properties");
			await graph.setData({
				folders: ["pdf"],
				notes: [note("pdf/a.pdf"), note("pdf/b.md")],
				links: [],
			});
			assert(
				toggle() && hide.getAttribute("aria-pressed") === "true",
				"hidden Markdown file missing from controls",
			);
			checkSize();
			await graph.setData({ folders: ["pdf"], notes: [], links: [] });
			assert(
				!toggle() && !folder.querySelector(".gg-folder-grid-toggle"),
				"empty folder kept file controls",
			);
			checkSize();
		},
		{ folders: ["pdf"], notes: [note("pdf/a.pdf")], links: [] },
	);
	const nested = Array.from({ length: 8 }, (_, index) =>
		Array.from({ length: index }, (_, depth) => `Layer ${depth + 1}`)
			.concat(index === 7 ? "Target" : `Layer ${index + 1}`)
			.join("/"),
	);
	await checkGraph(
		"deep folder controls match the stacked fills and keep visible icons",
		({ host, graph }) => {
			const path = nested.at(-1);
			const folder = host.querySelector(`[data-folder="${path}"]`);
			const group = folder.querySelector(".gg-folder-display");
			const toggle = folder.querySelector(".gg-folder-grid-toggle");
			const active = group.querySelector('[aria-pressed="true"]');
			const search = host.querySelector(".gg-search");
			const context = document.createElement("canvas").getContext("2d");
			const channels = () => [...context.getImageData(0, 0, 1, 1).data];
			const pixel = (color) => {
				context.clearRect(0, 0, 1, 1);
				context.fillStyle = color;
				context.fillRect(0, 0, 1, 1);
				return channels();
			};
			const luminance = (color) =>
				color.slice(0, 3).reduce((sum, channel, index) => {
					const relative = channel / 255;
					const linear =
						relative <= 0.04045
							? relative / 12.92
							: ((relative + 0.055) / 1.055) ** 2.4;
					return sum + linear * [0.2126, 0.7152, 0.0722][index];
				}, 0);
			function verify() {
				pixel(getComputedStyle(host).backgroundColor);
				context.fillStyle = getComputedStyle(
					host.querySelector(".gg-root"),
				).backgroundColor;
				context.fillRect(0, 0, 1, 1);
				let expected = channels().slice(0, 3);
				for (const ancestor of nested) {
					const frame = host.querySelector(
						`[data-folder-frame="${ancestor}"]`,
					);
					const style = getComputedStyle(frame);
					const alpha =
						(pixel(style.fill)[3] / 255) * Number(style.opacity);
					const tint = pixel(`rgb(from ${style.fill} r g b / 1)`);
					expected = expected.map(
						(channel, index) =>
							channel * (1 - alpha) + tint[index] * alpha,
					);
				}
				const surface = pixel(getComputedStyle(group).backgroundColor);
				const switchSurface = pixel(
					getComputedStyle(toggle).backgroundColor,
				);
				assert(
					surface[3] === 255 &&
						surface
							.slice(0, 3)
							.every(
								(channel, index) =>
									Math.abs(
										channel - Math.round(expected[index]),
									) <= 2,
							) &&
						switchSurface.join() === surface.join(),
					`expected a shared folder surface ${expected.map(Math.round)}. Got group ${surface} and switch ${switchSurface}`,
				);
				const style = getComputedStyle(active);
				const selected = pixel(style.backgroundColor);
				const ink = luminance(pixel(style.color));
				const fill = luminance(selected);
				assert(
					selected.some(
						(channel, index) => channel !== surface[index],
					) &&
						(Math.max(ink, fill) + 0.05) /
							(Math.min(ink, fill) + 0.05) >=
							3,
					"the selected folder action lost its fill or readable icon",
				);
			}
			for (const [light, background, color] of [
				[true, "#ffffff", "#9070bd"],
				[false, "#1c1c1c", "#ffffff"],
			]) {
				host.classList.toggle("theme-light", light);
				host.classList.toggle("theme-dark", !light);
				host.style.setProperty("--background-primary", background);
				graph.setColorOverrides({
					light: { folder: color },
					dark: { folder: color },
				});
				verify();
				search.value = "Target";
				search.dispatchEvent(new Event("input"));
				verify();
				const pin = host.querySelector(
					'[data-folder="Layer 1"] .gg-folder-pin',
				);
				pin.click();
				verify();
				pin.click();
				search.value = "";
				search.dispatchEvent(new Event("input"));
			}
			host.style.backgroundColor = "#000";
			host.style.setProperty(
				"--background-primary",
				"rgb(255 255 255 / 50%)",
			);
			host.style.setProperty(
				"--background-secondary",
				"rgb(255 255 255 / 25%)",
			);
			graph.refreshPalette();
			verify();
			const toolbar = host.querySelector(".gg-density-panel");
			const toolbarSurface = pixel(
				getComputedStyle(toolbar).backgroundColor,
			);
			assert(
				toolbarSurface[3] === 255 &&
					toolbarSurface
						.slice(0, 3)
						.every((channel) => Math.abs(channel - 160) <= 1),
				"the translucent toolbar panel did not blend over the canvas color",
			);
		},
		{
			folders: nested,
			notes: [note(`${nested.at(-1)}/entry.md`)],
			links: [],
		},
	);

	await checkGraph(
		"folder buttons compact direct files independently and restore the same scene",
		async ({ host, graph, opened }) => {
			const parentGroup = host.querySelector(
				'[data-folder="A"] .gg-folder-display',
			);
			const parent = parentGroup.querySelector(
				'[data-display-mode="compact"]',
			);
			const full = parentGroup.querySelector(
				'[data-display-mode="full"]',
			);
			const child = host.querySelector(
				'[data-folder="A/B"] .gg-folder-display',
			);
			const card = host.querySelector('[data-note="A/one.md"]');
			const frame = card.querySelector("rect");
			const childFrame = host.querySelector(
				'[data-note="A/B/two.md"] rect',
			);
			assert(
				parentGroup.querySelectorAll("button").length === 3 &&
					child.querySelectorAll("button").length === 3 &&
					host.querySelector(
						'[data-folder="Empty"] [data-display-mode="folded"]',
					) &&
					!host.querySelector(
						'[data-folder="Empty"] .gg-folder-grid-toggle',
					),
				"incorrect folder controls",
			);
			const camera = host
				.querySelector(".gg-stage")
				.getAttribute("transform");
			const y = card.getAttribute("transform");
			const bulkFull = host.querySelector(
				'.gg-density-panel [data-display-mode="full"]',
			);
			const pixel = document.createElement("canvas").getContext("2d");
			const sample = (color) => {
				pixel.clearRect(0, 0, 1, 1);
				pixel.fillStyle = color;
				pixel.fillRect(0, 0, 1, 1);
				return pixel.getImageData(0, 0, 1, 1).data.join(",");
			};
			parent.focus({ focusVisible: true });
			for (const [accent, panel, ink] of [
				["#ffffff", "#f5f5f5", "rgb(35, 35, 35)"],
				["#000000", "#1e1e1e", "rgb(225, 225, 225)"],
			]) {
				host.style.setProperty("--background-secondary", panel);
				host.style.setProperty("--text-normal", ink);
				graph.setColorOverrides({
					light: {},
					dark: { folder: accent },
				});
				const style = getComputedStyle(parent);
				assert(
					sample(style.color) === sample(style.outlineColor) &&
						style.outlineStyle === "solid",
					"extreme folder color obscures the density icon or keyboard focus",
				);
			}
			host.style.setProperty("--interactive-accent", "#c4b3ff");
			bulkFull.focus({ focusVisible: true });
			assert(
				getComputedStyle(bulkFull).outlineColor ===
					getComputedStyle(bulkFull).color &&
					sample(getComputedStyle(bulkFull).backgroundColor) !==
						sample(
							getComputedStyle(bulkFull.parentElement)
								.backgroundColor,
						) &&
					sample(getComputedStyle(full).backgroundColor) !==
						sample(getComputedStyle(parentGroup).backgroundColor) &&
					getComputedStyle(bulkFull, "::after").content === "none" &&
					getComputedStyle(full, "::after").content === "none",
				"selection should be marked by fill and focus must use a readable color",
			);
			host.style.removeProperty("--interactive-accent");
			host.style.removeProperty("--background-secondary");
			host.style.removeProperty("--text-normal");
			graph.setColorOverrides({ light: {}, dark: {} });
			const search = host.querySelector(".gg-search");
			search.value = "one";
			search.dispatchEvent(new Event("input"));
			const buttonWidth = parent.getBoundingClientRect().width;
			const heading = parent
				.closest(".gg-folder")
				.querySelector(".gg-folder-label");
			const headingWidth = heading.getBoundingClientRect().width;
			const icon = parent.querySelector("svg");
			const glyph = icon?.querySelector("path");
			assert(
				glyph &&
					icon.getAttribute("aria-hidden") === "true" &&
					parent.textContent === "" &&
					getComputedStyle(parent).borderTopStyle === "none" &&
					getComputedStyle(parent).width === "24px",
				"expected a compact, borderless density icon",
			);
			const compress = glyph.getAttribute("d");
			parent.focus();
			graph.setSettingsState(true, true);
			assert(
				[parent, parent.closest(".gg-folder")].every(
					(element) => getComputedStyle(element).opacity === "1",
				),
				"disabled or search-dimmed folder button allows edges to show through",
			);
			for (const themePanel of [
				"rgba(20, 20, 20, 0.4)",
				"rgba(245, 245, 245, 0.6)",
			]) {
				host.style.setProperty("--background-secondary", themePanel);
				pixel.clearRect(0, 0, 1, 1);
				pixel.fillStyle = getComputedStyle(parentGroup).backgroundColor;
				pixel.fillRect(0, 0, 1, 1);
				assert(
					pixel.getImageData(0, 0, 1, 1).data[3] === 255,
					"folder control surface is translucent",
				);
			}
			host.style.removeProperty("--background-secondary");
			parent.click();
			assert(
				parent.getAttribute("aria-disabled") === "true" &&
					document.activeElement === parent &&
					frame.height.baseVal.value === 48,
				"busy control accepted input or lost focus",
			);
			graph.setSettingsState(true, false);
			assert(
				parent.title === "Сжатый" &&
					parent.getAttribute("aria-label") === "Сжатый — A" &&
					full.getAttribute("aria-pressed") === "true",
				"incorrect initial folder label",
			);
			parent.click();
			await settle(host);
			assert(
				Math.abs(parent.getBoundingClientRect().width - buttonWidth) <
					0.05 &&
					Math.abs(
						heading.getBoundingClientRect().width - headingWidth,
					) < 0.05 &&
					glyph.getAttribute("d") === compress,
				"changing density resized the header or redrew its icons",
			);
			const text = card.querySelector(".gg-note-label-text");
			assert(
				parent.getAttribute("aria-pressed") === "true" &&
					full.getAttribute("aria-pressed") === "false" &&
					document.activeElement === parent,
				"toggle lost state or focus",
			);
			assert(
				frame.height.baseVal.value === 24 &&
					childFrame.height.baseVal.value === 48,
				"parent compacted its descendant",
			);
			assert(
				getComputedStyle(text).whiteSpace === "nowrap" &&
					getComputedStyle(text).textOverflow === "ellipsis",
				"compact text still wraps",
			);
			const actions = parentGroup
				.closest(".gg-folder-actions")
				.getBoundingClientRect();
			const column = frame.getBoundingClientRect();
			assert(
				Math.abs(actions.left - column.left) < 0.1 &&
					actions.right <= column.right + 0.1 &&
					actions.top > heading.getBoundingClientRect().bottom &&
					actions.bottom < column.top,
				"folder controls must sit below the title and align with the file column",
			);
			assert(
				card.classList.contains("is-match") &&
					host
						.querySelector(".gg-stage")
						.getAttribute("transform") === camera,
				"toggle discarded search or camera",
			);
			card.dispatchEvent(new MouseEvent("click", { bubbles: true }));
			assert(opened.path === "A/one.md", "compact file cannot be opened");
			full.click();
			await settle(host);
			assert(
				full.getAttribute("aria-pressed") === "true" &&
					card.getAttribute("transform") === y &&
					frame.height.baseVal.value === 48,
				"expanding failed to restore the original position and size",
			);
		},
	);

	await checkGraph(
		"bulk actions include filtered folders and root files while leaving new folders expanded",
		async ({ host, graph }) => {
			const data = {
				...fixture,
				notes: [...fixture.notes, note("root.md")],
			};
			await graph.setData(data);
			const settings = host.querySelector(".gg-settings-toggle");
			const panel = host.querySelector(".gg-settings-panel");
			const bulkGroup = host.querySelector(".gg-density-panel");
			const bulk = bulkGroup.querySelector(
				'[data-display-mode="compact"]',
			);
			const full = bulkGroup.querySelector('[data-display-mode="full"]');
			const hide = bulkGroup.querySelector(
				'[data-display-mode="folded"]',
			);
			assert(
				bulkGroup.querySelectorAll("button").length === 3 &&
					panel.hidden &&
					!panel.contains(bulk) &&
					bulk.querySelector("svg") &&
					!bulk.textContent,
				"density icon must be usable with the settings panel closed",
			);
			const search = host.querySelector(".gg-search");
			search.value = "two";
			search.dispatchEvent(new Event("input"));
			const height = (id) =>
				host.querySelector(`[data-note="${id}"] rect`).height.baseVal
					.value;
			graph.setSettingsState(false, false);
			bulk.click();
			assert(
				bulk.getAttribute("aria-disabled") === "true" &&
					height("A/one.md") === 48,
				"unavailable bulk action accepted input",
			);
			graph.setSettingsState(true, false);
			assert(
				full.getAttribute("aria-pressed") === "true",
				"wrong initial selection",
			);
			const glyph = bulk.querySelector("path");
			const inward = glyph.getAttribute("d");
			bulk.focus();
			bulk.click();
			await settle(host);
			assert(
				panel.hidden &&
					bulk.getAttribute("aria-pressed") === "true" &&
					bulk.querySelector("path") === glyph &&
					glyph.getAttribute("d") === inward,
				"density selection did not update in place",
			);
			const folderButton = host.querySelector(
				'.gg-folder-display [data-display-mode="compact"]',
			);
			const folderIcon = folderButton.firstChild;
			graph.localize();
			const panelToggle = host.querySelector(".gg-settings-toggle");
			assert(
				panelToggle.title === "Открыть настройки графа" &&
					panelToggle.getAttribute("aria-label") ===
						panelToggle.title &&
					folderButton.title === "Сжатый" &&
					folderButton.firstChild === folderIcon,
				"refresh rewrote the folder icon or mislabeled the open settings panel",
			);
			assert(
				document.activeElement === bulk &&
					height("A/one.md") === 24 &&
					height("A/B/two.md") === 24 &&
					height("root.md") === 24,
				"bulk collapse missed filtered folders or the root, or lost focus",
			);
			await graph.setData({
				...data,
				notes: [...data.notes, note("New/f.md")],
			});
			assert(
				height("New/f.md") === 48 &&
					height("A/one.md") === 24 &&
					height("root.md") === 24,
				"new folder inherited a past bulk command or changed existing cards",
			);
			assert(
				!bulkGroup.querySelector('[aria-pressed="true"]'),
				"new folder did not clear the selection for mixed modes",
			);
			bulk.click();
			await settle(host);
			assert(
				height("New/f.md") === 24 &&
					bulk.getAttribute("aria-pressed") === "true",
				"mixed state did not compact remaining folders",
			);
			settings.click();
			assert(
				!panel.hidden && !panel.querySelector(".gg-density-panel"),
				"settings still contains bulk density actions",
			);
			full.click();
			await settle(host);
			assert(
				[...host.querySelectorAll(".gg-note-card")].every(
					(frame) => frame.height.baseVal.value === 48,
				),
				"bulk expand missed a card",
			);
			await graph.setData({
				folders: ["Empty"],
				notes: [],
				links: [],
			});
			assert(
				hide.getAttribute("aria-disabled") === "false",
				"folders without files cannot be hidden",
			);
			await graph.setData({ folders: [], notes: [], links: [] });
			assert(
				[...bulkGroup.querySelectorAll("button")].every(
					(button) => button.getAttribute("aria-disabled") === "true",
				),
				"an empty graph still offered a bulk mode",
			);
		},
	);

	await checkGraph(
		"size-priority updates move existing cards without losing state",
		async ({ host, graph }) => {
			await graph.setLayoutBalance(100);
			const notes = [1, 6, 4].flatMap((count, index) =>
				Array.from({ length: count }, (_, row) =>
					note(`${String.fromCharCode(65 + index)}/${row}.md`),
				),
			);
			await graph.setData({ folders: [], notes, links: [] });
			const blockX = (id) =>
				host
					.querySelector(`[data-folder="${id}"]`)
					.transform.baseVal.consolidate().matrix.e;
			assert(
				blockX("B") < blockX("C") && blockX("C") < blockX("A"),
				"larger blocks did not receive left-to-right priority on equal heights",
			);
			assert(
				host.querySelector(".gg-folder").getAttribute("data-folder") ===
					"A",
				"packing priority changed the accessible result order",
			);
			const card = host.querySelector('[data-note="B/0.md"]');
			const link = card.querySelector(".gg-note-link");
			link.focus();
			const search = host.querySelector('input[type="search"]');
			search.value = "0";
			search.dispatchEvent(new Event("input"));
			const camera = host
				.querySelector(".gg-stage")
				.getAttribute("transform");
			const position = card.getAttribute("transform");
			await graph.setData({
				folders: [],
				notes: [
					...notes,
					...Array.from({ length: 6 }, (_, row) =>
						note(`A/${row + 1}.md`),
					),
				],
				links: [],
			});
			assert(
				blockX("A") < blockX("B"),
				"changed block size did not update packing priority",
			);
			assert(
				card.getAttribute("transform") !== position,
				"existing card did not follow its moved block",
			);
			assert(
				host.querySelector('[data-note="B/0.md"]') === card &&
					document.activeElement === link,
				"packing priority replaced or unfocused the existing card",
			);
			assert(
				host.querySelector(".gg-stage").getAttribute("transform") ===
					camera && card.classList.contains("is-match"),
				"packing priority reset the camera or search",
			);
		},
	);

	await checkGraph(
		"expanded note names use up to three lines without folder subtitles",
		async ({ host, graph }) => {
			const labels = [
				"Короткое",
				"Длинное имя заметки в две строки",
				"Очень длинное имя заметки, которое занимает гораздо больше двух строк и должно обрезаться",
				"ДлинноеИмяБезПробелов".repeat(8),
			];
			await graph.setData({
				folders: [],
				notes: labels.map((label, index) => ({
					id: `A/file-${index}.md`,
					label,
					folder: "A",
				})),
				links: [],
			});
			assert(
				!host.querySelector(".gg-note-folder"),
				"folder subtitles remain",
			);
			assert(
				host.querySelector('[data-folder="A"] .gg-folder-label')
					.textContent === "A",
				"folder block heading was removed",
			);
			const scale = host.querySelector(".gg-stage").getScreenCTM().a;
			for (const [index, card] of [
				...host.querySelectorAll(".gg-note"),
			].entries()) {
				const label = card.querySelector(".gg-note-label");
				const text = card.querySelector(".gg-note-label-text");
				const frame = card
					.querySelector(".gg-note-card")
					.getBoundingClientRect();
				const rect = text.getBoundingClientRect();
				const lineHeight = parseFloat(
					getComputedStyle(text).lineHeight,
				);
				assert(
					Math.abs(
						rect.height / scale - lineHeight * [1, 2, 3, 3][index],
					) < 0.5 &&
						rect.top > frame.top &&
						rect.bottom < frame.bottom,
					`${index}: wrong number of visible lines`,
				);
				assert(
					Math.abs(
						(rect.top + rect.bottom - frame.top - frame.bottom) /
							scale,
					) < 0.5,
					`${index}: name is not vertically centered`,
				);
				assert(
					rect.left >= frame.left && rect.right <= frame.right,
					`${index}: name overflows card width`,
				);
				assert(
					label.textContent === labels[index] &&
						label.title === `A/file-${index}.md`,
					`${index}: full name or path lost`,
				);
				assert(
					getComputedStyle(text).webkitLineClamp === "3" &&
						getComputedStyle(text).overflow === "hidden",
					`${index}: missing three-line truncation`,
				);
				if (index >= 2) {
					assert(
						text.scrollHeight > text.clientHeight,
						`${index}: long name did not wrap`,
					);
				}
			}
			host.querySelector(
				'.gg-folder-display [data-display-mode="compact"]',
			).click();
			await settle(host);
			const longCard = host.querySelector('[data-note="A/file-3.md"]');
			const line = longCard.querySelector(".gg-note-label-text");
			assert(
				line.scrollWidth > line.clientWidth &&
					Math.abs(line.getBoundingClientRect().height / scale - 16) <
						0.5 &&
					longCard.querySelector(".gg-note-label").title ===
						"A/file-3.md",
				"compact long name is not one truncated line with a full-path tooltip",
			);
		},
	);
}
