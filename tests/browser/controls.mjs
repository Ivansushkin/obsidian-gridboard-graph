import { GraphRenderer } from "../../src/renderer.ts";
import { getTranslator } from "../../src/i18n.ts";
import { PaletteControls } from "../../src/rendering/palette-controls.ts";
import { EMPTY_COLOR_OVERRIDES } from "../../src/settings/palette.ts";
import { assert, note, pressKey, settle } from "./fixture.mjs";

export async function runControls({ check, checkGraph }) {
	await checkGraph(
		"graph settings reveal palette controls on demand",
		({ host }) => {
			const toggle = host.querySelector(".gg-settings-toggle");
			toggle.click();
			try {
				const panel = host.querySelector(".gg-settings-panel");
				const groups = [...panel.querySelectorAll("h3, summary")];
				assert(
					groups.map(({ textContent }) => textContent).join(",") ===
						"Раскладка,Отображение,Цвета",
					"expected layout, display and color blocks",
				);
				assert(
					!panel.querySelector(
						'[aria-labelledby$="-settingsBehavior"]',
					),
					"standalone graph exposed a host-only behavior setting",
				);
				const summary = panel.querySelector("summary");
				const picker = panel.querySelector(".gg-folder-color");
				picker.focus();
				assert(
					!summary.parentElement.open &&
						document.activeElement !== picker,
					"color picker was exposed before expanding Colors",
				);
				summary.click();
				picker.focus();
				assert(
					summary.parentElement.open &&
						document.activeElement === picker,
					"expanding Colors did not reveal the picker",
				);
				summary.focus();
				pressKey(summary, "Escape");
				assert(
					panel.hidden && document.activeElement === toggle,
					"Escape did not return focus to the settings button",
				);
				toggle.click();
				assert(
					summary.parentElement.open,
					"Colors lost its open state when reopening settings",
				);
			} finally {
				if (toggle.getAttribute("aria-expanded") === "true") {
					toggle.click();
				}
			}
		},
	);

	let saveSplitOnOpen;
	await checkGraph(
		"split screen switch uses its label and follows committed host state without changing the scene",
		async ({ host, graph }) => {
			host.querySelector(".gg-settings-toggle").click();
			const headings = [
				...host.querySelectorAll(
					".gg-settings-panel h3, .gg-settings-panel summary",
				),
			];
			assert(
				headings.map(({ textContent }) => textContent).join(",") ===
					"Раскладка,Отображение,Поведение,Цвета",
				"Behavior is missing or out of order",
			);
			const behavior = headings[2].parentElement;
			const toggle = behavior.querySelector('button[role="switch"]');
			assert(toggle, "split screen switch is missing");
			assert(
				!toggle.hasAttribute("aria-describedby") &&
					behavior.textContent ===
						headings[2].textContent + toggle.textContent,
				"split screen switch has extra explanatory text",
			);
			assert(
				toggle.getAttribute("aria-checked") === "false" &&
					toggle.getAttribute("aria-label") ===
						"Делить экран при открытии заметок и файлов",
				"split screen switch default or accessible name is wrong",
			);
			const stage = host.querySelector(".gg-stage");
			const camera = stage.getAttribute("transform");
			const changes = [];
			saveSplitOnOpen = (value) => {
				changes.push(value);
				graph.setSettingsState(true, true);
			};
			graph.setSettingsState(false, false);
			toggle.focus();
			toggle.click();
			assert(changes.length === 0, "unavailable settings allowed a save");
			graph.setSettingsState(true, false);
			toggle.click();
			toggle.click();
			assert(
				changes.join(",") === "true" &&
					toggle.getAttribute("aria-checked") === "false" &&
					toggle.getAttribute("aria-disabled") === "true" &&
					document.activeElement === toggle,
				"the switch lost focus or changed before its host confirmed the save",
			);
			graph.setSplitOnOpen(true);
			graph.setSettingsState(true, false);
			assert(
				toggle.getAttribute("aria-checked") === "true" &&
					toggle.getAttribute("aria-disabled") === "false" &&
					stage === host.querySelector(".gg-stage") &&
					stage.getAttribute("transform") === camera,
				"syncing split screen changed the scene or failed to update the switch",
			);
		},
		undefined,
		{ setSplitOnOpen: (value) => saveSplitOnOpen(value) },
	);

	await check(
		"graph toolbar shortcuts remain discoverable when the language changes",
		() => {
			const container = document.createElement("div");
			container.style.cssText = "width:240px;height:220px";
			document.body.append(container);
			let translate = getTranslator("ru", "ru");
			const graph = new GraphRenderer(
				container,
				{ open() {} },
				(...args) => translate(...args),
			);
			try {
				container.querySelector(".gg-settings-toggle").click();
				const panel = container.querySelector(".gg-settings-panel");
				assert(
					!panel.querySelector("kbd"),
					"the shortcut reference belongs in the separate help panel",
				);
				const fit = container.querySelector(
					'[aria-label="Вписать граф в окно"]',
				);
				fit.focus();
				translate = getTranslator("en", "en");
				graph.localize();
				assert(
					document.activeElement === fit &&
						fit.getAttribute("aria-label") ===
							"Fit graph to window",
					"localizing the toolbar replaced its focused fit button",
				);
				assert(
					fit.title === "Fit graph to window (Shift+1 / 0)" &&
						fit.getAttribute("aria-keyshortcuts") === "Shift+1 0",
					"localization did not disclose the fit button's shortcuts",
				);
			} finally {
				graph.dispose();
				container.remove();
			}
		},
	);

	await checkGraph(
		"file sort menu follows folder density and reorders cards without moving the camera",
		async ({ host, graph }) => {
			const density = host.querySelector(".gg-density-panel");
			const menuButton = host.querySelector(".gg-file-sort-toggle");
			assert(
				density.nextElementSibling === menuButton,
				"sort button does not follow folder density",
			);
			const menu = host.querySelector(".gg-file-sort-menu");
			const search = host.querySelector('input[type="search"]');
			const stage = host.querySelector(".gg-stage");
			const canvas = host.querySelector(".gg-canvas");
			const card = host.querySelector('[data-note="A/item 2.png"]');
			const readOrder = () =>
				[...host.querySelectorAll("[data-note]")]
					.sort(
						(first, second) =>
							first.getBoundingClientRect().top -
							second.getBoundingClientRect().top,
					)
					.map((card) => card.getAttribute("data-note"))
					.join(",");
			assert(
				readOrder() === "A/item 2.png,A/Item 10.md",
				"initial file order",
			);
			search.value = "item 2";
			search.dispatchEvent(new Event("input"));
			assert(
				card.classList.contains("is-match"),
				"search did not highlight card",
			);
			host.querySelector(
				".gg-zoom-controls button:not(.gg-panel-toggle)",
			).click();
			const camera = stage.getAttribute("transform");

			menuButton.focus();
			menuButton.click();
			assert(menu.matches(":popover-open"), "sort menu did not open");
			assert(
				menu.getBoundingClientRect().left ===
					menuButton.getBoundingClientRect().left,
				"sort menu is not aligned with the left edge of its button",
			);
			const items = [...menu.querySelectorAll('[role="menuitemradio"]')];
			assert(items.length === 8, "expected eight sort orders");
			const [, , extensionAsc, extensionDesc, modifiedDesc] = items;
			assert(
				extensionAsc.textContent ===
					"По расширению файла (от А до Я)" &&
					extensionDesc.textContent ===
						"По расширению файла (от Я до А)",
				"the two extension orders must follow the name orders",
			);
			assert(
				document.activeElement === items[0],
				"current order not focused",
			);
			menuButton.focus();
			menuButton.click();
			assert(
				!menu.matches(":popover-open"),
				"second click did not close menu",
			);
			menuButton.click();
			items[0].dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "ArrowDown",
					bubbles: true,
				}),
			);
			assert(
				document.activeElement === items[1],
				"ArrowDown did not move focus",
			);
			items[1].click();
			const link = card.querySelector(".gg-note-link");
			link.focus();
			await settle(host);
			assert(
				readOrder() === "A/Item 10.md,A/item 2.png",
				"name descending order",
			);
			assert(
				document.activeElement === link,
				"reordering lost card focus",
			);
			assert(
				card.classList.contains("is-match"),
				"reordering lost search highlight",
			);
			assert(
				stage.getAttribute("transform") === camera,
				"sorting reset the camera",
			);

			const changedDate = (mtime) => ({
				folders: ["A"],
				notes: [
					{ ...note("A/Item 10.md"), mtime: 30 },
					{ ...note("A/item 2.png"), mtime },
				],
				links: [],
			});
			const nameSorted = graph.setData(changedDate(40));
			assert(
				canvas.getAttribute("aria-busy") !== "true",
				"date-only update recalculated a name-sorted layout",
			);
			await nameSorted;
			canvas.focus({ preventScroll: true });
			menuButton.click();
			assert(
				items[1].getAttribute("aria-checked") === "true",
				"selection was not confirmed",
			);
			modifiedDesc.click();
			await settle(host);
			assert(
				readOrder() === "A/item 2.png,A/Item 10.md",
				"date ordering did not use the latest snapshot",
			);
			await graph.setData(changedDate(20));
			assert(
				readOrder() === "A/Item 10.md,A/item 2.png",
				"changed date did not reorder cards",
			);
			const settingsToggle = host.querySelector(".gg-settings-toggle");
			settingsToggle.click();
			menuButton.click();
			assert(
				settingsToggle.getAttribute("aria-expanded") === "false",
				"the sort button did not dismiss graph settings",
			);
			pressKey(document.activeElement, "Escape");
			assert(
				!menu.matches(":popover-open") &&
					document.activeElement === menuButton,
				"Escape did not close and restore focus",
			);
			pressKey(menuButton, "Escape", { repeat: true });
			assert(
				settingsToggle.getAttribute("aria-expanded") === "false" &&
					document.activeElement === menuButton,
				"holding Escape changed focus or reopened settings",
			);

			await graph.setData(changedDate(40));
			menuButton.click();
			pressKey(document.activeElement, "ArrowUp");
			pressKey(document.activeElement, "ArrowUp");
			assert(
				document.activeElement === extensionAsc,
				"ArrowUp did not focus the ascending extension order",
			);
			extensionAsc.click();
			link.focus();
			await settle(host);
			assert(
				readOrder() === "A/Item 10.md,A/item 2.png",
				"extension sorting did not put Markdown first",
			);
			assert(
				stage.getAttribute("transform") === camera,
				`extension sorting changed the camera from ${camera} to ${stage.getAttribute("transform")}`,
			);
			assert(
				document.activeElement === link,
				"extension sorting lost card focus",
			);
			canvas.focus({ preventScroll: true });
			menuButton.click();
			assert(
				document.activeElement === extensionAsc &&
					extensionAsc.getAttribute("aria-checked") === "true",
				"the ascending extension order was not confirmed",
			);
			pressKey(extensionAsc, "ArrowDown");
			assert(
				document.activeElement === extensionDesc,
				"ArrowDown did not focus the descending extension order",
			);
			extensionDesc.click();
			await settle(host);
			assert(
				readOrder() === "A/item 2.png,A/Item 10.md" &&
					extensionDesc.getAttribute("aria-checked") === "true" &&
					stage.getAttribute("transform") === camera,
				"descending extension order did not put Markdown last with camera preserved",
			);
		},
		{
			folders: ["A"],
			notes: [
				{ ...note("A/Item 10.md"), mtime: 30 },
				{ ...note("A/item 2.png"), mtime: 10 },
			],
			links: [],
		},
	);

	await checkGraph(
		"camera controls work alongside collapsed settings",
		({ host }) => {
			const toggle = host.querySelector(".gg-settings-toggle");
			const panel = host.querySelector(".gg-settings-panel");
			assert(toggle && panel, "settings panel is missing");
			assert(
				panel.hidden &&
					toggle.getAttribute("aria-expanded") === "false",
				"settings start expanded",
			);
			assert(
				toggle.getAttribute("aria-controls") === panel.id,
				"toggle does not identify its panel",
			);
			const buttons = toggle.closest(".gg-view-buttons");
			const zoom = buttons.querySelector(".gg-zoom-controls");
			assert(zoom, "zoom is unavailable with settings closed");
			const zoomIn = zoom.querySelector('[aria-label="Увеличить"]');
			const zoomOut = zoom.querySelector('[aria-label="Уменьшить"]');
			const fit = buttons.querySelector(
				'[aria-label="Вписать граф в окно"]',
			);
			const density = buttons.querySelector(".gg-density-panel");
			const sort = buttons.querySelector(".gg-file-sort-toggle");
			const viewport = host.querySelector(".gg-viewport");
			const viewportBounds = viewport.getBoundingClientRect();
			const grid = buttons.querySelector(".gg-grid-toggle");
			const layout = [grid, density, sort, toggle].map((control) =>
				control.getBoundingClientRect(),
			);
			const settingsBounds = layout[3];
			assert(
				layout[0].left - viewportBounds.left <= 16 &&
					viewportBounds.right - settingsBounds.right <= 16 &&
					layout.every(
						(rect, index) =>
							rect.top === layout[0].top &&
							(index === 0 ||
								layout[index - 1].right <= rect.left),
					),
				"expected grid, density and sort at left and settings at right",
			);
			assert(
				fit.querySelector('svg[aria-hidden="true"]') &&
					fit.textContent === "",
				"fit must be an accessible icon button",
			);
			const label = zoom.querySelector(".gg-zoom-label");
			const zoomBounds = [zoomIn, label, zoomOut, fit].map((control) =>
				control.getBoundingClientRect(),
			);
			assert(
				zoomBounds.every(
					(rect, index) =>
						Math.abs(
							rect.left +
								rect.right -
								settingsBounds.left -
								settingsBounds.right,
						) < 1 &&
						rect.top >
							(zoomBounds[index - 1] ?? settingsBounds).bottom,
				),
				"zoom in, percentage, zoom out and Fit must stack under settings",
			);
			const shortcuts = zoom
				.querySelector(".gg-shortcuts-toggle")
				.getBoundingClientRect();
			const innerGap = zoomBounds[1].top - zoomBounds[0].bottom;
			const before = zoomBounds[0].top - shortcuts.bottom;
			const after = zoomBounds[3].top - zoomBounds[2].bottom;
			assert(
				before > innerGap && Math.abs(before - after) < 1,
				"the zoom group needs equal spacing from shortcuts and Fit",
			);
			const stage = host.querySelector(".gg-stage");
			fit.click();
			const fitted = stage.getAttribute("transform");
			const fittedLabel = label.textContent;
			zoomOut.click();
			const reduced = label.textContent;
			zoomIn.click();
			assert(
				parseFloat(reduced) < parseFloat(fittedLabel) &&
					parseFloat(label.textContent) > parseFloat(reduced),
				"zoom buttons did not update the displayed percentage",
			);
			zoomOut.click();
			fit.focus();
			fit.click();
			assert(
				stage.getAttribute("transform") === fitted &&
					document.activeElement === fit &&
					panel.hidden,
				"fit did not restore the camera with settings closed",
			);
			const search = viewport.querySelector(".gg-search");
			const filters = viewport.querySelector(".gg-search-filters");
			assert(
				search &&
					filters &&
					buttons.contains(search) &&
					buttons.contains(filters),
				"search and filters must be in the canvas toolbar",
			);
			const searchBounds = search.getBoundingClientRect();
			const filterBounds = filters.getBoundingClientRect();
			const quickActions = buttons.querySelector(
				".gg-quick-actions-panel",
			);
			const quickActionsRight =
				quickActions.getBoundingClientRect().right;
			assert(
				quickActionsRight < searchBounds.left &&
					searchBounds.right < filterBounds.left &&
					filterBounds.right < settingsBounds.left &&
					Math.abs(searchBounds.top - layout[0].top) <= 1 &&
					searchBounds.top === filterBounds.top,
				"search and filters must share the toolbar row between the side controls",
			);
			assert(
				filters.querySelectorAll("button").length === 4,
				"missing search filters",
			);
			assert(
				filters
					.querySelector('[data-search-scope="all"]')
					.getAttribute("aria-pressed") === "true",
				"default scope is not all",
			);
			toggle.click();
			assert(
				!panel.hidden &&
					toggle.getAttribute("aria-expanded") === "true",
				"settings did not expand",
			);
			assert(
				document.activeElement ===
					panel.querySelector(".gg-layout-balance"),
				"opening did not focus first settings control",
			);
			search.focus();
			assert(
				search.dispatchEvent(
					new KeyboardEvent("keydown", {
						key: "Escape",
						bubbles: true,
						cancelable: true,
					}),
				) && !panel.hidden,
				"settings intercepted Escape in the search field",
			);
			assert(
				document.elementFromPoint(
					(quickActionsRight + searchBounds.left) / 2,
					layout[0].top + 2,
				) === host.querySelector(".gg-canvas"),
				"space beside search blocks graph input",
			);
			for (const selector of [
				".gg-layout-balance",
				".gg-block-spacing",
			]) {
				assert(
					panel.querySelector(selector),
					`missing control: ${selector}`,
				);
			}
			assert(
				!panel.querySelector("select, input[type=checkbox]"),
				"profile preferences should stay in plugin settings",
			);
			const root = host.querySelector(".gg-root");
			const rootBounds = root.getBoundingClientRect();
			assert(
				root.children.length === 1 &&
					root.firstElementChild === viewport &&
					viewportBounds.top === rootBounds.top &&
					viewportBounds.bottom === rootBounds.bottom,
				"the canvas must fill the view without a separate header",
			);
			toggle.click();
			host.style.width = "220px";
			const narrowView = viewport.getBoundingClientRect();
			const settings = toggle.getBoundingClientRect();
			assert(
				settings.right <= narrowView.right &&
					[density, sort].every((control) => {
						const rect = control.getBoundingClientRect();
						return (
							rect.left >= narrowView.left &&
							rect.right <= settings.left
						);
					}),
				"controls are clipped or overlap settings in a narrow tab",
			);
			const narrowZoom = zoom.getBoundingClientRect();
			assert(
				narrowZoom.right <= narrowView.right &&
					narrowZoom.top > settings.bottom &&
					narrowZoom.bottom <= narrowView.bottom &&
					search.closest(".gg-search-panel").getBoundingClientRect()
						.right < narrowZoom.left,
				"zoom control is clipped or overlaps the search panel in a narrow tab",
			);
		},
	);

	await checkGraph(
		"search shrinks after the gaps between toolbar controls reach their minimum",
		({ host }) => {
			const toggle = host.querySelector(".gg-settings-toggle");
			const quickActions = host.querySelector(".gg-quick-actions-panel");
			const search = host.querySelector(".gg-search");
			const filters = host.querySelector(".gg-search-filters");
			const searchAtWidth = (width) => {
				host.style.width = `${width}px`;
				const searchBox = search.getBoundingClientRect();
				const filterBox = filters.getBoundingClientRect();
				const settingsBox = toggle.getBoundingClientRect();
				const left =
					searchBox.left -
					quickActions.lastElementChild.getBoundingClientRect().right;
				const right = settingsBox.left - filterBox.right;
				assert(
					Math.abs(left - right) < 1 &&
						searchBox.top === settingsBox.top &&
						filterBox.top === settingsBox.top &&
						filterBox.height === settingsBox.height,
					`search is not centered between side controls at ${width}px`,
				);
				return { gap: left, inputWidth: searchBox.width };
			};
			const wide = searchAtWidth(2200);
			const medium = searchAtWidth(1000);
			const compact = searchAtWidth(600);
			assert(
				wide.inputWidth === 424 &&
					medium.inputWidth === 424 &&
					wide.gap > medium.gap &&
					medium.gap > compact.gap &&
					compact.gap === 12 &&
					compact.inputWidth < medium.inputWidth,
				"search must shrink only after both gaps reach their minimum",
			);
			host.style.width = "599px";
			assert(
				search.getBoundingClientRect().top >=
					toggle.getBoundingClientRect().bottom,
				"search did not move below the quick actions in a narrow tab",
			);
		},
	);

	await check(
		"search scope waits for committed settings and survives a failed save",
		async () => {
			const container = document.createElement("div");
			container.style.cssText = "width:1000px;height:600px";
			document.body.append(container);
			let finish;
			let fail = false;
			const renderer = new GraphRenderer(
				container,
				{
					open() {},
					setSearchScope: async (value) => {
						if (fail) {
							throw new Error(
								"Synthetic search scope save failure",
							);
						}
						renderer.setSettingsState(true, true);
						await new Promise((resolve) => {
							finish = resolve;
						});
						renderer.setSearchScope(value);
						renderer.setSettingsState(true, false);
					},
				},
				getTranslator("en", "en"),
			);
			try {
				const selected = () =>
					container.querySelector('[aria-pressed="true"]').dataset
						.searchScope;
				const folders = container.querySelector(
					'[data-search-scope="folders"]',
				);
				folders.focus();
				folders.click();
				assert(
					document.activeElement === folders,
					"saving search scope lost keyboard focus",
				);
				assert(
					selected() === "all" &&
						!folders.disabled &&
						folders.getAttribute("aria-disabled") === "true",
					"uncommitted scope applied or not disabled",
				);
				finish();
				await new Promise(requestAnimationFrame);
				assert(
					selected() === "folders" &&
						folders.getAttribute("aria-disabled") === "false" &&
						document.activeElement === folders,
					"committed scope not applied",
				);
				fail = true;
				const files = container.querySelector(
					'[data-search-scope="files"]',
				);
				files.focus();
				files.click();
				await new Promise(requestAnimationFrame);
				assert(selected() === "folders", "failed save changed scope");
				assert(
					document.activeElement === files,
					"failed scope save lost focus",
				);
				renderer.setSettingsState(false, false);
				assert(
					folders.getAttribute("aria-disabled") === "true" &&
						!container.querySelector(".gg-search").disabled,
					"unavailable settings disable search text",
				);
				renderer.setSearchScope("notes");
				assert(selected() === "notes", "external scope not applied");
			} finally {
				renderer.dispose();
				container.remove();
			}
		},
	);

	await check(
		"both sliders preview without saving, Escape cancels and change commits the final pair",
		async () => {
			const container = document.createElement("div");
			container.style.cssText = "width:1000px;height:600px";
			document.body.append(container);
			const saved = [];
			const renderer = new GraphRenderer(
				container,
				{
					open() {},
					previewLayoutPreferences: (value) =>
						renderer.previewLayoutPreferences(value),
					commitLayoutPreferences: async (value) => {
						saved.push(value);
						await renderer.setLayoutPreferences(
							value.layoutBalance,
							value.blockSpacing,
						);
					},
				},
				getTranslator("en", "en"),
			);
			try {
				await renderer.setData({
					folders: ["A", "B", "C"],
					notes: [note("A/a.md"), note("B/b.md"), note("C/c.md")],
					links: [],
				});
				container.querySelector(".gg-settings-toggle").click();
				const card = container.querySelector('[data-note="C/c.md"]');
				const initial = card.getAttribute("transform");
				const balance = container.querySelector(".gg-layout-balance");
				const spacing = container.querySelector(".gg-block-spacing");
				const stage = container.querySelector(".gg-stage");
				const canvas = container.querySelector(".gg-canvas");
				const assertLiveFit = (slider) => {
					const live = stage.getAttribute("transform");
					pressKey(canvas, "0");
					assert(
						stage.getAttribute("transform") === live,
						`${slider} input did not fit the preview`,
					);
				};
				balance.value = "100";
				balance.dispatchEvent(new Event("input"));
				await new Promise(requestAnimationFrame);
				await settle(container);
				assert(
					card.getAttribute("transform") !== initial,
					"balance did not update geometry on input",
				);
				assertLiveFit("balance");
				const row = card.getAttribute("transform");
				spacing.value = "224";
				spacing.dispatchEvent(new Event("input"));
				await new Promise(requestAnimationFrame);
				await settle(container);
				assert(
					card.getAttribute("transform") !== row &&
						saved.length === 0,
					"spacing did not preview or a draft was saved",
				);
				assertLiveFit("spacing");
				spacing.dispatchEvent(
					new KeyboardEvent("keydown", {
						key: "Escape",
						bubbles: true,
						cancelable: true,
					}),
				);
				await settle(container);
				spacing.dispatchEvent(new Event("change"));
				await settle(container);
				assert(
					card.getAttribute("transform") === initial &&
						saved.length === 0 &&
						balance.value === "0" &&
						spacing.value === "112",
					"Escape committed or failed to restore the layout",
				);
				balance.value = "100";
				balance.dispatchEvent(new Event("input"));
				balance.dispatchEvent(new Event("change"));
				await settle(container);
				assert(
					saved.length === 1 &&
						saved[0].layoutBalance === 100 &&
						saved[0].blockSpacing === 112,
					"change did not save the final pair exactly once",
				);
				assert(
					container.querySelector('[data-note="C/c.md"]') === card,
					"live input replaced existing cards",
				);
			} finally {
				renderer.dispose();
				container.remove();
			}
		},
	);

	await check(
		"a completed spacing save preserves a newer slider draft",
		async () => {
			const container = document.createElement("div");
			document.body.append(container);
			let finish;
			const renderer = new GraphRenderer(
				container,
				{
					open() {},
					commitLayoutPreferences: async (value) => {
						await renderer.setLayoutPreferences(
							value.layoutBalance,
							value.blockSpacing,
						);
						await new Promise((resolve) => {
							finish = resolve;
						});
					},
				},
				getTranslator("en", "en"),
			);
			try {
				const slider = container.querySelector(".gg-block-spacing");
				slider.value = "224";
				slider.dispatchEvent(new Event("change"));
				await new Promise((resolve) => setTimeout(resolve, 0));
				slider.value = "4";
				slider.dispatchEvent(new Event("input"));
				finish();
				await new Promise((resolve) => setTimeout(resolve, 0));
				assert(
					slider.value === "4" &&
						container.querySelector(".gg-spacing-value").value ===
							"4 px",
					"the previous spacing save overwrote a newer draft",
				);
				slider.dispatchEvent(new Event("change"));
				await new Promise((resolve) => setTimeout(resolve, 0));
				finish();
				await new Promise((resolve) => setTimeout(resolve, 0));
				assert(
					slider.value === "4",
					"the newer spacing choice was lost",
				);
			} finally {
				renderer.dispose();
				container.remove();
			}
		},
	);

	await checkGraph(
		"block spacing changes a fitted scene on input and preserves card state on commit",
		async ({ host, graph }) => {
			const input = host.querySelector(".gg-block-spacing");
			assert(
				input?.min === "0" &&
					input.max === "500" &&
					input.step === "4" &&
					input.value === "112",
				"spacing slider limits or default are wrong",
			);
			await graph.setLayoutBalance(-100);
			const assertFrameGap = (expected) => {
				const frames = [...host.querySelectorAll(".gg-folder-frame")]
					.filter((frame) => !frame.dataset.folderFrame.includes("/"))
					.map((frame) => ({
						top: frame.transform.baseVal.getItem(0).matrix.f,
						height: Number(frame.getAttribute("height")),
					}))
					.sort((a, b) => a.top - b.top);
				assert(frames.length > 1, "fixture needs stacked frames");
				for (let index = 1; index < frames.length; index++) {
					const previous = frames[index - 1];
					const gap =
						frames[index].top - previous.top - previous.height;
					assert(
						Math.abs(gap - expected) < 0.01,
						`expected a vertical gap of ${expected}, got ${gap}`,
					);
				}
			};
			assertFrameGap(112);
			const card = host.querySelector('[data-note="A/one.md"]');
			const link = card.querySelector(".gg-note-link");
			link.focus();
			const search = host.querySelector(".gg-search");
			search.value = "one";
			search.dispatchEvent(new Event("input"));
			const folder = host.querySelector('[data-folder="Empty"]');
			const before = folder.getAttribute("transform");
			input.value = "500";
			input.dispatchEvent(new Event("input"));
			assert(
				host.querySelector(".gg-spacing-value").value === "500 px",
				"spacing preview is missing",
			);
			await new Promise(requestAnimationFrame);
			await settle(host);
			assertFrameGap(500);
			assert(
				folder.getAttribute("transform") !== before,
				"input did not recalculate layout before commit",
			);
			input.dispatchEvent(new Event("change"));
			await settle(host);
			assertFrameGap(500);
			assert(
				folder.getAttribute("transform") !== before &&
					input.value === "500",
				"spacing commit did not reflow the graph",
			);
			assert(
				host.querySelector('[data-note="A/one.md"]') === card &&
					document.activeElement === link &&
					search.value === "one",
				"spacing lost cards, focus or search",
			);
			graph.setSettingsState(false, false);
			assert(input.disabled, "spacing enabled before settings are ready");
			graph.setSettingsState(true, true);
			assert(input.disabled, "spacing enabled while saving");
			graph.setSettingsState(true, false);
			assert(!input.disabled, "spacing stayed disabled");
			await graph.setLayoutPreferences(0, 0);
			await graph.setLayoutPreferences(-100, 500);
			await graph.setBlockSpacing(112);
			assert(
				folder.getAttribute("transform") === before,
				"returning spacing did not restore the scene",
			);
			search.value = "";
			search.dispatchEvent(new Event("input"));
			await graph.setLayoutBalance(0);
		},
	);

	await checkGraph(
		"theme palettes inherit Obsidian colors, isolate edits and reset in place",
		async ({ host, graph }) => {
			await graph.setData({
				folders: [],
				notes: [
					"one.md",
					"two.json",
					"three.png",
					"four.pdf",
					"five.cjs",
					"six.txt",
				].map((path) => note(`A/${path}`)),
				links: [],
			});
			const cards = [...host.querySelectorAll(".gg-note")];
			for (const card of cards) {
				card.querySelector(".gg-note-card").style.transition = "none";
			}
			const panel = host.querySelector(".gg-settings-panel");
			host.querySelector(".gg-settings-toggle").click();
			panel.querySelector("summary").click();
			const reset = panel.querySelector(".gg-reset-palette");
			const resetDisabled = () =>
				reset.getAttribute("aria-disabled") === "true";
			const themeTitle = panel.querySelector(".gg-palette-theme");
			const input = panel.querySelector('[data-file-color="script"]');
			const folder = panel.querySelector(".gg-folder-color");
			const frame = host.querySelector(".gg-folder-frame");
			const beforeFolder = getComputedStyle(frame).fill;
			const stage = host.querySelector(".gg-stage");
			const camera = stage.getAttribute("transform");
			const canvas = document.createElement("canvas");
			canvas.width = canvas.height = 1;
			const context = canvas.getContext("2d", {
				willReadFrequently: true,
			});
			const luminance = (value) => {
				context.clearRect(0, 0, 1, 1);
				context.fillStyle = value;
				context.fillRect(0, 0, 1, 1);
				const pixel = context.getImageData(0, 0, 1, 1).data;
				return [0.2126, 0.7152, 0.0722].reduce((sum, weight, index) => {
					const channel = pixel[index] / 255;
					return (
						sum +
						weight *
							(channel <= 0.04045
								? channel / 12.92
								: ((channel + 0.055) / 1.055) ** 2.4)
					);
				}, 0);
			};
			const contrast = (foreground, background) => {
				const a = luminance(foreground),
					b = luminance(background);
				return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
			};
			const activate = (picker) => {
				picker.dispatchEvent(
					new MouseEvent("click", { cancelable: true }),
				);
			};
			const change = (picker, color) => {
				picker.value = color;
				picker.dispatchEvent(new Event("change"));
			};
			for (const theme of ["dark", "light"]) {
				host.className = `theme-${theme}`;
				graph.refreshPalette();
				assert(resetDisabled(), "unchanged palette can be reset");
				for (const card of cards) {
					const background = getComputedStyle(
						card.querySelector(".gg-note-card"),
					);
					const ink = getComputedStyle(
						card.querySelector(".gg-note-label"),
					).color;
					const icon = getComputedStyle(
						card.querySelector(".gg-note-icon"),
					).color;
					assert(
						contrast(ink, background.fill) >= 4.5,
						`${theme}: low text contrast`,
					);
					assert(
						contrast(icon, background.fill) >= 3,
						`${theme}: low icon contrast`,
					);
					assert(
						contrast(background.stroke, background.fill) >= 3,
						`${theme}: low outline contrast`,
					);
				}
			}
			assert(
				themeTitle.textContent === "Светлая тема",
				"wrong localized theme name",
			);
			const defaultLight = input.value;
			host.style.setProperty("--color-purple", "#638946");
			graph.refreshPalette();
			const themedLight = input.value;
			assert(
				themedLight !== defaultLight,
				"overridden CSS token did not change swatch",
			);
			input.focus();
			activate(input);
			change(input, "#123456");
			activate(folder);
			change(folder, "#22c55e");
			host.style.setProperty("--color-purple", "#888877");
			graph.refreshPalette();
			assert(
				input.value === "#123456",
				"theme token replaced a manual color",
			);
			host.className = "theme-dark";
			graph.refreshPalette();
			assert(
				themeTitle.textContent === "Тёмная тема",
				"theme heading did not update",
			);
			const defaultDark = input.value;
			assert(
				defaultDark !== "#123456" && resetDisabled(),
				"light edits leaked into dark",
			);
			activate(input);
			change(input, "#fedcba");
			activate(input);
			host.className = "theme-light";
			graph.refreshPalette();
			change(input, "#112233");
			assert(
				input.value === "#123456",
				"stale picker changed another theme",
			);
			reset.focus();
			reset.click();
			assert(
				document.activeElement === reset,
				"reset lost keyboard focus",
			);
			assert(
				input.value !== "#123456" && resetDisabled(),
				"reset did not restore theme inheritance",
			);
			host.className = "theme-dark";
			graph.refreshPalette();
			assert(
				input.value === "#fedcba" && !resetDisabled(),
				"reset erased the other palette",
			);
			assert(
				getComputedStyle(frame).fill === beforeFolder,
				"folder override leaked into dark",
			);
			assert(
				[...host.querySelectorAll(".gg-note")].every(
					(card, i) => card === cards[i],
				) && stage.getAttribute("transform") === camera,
				"palette updates rebuilt or moved the graph",
			);
			activate(input);
			graph.setColorOverrides({ light: {}, dark: {} }, 1);
			change(input, "#112233");
			assert(
				input.value === defaultDark,
				"stale picker changed a different scope",
			);
			graph.setSettingsState(false, false);
			assert(
				input.disabled && folder.disabled && resetDisabled(),
				"unavailable palette was editable",
			);
		},
	);

	await checkGraph(
		"a palette uses the nearest theme and clears colors when its container is reused",
		({ host }) => {
			const light = host.appendChild(document.createElement("div"));
			light.className = "theme-light";
			const root = light.appendChild(document.createElement("div"));
			root.className = "theme-dark";
			const input = root.appendChild(document.createElement("input"));
			input.type = "color";
			const create = () => {
				const palette = new PaletteControls(
					root,
					{ setColor() {}, reset() {} },
					getTranslator("en", "en"),
					() => {},
				);
				palette.bindColor(input, "script");
				return palette;
			};
			const first = create();
			try {
				first.sync(
					{
						light: { script: "#123456" },
						dark: { script: "#abcdef" },
					},
					true,
					0,
				);
				assert(
					input.value === "#abcdef" &&
						getComputedStyle(input).color === "rgb(171, 205, 239)",
					"the outer light theme overrode the nearest dark theme",
				);
			} finally {
				first.dispose();
			}
			light.className = "";
			const reopened = create();
			try {
				reopened.sync(EMPTY_COLOR_OVERRIDES, true, 1);
				assert(
					input.value !== "#abcdef",
					"the old scope left its color on the editor",
				);
			} finally {
				reopened.dispose();
				light.remove();
			}
		},
	);

	await checkGraph(
		"color swatches follow Obsidian CSS classes within the same theme",
		async ({ host }) => {
			const style = document.createElement("style");
			style.textContent =
				"body.gg-test-alt-palette { --color-blue: #2255ff; }";
			document.head.append(style);
			try {
				host.querySelector(".gg-settings-toggle").click();
				host.querySelector(".gg-settings-panel summary").click();
				const input = host.querySelector(
					'[data-file-color="markdown"]',
				);
				const icon = host.querySelector(".gg-note-icon");
				const previousColor = getComputedStyle(icon).color;
				const previousSwatch = input.value;
				document.body.classList.add("gg-test-alt-palette");
				assert(
					getComputedStyle(icon).color !== previousColor,
					"test class did not change the graph color",
				);
				await Promise.resolve();
				assert(
					input.value !== previousSwatch,
					"swatch kept the old inherited color",
				);
				document.body.classList.remove("gg-test-alt-palette");
				await Promise.resolve();
				assert(
					input.value === previousSwatch,
					"swatch did not return to the initial color",
				);
			} finally {
				document.body.classList.remove("gg-test-alt-palette");
				style.remove();
			}
		},
	);

	await checkGraph(
		"collapsing preserves search, cards and camera while the graph stays interactive",
		({ host, opened }) => {
			const toggle = host.querySelector(".gg-settings-toggle");
			const panel = host.querySelector(".gg-settings-panel");
			toggle.click();
			const search = host.querySelector(".gg-search");
			const canvas = host.querySelector(".gg-canvas");
			const card = host.querySelector('[data-note="A/one.md"]');
			const position = card.getAttribute("transform");
			search.value = "one";
			search.dispatchEvent(new Event("input"));
			const camera = host
				.querySelector(".gg-stage")
				.getAttribute("transform");
			panel.querySelector(".gg-layout-balance").dispatchEvent(
				new KeyboardEvent("keydown", {
					key: "Escape",
					bubbles: true,
					cancelable: true,
				}),
			);
			assert(
				panel.hidden && document.activeElement === toggle,
				"Escape did not collapse and return focus",
			);
			search.focus();
			assert(
				document.activeElement === search,
				"header search is not focusable with settings collapsed",
			);
			toggle.click();
			assert(
				search.value === "one" && card.classList.contains("is-match"),
				"collapse cleared search",
			);
			assert(
				card.getAttribute("transform") === position &&
					host
						.querySelector(".gg-stage")
						.getAttribute("transform") === camera,
				"toggle changed scene or camera",
			);
			canvas.dispatchEvent(
				new WheelEvent("wheel", { deltaY: -20, cancelable: true }),
			);
			assert(
				!panel.hidden &&
					host
						.querySelector(".gg-stage")
						.getAttribute("transform") !== camera,
				"panel blocks canvas zoom",
			);
			panel.querySelector("h2").click();
			assert(!panel.hidden, "an inside click closed settings");
			card.dispatchEvent(new MouseEvent("click", { bubbles: true }));
			assert(
				panel.hidden && opened.path === "A/one.md",
				"an outside card click must close settings and open the note",
			);
			toggle.click();
			assert(
				!panel.hidden,
				"the settings button did not reopen settings",
			);
			search.focus();
			search.click();
			assert(
				panel.hidden && document.activeElement === search,
				"outside dismissal stole focus from the clicked control",
			);
			search.value = "";
			search.dispatchEvent(new Event("input"));
		},
	);

	await check(
		"balance uses committed values, disables during saving and retries reads",
		async () => {
			const container = document.createElement("div");
			container.style.cssText = "width:1000px;height:600px";
			document.body.append(container);
			let reads = 0;
			let fail = false;
			let finish;
			const fileColorWrites = [];
			const controlled = new GraphRenderer(
				container,
				{
					open() {},
					refreshSettings: () => {
						reads++;
					},
					setPaletteColor: (theme, type, value) => {
						fileColorWrites.push([theme, type, value]);
						throw new Error("synthetic file color save failure");
					},
					commitLayoutPreferences: async (value) => {
						if (fail || value.blockSpacing !== 112) {
							throw new Error("synthetic save failure");
						}
						controlled.setSettingsState(true, true);
						await new Promise((resolve) => {
							finish = resolve;
						});
						await controlled.setLayoutPreferences(
							value.layoutBalance,
							value.blockSpacing,
						);
						controlled.setSettingsState(true, false);
					},
				},
				getTranslator("en", "en"),
			);
			try {
				const toggle = container.querySelector(".gg-settings-toggle");
				const balance = container.querySelector(".gg-layout-balance");
				const color = container.querySelector(".gg-folder-color");
				const script = container.querySelector(
					'[data-file-color="script"]',
				);
				const spacing = container.querySelector(".gg-block-spacing");
				controlled.setSettingsState(false, false);
				container.querySelector(".gg-search").focus();
				toggle.click();
				assert(
					document.activeElement ===
						container.querySelector(".gg-settings-panel summary"),
					"opening unavailable settings did not focus the Colors disclosure",
				);
				assert(
					reads === 1 &&
						balance.disabled &&
						color.disabled &&
						script.disabled,
					"unavailable balance enabled or read not retried",
				);
				assert(
					!container.querySelector(".gg-search").disabled,
					"search disabled with storage",
				);
				controlled.setSettingsState(true, false);
				balance.value = "35";
				balance.dispatchEvent(new Event("change"));
				assert(
					balance.value === "35" &&
						balance.disabled &&
						color.disabled &&
						script.disabled,
					"final preview lost or busy balance enabled",
				);
				finish();
				await new Promise((resolve) => setTimeout(resolve, 0));
				assert(
					balance.value === "35" && !balance.disabled,
					"committed balance was not applied",
				);
				const confirmedFolder = color.value;
				color.value = "#ef4444";
				color.dispatchEvent(new Event("change"));
				await new Promise((resolve) => setTimeout(resolve, 0));
				assert(
					color.value === confirmedFolder && !color.disabled,
					"failed color save replaced the confirmed color",
				);
				controlled.setColorOverrides({
					light: {},
					dark: { script: "#aabbcc" },
				});
				assert(
					script.value === "#aabbcc",
					"external palette did not update the picker",
				);
				script.value = "#123456";
				script.dispatchEvent(new Event("change"));
				assert(
					fileColorWrites.length === 2 &&
						fileColorWrites[1].join() === "dark,script,#123456" &&
						script.value === "#aabbcc" &&
						!script.disabled,
					"failed file color save replaced the confirmed color",
				);
				spacing.value = "224";
				spacing.dispatchEvent(new Event("input"));
				spacing.dispatchEvent(new Event("change"));
				await new Promise((resolve) => setTimeout(resolve, 0));
				assert(
					spacing.value === "112" &&
						!spacing.disabled &&
						container.querySelector(".gg-spacing-value").value ===
							"112 px",
					"failed spacing save replaced the confirmed spacing",
				);
				fail = true;
				balance.value = "-35";
				balance.dispatchEvent(new Event("input"));
				balance.dispatchEvent(new Event("change"));
				await new Promise((resolve) => setTimeout(resolve, 0));
				assert(
					balance.value === "35",
					"rejected write replaced committed balance",
				);
				toggle.click();
				toggle.click();
				assert(
					reads === 2 && balance.value === "35",
					"reopening lost balance or did not reread",
				);
			} finally {
				controlled.dispose();
				container.remove();
			}
		},
	);

	await check(
		"settings stay inside short and narrow panes with reachable controls",
		() => {
			for (const [width, height, searchVisibility] of [
				[1000, 160, "visible"],
				[600, 200, "visible"],
				[599, 200, "hidden"],
				[300, 200, "hidden"],
				[300, 160, "hidden"],
				[220, 200, "hidden"],
			]) {
				const container = document.createElement("div");
				container.style.cssText = `width:${width}px;height:${height}px;overflow:hidden`;
				document.body.append(container);
				const renderer = new GraphRenderer(
					container,
					{ open() {} },
					getTranslator("en", "en"),
				);
				try {
					const toggle = container.querySelector(
						".gg-settings-toggle",
					);
					const search = container.querySelector(".gg-search");
					toggle.click();
					assert(
						getComputedStyle(search).visibility ===
							searchVisibility,
						`${width}x${height}: search visibility with settings open`,
					);
					const panel = container.querySelector(".gg-settings-panel");
					const bounds = panel.getBoundingClientRect();
					const hostBounds = container.getBoundingClientRect();
					const zoom = container.querySelector(".gg-zoom-controls");
					const zoomBounds = zoom.getBoundingClientRect();
					assert(
						zoomBounds.bottom <= hostBounds.bottom &&
							zoomBounds.right <= hostBounds.right &&
							bounds.right < zoomBounds.left,
						`${width}x${height}: zoom is clipped or overlaps open settings`,
					);
					for (const button of container.querySelectorAll(
						".gg-quick-actions-panel button, .gg-settings-toggle",
					)) {
						const buttonBounds = button.getBoundingClientRect();
						assert(
							buttonBounds.left >= hostBounds.left &&
								buttonBounds.right <= hostBounds.right &&
								buttonBounds.bottom <= bounds.top,
							`${width}x${height}: toolbar button is clipped or overlaps settings`,
						);
					}
					assert(
						bounds.bottom <= hostBounds.bottom &&
							bounds.right <= hostBounds.right &&
							bounds.left >= hostBounds.left,
						`${width}x${height}: settings extend beyond pane`,
					);
					const body = panel.querySelector(".gg-settings-body");
					const close = panel.querySelector(".gg-panel-close");
					const closeOffset = () =>
						close.getBoundingClientRect().top -
						panel.getBoundingClientRect().top;
					const initialOffset = closeOffset();
					assert(
						body.scrollHeight > body.clientHeight,
						"short panel did not scroll",
					);
					panel.querySelector("summary").click();
					const lastControl = panel.querySelector(
						'[data-file-color="other"]',
					);
					lastControl.scrollIntoView({ block: "nearest" });
					const controlBounds = lastControl.getBoundingClientRect();
					const visibleBounds = body.getBoundingClientRect();
					assert(
						controlBounds.top >= visibleBounds.top &&
							controlBounds.bottom <= visibleBounds.bottom,
						`${width}x${height}: last setting unreachable`,
					);
					assert(
						closeOffset() === initialOffset &&
							visibleBounds.left +
								body.clientWidth -
								controlBounds.right >=
								12,
						`${width}x${height}: scrolling hid the close button or covered the color picker`,
					);
					toggle.click();
					assert(
						getComputedStyle(search).visibility === "visible",
						`${width}x${height}: search did not return after closing settings`,
					);
				} finally {
					renderer.dispose();
					container.remove();
				}
			}
		},
	);
}
