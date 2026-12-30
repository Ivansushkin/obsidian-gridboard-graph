import { AnalysisScheduler } from "../../src/ai/scheduler.ts";
import { defaultModels } from "../../src/ai/features.ts";
import { generateProperties } from "../../src/ai/property-batch.ts";
import { createPropertySession } from "../../src/obsidian/property-vault.ts";
import { previewProperties } from "../../src/preview-properties.ts";
import { AiManager } from "../../src/ai/manager.ts";
import { createDownload } from "../../src/obsidian/model-download.ts";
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
				const groups = [...panel.querySelectorAll("details > summary")];
				assert(
					groups.map(({ textContent }) => textContent).join(",") ===
						"Раскладка,Отображение,Цвета",
					"expected layout, display and color disclosures",
				);
				assert(
					!panel.querySelector(".gg-split-on-open-toggle"),
					"standalone graph exposed a host-only behavior setting",
				);
				const [layout, display, summary] = groups;
				layout.click();
				display.click();
				assert(
					layout.parentElement.open && display.parentElement.open,
					"opening Display closed Layout",
				);
				layout.click();
				assert(
					!layout.parentElement.open && display.parentElement.open,
					"Layout did not collapse independently",
				);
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
			const sections = [
				...host.querySelectorAll(".gg-settings-body > details"),
			];
			const headings = sections.map((section) =>
				section.querySelector("summary"),
			);
			assert(
				sections.every((section) => !section.open) &&
					!host.querySelector(".gg-settings-panel .gg-ai-settings") &&
					document.activeElement === headings[0] &&
					headings.map(({ textContent }) => textContent).join(",") ===
						"Раскладка,Отображение,Поведение,Цвета",
				"expected folded graph settings with Layout focused",
			);
			const behavior = sections[2];
			headings[2].click();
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
		{
			changeAiSearch() {},
			setSplitOnOpen: (value) => saveSplitOnOpen(value),
		},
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
				const properties = container.querySelector(
					".gg-properties-button",
				);
				assert(
					properties.title === "Hide properties" &&
						properties.getAttribute("aria-label") ===
							"Show note properties",
					"property action or accessible name kept the old language",
				);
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
			const properties = buttons.querySelector(".gg-properties-button");
			const layout = [grid, properties, density, sort, toggle].map(
				(control) => control.getBoundingClientRect(),
			);
			const settingsBounds = layout.at(-1);
			assert(
				layout[0].left - viewportBounds.left <= 16 &&
					viewportBounds.right - settingsBounds.right <= 16 &&
					layout.every(
						(rect, index) =>
							rect.top === layout[0].top &&
							(index === 0 ||
								layout[index - 1].right <= rect.left),
					),
				"expected grid, properties, density and sort at left and settings at right",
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
			assert(
				search &&
					buttons.contains(search) &&
					!buttons.querySelector(".gg-search-filters"),
				"unified search field missing from toolbar",
			);
			const searchBounds = search.getBoundingClientRect();
			const quickActions = buttons.querySelector(
				".gg-quick-actions-panel",
			);
			assert(
				quickActions.getBoundingClientRect().right <
					searchBounds.left &&
					searchBounds.right < settingsBounds.left &&
					Math.abs(searchBounds.top - layout[0].top) <= 1,
				"search must fit between toolbar controls",
			);
			toggle.click();
			assert(
				!panel.hidden &&
					toggle.getAttribute("aria-expanded") === "true",
				"settings did not expand",
			);
			assert(
				document.activeElement === panel.querySelector("summary"),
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
					(quickActions.getBoundingClientRect().right +
						searchBounds.left) /
						2,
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
					[properties, density, sort].every((control) => {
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

			const searchAtWidth = (width) => {
				host.style.width = `${width}px`;
				const searchBox = search.getBoundingClientRect();

				const settingsBox = toggle.getBoundingClientRect();
				const left =
					searchBox.left -
					quickActions.lastElementChild.getBoundingClientRect().right;
				const right =
					settingsBox.left -
					search.closest(".gg-search-panel").getBoundingClientRect()
						.right;
				assert(
					Math.abs(left - right) < 1 &&
						searchBox.top === settingsBox.top &&
						searchBox.height === settingsBox.height,
					`search is not centered between side controls at ${width}px`,
				);
				return { gap: left, inputWidth: searchBox.width };
			};
			const wide = searchAtWidth(2200);
			const medium = searchAtWidth(1000);
			const compact = searchAtWidth(600);
			assert(
				wide.inputWidth === medium.inputWidth &&
					wide.gap > medium.gap &&
					medium.gap > compact.gap &&
					compact.gap >= 10 &&
					compact.inputWidth >= 60 &&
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

	await checkGraph(
		"AI opens under its search button and stays inside the board without overlapping zoom",
		({ host }) => {
			const field = host.querySelector(".gg-search");
			const button = host.querySelector(".gg-ai-toggle");
			const panel = host.querySelector(".gg-ai-panel");
			for (const [width, height] of [
				[220, 160],
				[280, 200],
				[320, 500],
				[599, 245],
				[600, 500],
				[736, 460],
				[1000, 600],
				[1800, 680],
			]) {
				host.style.cssText =
					"width:" + width + "px;height:" + height + "px";
				button.click();
				const search = field.getBoundingClientRect();
				const ai = button.getBoundingClientRect();
				const board = host.getBoundingClientRect();
				const box = panel.getBoundingClientRect();
				const zoom = host
					.querySelector(".gg-zoom-controls")
					.getBoundingClientRect();
				assert(
					search.right < ai.left &&
						ai.width > 0 &&
						search.width > 60 &&
						ai.right < zoom.left,
					"AI button overlaps toolbar at " + width,
				);
				assert(
					box.top > ai.bottom &&
						Math.abs(box.left - search.left) < 1 &&
						Math.abs(box.right - ai.right) < 1 &&
						box.left >= board.left &&
						box.bottom <= board.bottom &&
						box.height > 0 &&
						panel.scrollWidth <= panel.clientWidth,
					"AI is not anchored within board at " + width,
				);
				if (height < 210) {
					const install = panel.querySelector(".gg-ai-primary");
					panel.scrollTop =
						install.getBoundingClientRect().top - box.top - 4;
					const action = install.getBoundingClientRect();
					assert(
						action.top >= box.top &&
							action.bottom <= box.bottom &&
							panel.scrollTop > 0,
						"AI actions cannot be reached in a short split",
					);
					button.click();
					button.click();
					assert(panel.scrollTop === 0, "AI opened scrolled down");
				}
				button.click();
				assert(
					panel.hidden && document.activeElement === button,
					"AI toggle did not close the panel",
				);
			}
		},
	);
	await check(
		"AI installer keeps failures on reopen, ignores cancelled requests and rejects corrupt data",
		async () => {
			let respond;
			let calls = 0;
			const manager = new AiManager(
				{ aiEnabledInstallId: null, settingsScopeRevision: 0 },
				createDownload(
					() =>
						new Promise((resolve) => {
							calls++;
							respond = resolve;
						}),
				),
			);
			let state;
			let updates = 0;
			const wait = async (ready) => {
				const start = performance.now();
				while (!ready()) {
					if (performance.now() - start > 3000) {
						throw Error(
							"installer did not settle: " +
								JSON.stringify(state),
						);
					}
					await new Promise(requestAnimationFrame);
				}
			};
			const sub = manager.subscribe((next) => {
				state = next;
				updates++;
			});
			try {
				await wait(() => state.phase !== "reading");
				assert(
					state.phase === "initial" && !state.error,
					"Installer checks require a disposable profile with empty model storage on port 4317. Use a separate profile on port 4318 for AI benchmarks.",
				);
				assert(!calls, "installer contacted network on startup");
				manager.install();
				manager.install();
				await wait(() => calls > 0);
				manager.cancel();
				await wait(() => state.phase === "initial");
				respond({ status: 404 });
				manager.install();
				await wait(() => calls === 2);
				respond({ status: 404 });
				await wait(() => state.error === "aiMissing");
				const before = updates;
				const close = manager.refresh();
				await wait(() => updates > before);
				close();
				assert(
					state.error === "aiMissing",
					"lost installation failure on reopen",
				);
				manager.install();
				await wait(() => calls === 3);
				respond({
					status: 200,
					arrayBuffer: new ArrayBuffer(86),
					headers: {},
				});
				await wait(() => state.error === "aiInvalid");
				assert(
					state.phase === "initial" && calls === 3,
					"corrupt file reached storage or triggered another request",
				);
			} finally {
				sub();
				manager.dispose();
			}
		},
	);
	const aiWrites = [];
	await checkGraph(
		"AI sliders keep a gesture in its original scope even before the first movement",
		({ host, graph }) => {
			const values = {
				aiSearchMode: "hybrid",
				aiSearchWeight: 50,
				aiSearchStrictness: "medium",
				aiSearchPreferExact: true,
			};
			let revision = 1;
			const sync = () =>
				graph.setSearchOptions(true, [], values, revision);
			sync();
			for (const [selector, value, field, expected] of [
				[".gg-aiWeight", "75", "aiSearchWeight", 75],
				[".gg-aiStrictness", "2", "aiSearchStrictness", "high"],
			]) {
				const range = host.querySelector(selector);
				const base = range.value;
				const start = () =>
					range.dispatchEvent(
						new PointerEvent("pointerdown", { isPrimary: true }),
					);
				const move = () => {
					range.value = value;
					range.dispatchEvent(new Event("input"));
				};
				const commit = () => range.dispatchEvent(new Event("change"));
				for (const moved of [false, true]) {
					start();
					if (moved) {
						move();
					}
					revision++;
					sync();
					pressKey(range, "Shift");
					move();
					commit();
					assert(
						!aiWrites.length && range.value === base,
						"stale slider committed in another scope",
					);
				}
				start();
				range.dispatchEvent(new Event("pointerup"));
				commit();
				start();
				move();
				range.dispatchEvent(new Event("pointercancel"));
				commit();
				assert(
					!aiWrites.length && range.value === base,
					"empty or cancelled gesture saved",
				);
				for (const begin of [
					start,
					() => pressKey(range, "ArrowRight"),
				]) {
					begin();
					move();
					sync();
					assert(
						!aiWrites.length && range.value === value,
						"draft lost or committed too soon",
					);
					commit();
					const saved = aiWrites.shift();
					assert(
						saved?.scope === revision &&
							saved.patch[field] === expected,
						"next gesture lost",
					);
					sync();
				}
			}
		},
		undefined,
		{
			ai: {
				subscribe(listener) {
					listener({ phase: "enabled", id: "synthetic" });
					return () => {};
				},
				refresh() {},
			},
			changeAiSearch(patch, scope) {
				aiWrites.push({ patch, scope });
			},
		},
	);
	const ai = {
		refresh() {
			return () => {};
		},
		subscribe(fn) {
			this.emit = fn;
			fn({ phase: "initial" });
			return () => {};
		},
		subscribeActivity(fn) {
			this.activity = fn;
			fn("idle");
			return () => {
				this.activity = undefined;
			};
		},
		install() {
			this.emit({ phase: "installing", received: 37823987 });
		},
		cancel() {
			this.emit({ phase: "initial" });
		},
		setEnabled(enabled) {
			this.emit({ phase: enabled ? "enabled" : "disabled", id: "one" });
		},
		remove(id) {
			if (id === "one") {
				this.emit({ phase: "initial" });
			}
		},
	};
	await checkGraph(
		"AI properties preview keeps changes local and selects the entire scrolling list",
		async ({ host }) => {
			ai.setEnabled(true);
			host.querySelector(".gg-ai-toggle").click();
			host.querySelectorAll(".gg-ai-tab")[1].click();
			const page = host.querySelector(".gg-ai-properties");
			const beta = page.querySelector(".gg-prop-beta");
			const tip = page.querySelector('[role="tooltip"]');
			assert(tip.hidden, "beta warning shown before hover");
			beta.dispatchEvent(
				new PointerEvent("pointerenter", { pointerType: "mouse" }),
			);
			assert(tip.offsetHeight, "hover did not reveal the beta warning");
			pressKey(beta, "Escape");
			assert(
				tip.hidden && page.offsetHeight,
				"Escape closed the properties panel",
			);
			const [tags, type] = page.querySelectorAll(".gg-prop-head input");
			assert(
				!page.querySelector(".gg-prop-head button"),
				"property names should only toggle their checkboxes",
			);
			const language = page.querySelector("select");
			const question =
				language.parentElement.querySelector(".gg-ai-field-help");
			question.focus();
			question.click();
			assert(
				!tags.checked &&
					page.querySelector(".gg-ai-field-tip:popover-open")?.id ===
						language.getAttribute("aria-describedby"),
				"opening language help changed the selection or lost its explanation",
			);
			pressKey(question, "Escape");
			assert(
				!page.querySelector(":popover-open") &&
					page.offsetHeight &&
					document.activeElement === question,
				"closing property help moved focus or closed the panel",
			);
			const footer = page.querySelector(
				".gg-prop-editor > .gg-prop-footer",
			);
			const generate = footer.querySelector("button");
			assert(!footer.offsetHeight, "empty generation bar takes up space");
			tags.parentElement.querySelector("strong").click();
			assert(
				tags.checked && generate.offsetHeight,
				"first property did not show generation",
			);
			tags.click();
			assert(
				!footer.offsetHeight,
				"generation bar left after deselection",
			);
			type.click();
			assert(generate.offsetHeight, "type alone did not show generation");
			tags.click();
			const [source, rule] = page.querySelectorAll(
				".gg-prop-section select",
			);
			const choose = (select, value) => {
				select.value = value;
				select.dispatchEvent(new Event("change"));
			};
			const sources = [
				...page.querySelectorAll(
					".gg-prop-options > .gg-ai-field select",
				),
			];
			assert(
				sources.length === 2 &&
					sources.every((el) => el.value === "aiPropAuto"),
				"source not automatic",
			);
			const sourceHelp =
				source.parentElement.querySelector(".gg-ai-field-help");
			const sourceTip = document.getElementById(
				source.getAttribute("aria-describedby"),
			);
			const automatic = sourceTip.textContent;
			choose(source, "aiPropExisting");
			sourceHelp.dispatchEvent(
				new PointerEvent("pointerenter", { pointerType: "mouse" }),
			);
			assert(
				sourceTip.offsetHeight &&
					sourceTip.textContent &&
					sourceTip.textContent !== automatic,
				"hover did not reflect the selected source",
			);
			sourceHelp.parentElement.dispatchEvent(
				new PointerEvent("pointerleave"),
			);
			assert(sourceTip.hidden, "source explanation stayed visible");
			choose(source, "aiPropList");
			assert(
				!sourceHelp.offsetWidth &&
					rule.parentElement.querySelector(".gg-ai-field-help")
						.offsetWidth,
				"custom list did not replace the source hint with input help",
			);
			choose(rule, "aiPropOnly");
			assert(generate.disabled, "empty custom list accepted");
			const input = page.querySelector(".gg-prop-input input");
			input.value = "demo, example";
			input.dispatchEvent(new Event("input"));
			assert(
				!generate.disabled && !language.disabled,
				"independent type source lost",
			);
			type.click();
			assert(
				language.disabled,
				"language should not alter literal values",
			);
			generate.click();
			await new Promise(requestAnimationFrame);
			const skipped = page.querySelector(".gg-prop-report");
			assert(skipped && !skipped.open, "missing collapsed reasons");
			skipped.open = true;
			await new Promise(requestAnimationFrame);
			assert(
				skipped.textContent.includes("Archive/Index.md"),
				"missing skipped path",
			);
			const list = page.querySelector(".gg-prop-notes");
			const all = page.querySelector(".gg-prop-all input");
			const apply = page.querySelector(
				".gg-prop-review .gg-prop-primary",
			);
			assert(
				list.scrollHeight > list.clientHeight && list.clientHeight > 0,
				"missing preview scroll",
			);
			assert(
				[...list.querySelectorAll(".gg-prop-path")].every((el) =>
					el.textContent.endsWith(".md"),
				),
				"missing vault paths",
			);
			const chips = [...list.querySelectorAll(".gg-prop-chip")];
			assert(
				chips.length > 1 &&
					chips.every((el) =>
						/^#(demo|example)/.test(el.textContent),
					),
				"custom values ignored",
			);
			chips.at(-1).click();
			list.scrollTop = list.scrollHeight;
			await new Promise(requestAnimationFrame);
			assert(
				list.textContent.includes("199.md") &&
					list.querySelectorAll(".gg-prop-note").length < 130,
				"preview did not reach final note",
			);
			list.scrollTop = 0;
			await new Promise(requestAnimationFrame);
			assert(
				list.querySelector('.gg-prop-chip[aria-pressed="false"]'),
				"selection lost when remounting rows",
			);
			list.scrollTop = list.scrollHeight;
			assert(
				all.indeterminate && list.scrollTop > 0,
				"selection lost position or partial state",
			);
			all.click();
			assert(
				all.checked && !all.indeterminate,
				"select all did not restore skipped rows",
			);
			all.click();
			assert(apply.disabled, "allowed empty preview");
			all.click();
			apply.click();
			await new Promise(requestAnimationFrame);
			const done = host.querySelector(".gg-prop-done");
			const panel = host.querySelector(".gg-ai-panel");
			assert(!done.hidden, "missing result");
			host.querySelector(".gg-ai-toggle").click();
			document.body.click();
			pressKey(done.querySelector(".gg-prop-primary"), "Escape");
			assert(
				!panel.hidden &&
					panel.querySelector(".gg-panel-close").disabled,
				"lost undo on dismissal",
			);
			host.querySelectorAll(".gg-ai-tab")[2].click();
			ai.setEnabled(false);
			assert(
				done.checkVisibility() &&
					page.querySelector(".gg-prop-editor").hidden,
				"model disabled undo",
			);
			done.querySelector(".gg-prop-cancel:not([hidden])").click();
			await new Promise(requestAnimationFrame);
			assert(
				!done.hidden &&
					!panel.querySelector(".gg-panel-close").disabled,
				"undo did not unlock",
			);
			done.querySelector(".gg-prop-primary").click();
			assert(panel.hidden, "done did not close");
			ai.setEnabled(true);
			host.querySelector(".gg-ai-toggle").click();
			host.querySelectorAll(".gg-ai-tab")[1].click();
			assert(
				done.hidden &&
					generate.offsetHeight &&
					source.value === "aiPropList",
				"close lost draft or leaked result",
			);
			generate.click();
			await new Promise(requestAnimationFrame);
			page.querySelector(".gg-prop-review .gg-prop-cancel").click();
			assert(
				generate.offsetHeight && source.value === "aiPropList",
				"cancel lost draft",
			);
		},
		undefined,
		{
			ai: Object.assign(ai, {
				async generateProperties(options) {
					const plan = await previewProperties(options);
					const source = plan.rows;
					plan.rows = Array.from({ length: 200 }, (_, i) => ({
						...source[i % source.length],
						path: "Synthetic/" + i + ".md",
					}));
					return plan;
				},
			}),
		},
	);
	{
		const originals = [
			"---\nTags: [manual]\n---\nBody",
			"Second body",
			"Third body",
			"---\ntags: [\n---\n",
		];
		const files = originals.map((text, i) => ({
			text,
			path: i + "/A.md",
			extension: "md",
		}));
		let fail = false;
		const vault = {
			getMarkdownFiles: () => files,
			getFileByPath: (path) => files.find((f) => f.path === path),
			read: async (file) => file.text,
			cachedRead: async (file) => file.text,
			async process(file, update) {
				if (fail && file === files[1]) {
					throw new Error("offline");
				}
				file.text = update(file.text);
			},
		};
		let used = "";
		const backend = {
			...defaultModels.properties,
			name: "Test model",
			languages: ["de", "fr"],
			createClient() {
				return {
					async load(bundle) {
						used = bundle;
					},
					async startProperties() {},
					async learn() {},
					async suggest(notes) {
						return notes.map(({ doc }) => ({
							path: doc.path,
							tags: ["new", "other"],
							type: "plan",
						}));
					},
					dispose() {},
				};
			},
			async load() {
				return "Test model";
			},
		};
		const actions = {
			...ai,
			models: { ...defaultModels, properties: backend },
			scheduler: new AnalysisScheduler(),
			generateProperties(options, signal, progress) {
				const session = createPropertySession({
					vault,
					metadataCache: { getFileCache() {} },
				});
				return generateProperties(
					this,
					"one",
					session,
					options,
					signal,
					progress,
				);
			},
		};
		await checkGraph(
			"AI property model binding, stale files, partial undo and retry preserve later edits",
			async ({ host }) => {
				const el = (sel) => host.querySelector(sel);
				const wait = async (ready) => {
					for (let i = 0; i < 100; i++) {
						if (ready()) {
							return;
						}
						await new Promise(requestAnimationFrame);
					}
					throw new Error("property operation timed out");
				};
				actions.setEnabled(true);
				el(".gg-ai-toggle").click();
				host.querySelectorAll(".gg-ai-tab")[1].click();
				assert(
					Array.from(
						host.querySelectorAll(".gg-prop-head strong"),
						(node) => node.textContent,
					).join("|") === "tags|type",
					"property names changed with the interface language",
				);
				const badges = Array.from(
					host.querySelectorAll(".gg-ai-badge"),
					(el) => el.textContent,
				);
				assert(
					badges.join("|") ===
						"Blink Multilingual|Test model|Blink Multilingual|Test model",
					"model badges disconnected",
				);
				assert(
					el(".gg-prop-form select").options.length === 3,
					"language list is not model-specific",
				);
				for (const input of host.querySelectorAll(
					".gg-prop-head input",
				)) {
					input.click();
				}
				el(".gg-prop-editor > .gg-prop-footer button").click();
				await wait(() => !el(".gg-prop-review").hidden);
				assert(
					used === "Test model" &&
						files.every((file, i) => file.text === originals[i]),
					"preview wrote data or used another model",
				);
				assert(
					el(".gg-prop-report").textContent.includes("1"),
					"unreadable note not reported",
				);
				assert(
					el(".gg-prop-values > .gg-ai-hint").textContent === "Tags",
					"preview lost the original YAML key",
				);
				el(".gg-prop-note .gg-prop-chip").click();
				files[2].text = "Changed since preview";
				el(".gg-prop-review .gg-prop-primary").click();
				const finish = el(".gg-prop-done .gg-prop-primary");
				const undo = () =>
					el(".gg-prop-done .gg-prop-cancel:not([hidden])").click();
				await wait(() => !finish.hidden);
				assert(
					files[0].text.includes("Tags:") &&
						files[0].text.includes("other") &&
						!files[0].text.includes("new") &&
						files[1].text.includes("new") &&
						files[2].text === "Changed since preview",
					"selection or stale check failed",
				);
				files[0].text =
					files[0].text
						.replace('"other"', '"other","later"')
						.replace('"plan"', '"edited"') + " manual";
				fail = true;
				undo();
				await wait(() => !finish.hidden);
				assert(
					files[0].text.includes("later") &&
						files[0].text.includes("edited") &&
						!files[0].text.includes("other") &&
						files[0].text.endsWith(" manual"),
					"manual changes lost",
				);
				assert(
					el(".gg-panel-close:disabled") &&
						files[1].text.includes("new"),
					"failed rollback lost journal",
				);
				fail = false;
				files[0].text += " again";
				undo();
				await wait(() => !finish.hidden);
				assert(
					files[0].text.endsWith(" again") &&
						files[1].text === originals[1] &&
						!el(".gg-ai-panel .gg-panel-close").disabled,
					"retry did not finish undo",
				);
				finish.click();
			},
			undefined,
			{ ai: actions },
		);
	}
	await checkGraph(
		"Blink breathes only in the button icon and finishes the current cycle without a flash",
		async ({ host }) => {
			const button = host.querySelector(".gg-ai-toggle");
			const icon = button.querySelector("svg");
			const animations = () => icon.getAnimations();
			ai.setEnabled(true);
			assert(!animations().length, "enabled but idle AI moved");
			const width = button.offsetWidth;
			const paint = () => {
				const { stroke, fill, opacity, filter } =
					getComputedStyle(icon);
				return [stroke, fill, opacity, filter].join();
			};
			const initial = paint();
			ai.activity("query");
			if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
				assert(!animations().length, "reduced motion ignored");
				return;
			}
			assert(animations().length === 1, "missing query animation");
			const [cycle] = animations();
			cycle.pause();
			ai.activity("idle");
			ai.activity("query");
			assert(animations()[0] === cycle, "restarted during excerpts");
			const scales = [0, 175, 350, 525, 700].map((time) => {
				cycle.currentTime = time;
				assert(
					initial === paint() && button.offsetWidth === width,
					"changed icon paint or button width",
				);
				return new DOMMatrix(getComputedStyle(icon).transform).a;
			});
			assert(
				scales[0] === 1 &&
					scales[4] === 1 &&
					Math.abs(scales[2] - 1.11) < 0.001 &&
					scales[1] > 1 &&
					scales[1] < scales[2] &&
					Math.abs(scales[1] - scales[3]) < 0.001,
				"asymmetric or abrupt breath",
			);
			ai.activity("index");
			cycle.finish();
			await new Promise(requestAnimationFrame);
			const [slow] = animations();
			assert(
				slow?.effect.getTiming().duration === 2150,
				"missing index cycle",
			);
			ai.activity("idle");
			slow.finish();
			await new Promise(requestAnimationFrame);
			assert(!animations().length, "kept breathing while idle");
			ai.activity("index");
			ai.setEnabled(false);
			assert(!animations().length, "kept breathing when disabled");
		},
		undefined,
		{ ai },
	);
	await checkGraph(
		"Blink follows motion preferences when a working board changes windows",
		({ host, graph }) => {
			const parent = host.parentElement;
			const frame = document.body.appendChild(
				document.createElement("iframe"),
			);
			const motion = Object.assign(new EventTarget(), { matches: false });
			const original = frame.contentWindow.matchMedia.bind(
				frame.contentWindow,
			);
			frame.contentWindow.matchMedia = (query) =>
				query === "(prefers-reduced-motion: no-preference)"
					? motion
					: original(query);
			const icon = host.querySelector(".gg-ai-toggle svg");
			try {
				ai.setEnabled(true);
				ai.activity("index");
				frame.contentDocument.body.append(host);
				graph.resize();
				assert(
					!icon.getAnimations().length,
					"kept motion from original window",
				);
				motion.matches = true;
				motion.dispatchEvent(new Event("change"));
				assert(
					icon.getAnimations()[0]?.timeline ===
						frame.contentDocument.timeline,
					"did not resume in the new window",
				);
				motion.matches = false;
				motion.dispatchEvent(new Event("change"));
				assert(
					!icon.getAnimations().length,
					"ignored reduced motion during indexing",
				);
			} finally {
				parent.append(host);
				graph.resize();
				frame.remove();
			}
			assert(
				icon.getAnimations().length ===
					Number(
						matchMedia("(prefers-reduced-motion: no-preference)")
							.matches,
					),
				"lost activity after closing the popout",
			);
			ai.emit({ phase: "enabled", id: "one", index: "failed" });
			assert(
				!icon.getAnimations().length,
				"kept moving after worker failure",
			);
		},
		undefined,
		{ ai },
	);
	await checkGraph(
		"AI pulses only for a missing model before the panel is opened",
		({ host }) => {
			const button = host.querySelector(".gg-ai-toggle");
			const pulses = () =>
				getComputedStyle(button, "::before").animationName !== "none";
			const motion = matchMedia(
				"(prefers-reduced-motion: no-preference)",
			).matches;
			assert(
				pulses() === motion,
				"missing model ignored motion preference",
			);
			for (const phase of [
				"reading",
				"installing",
				"verifying",
				"saving",
				"enabled",
				"disabled",
				"damaged",
				"removing",
			]) {
				ai.emit({ phase });
				assert(!pulses(), "AI pulsed while " + phase);
			}
			ai.emit({ phase: "initial", error: "aiStorage" });
			assert(!pulses(), "storage error treated as a missing model");
			ai.emit({ phase: "initial" });
			assert(
				pulses() === motion,
				"missing model did not restore the hint",
			);
			button.click();
			button.click();
			assert(!pulses(), "hint returned after opening the panel");
		},
		undefined,
		{ ai },
	);
	await checkGraph(
		"AI drives installation independently of dropdown visibility and preserves the query",
		({ host }) => {
			const button = host.querySelector(".gg-ai-toggle");
			const panel = host.querySelector(".gg-ai-panel");
			const input = host.querySelector(".gg-search");
			input.value = "one";
			button.click();
			const install = panel.querySelector(".gg-ai-primary");
			const [search, properties, models] =
				panel.querySelectorAll('[role="tab"]');
			const locked = () =>
				search.disabled &&
				properties.disabled &&
				!models.disabled &&
				models.getAttribute("aria-selected") === "true";
			assert(
				locked() && document.activeElement === models,
				"missing model did not lock feature tabs",
			);
			pressKey(models, "Home");
			assert(
				locked() && document.activeElement === models,
				"keyboard entered a locked tab",
			);
			const pick = panel.querySelector(".gg-ai-pick");
			pick.click();
			install.click();
			assert(
				install.disabled && panel.dataset.state === "initial",
				"empty model selection allowed installation",
			);
			pick.click();
			assert(!install.disabled, "connected installer is unavailable");
			install.click();
			button.click();
			button.click();
			assert(
				locked() &&
					panel.querySelector(".gg-ai-models progress").position ===
						0.5,
				"actual progress lost on reopen",
			);
			const meter = panel.querySelector(".gg-ai-models progress");
			assert(
				meter.offsetHeight >= 10 &&
					getComputedStyle(meter).appearance === "none",
				"AI progress reverted to a thin native track",
			);
			panel.querySelector(".gg-ai-cancel").click();
			assert(!install.hidden, "cannot retry after cancellation");
			install.click();
			ai.emit({ phase: "verifying" });
			assert(
				!panel.querySelector(".gg-ai-cancel").hidden,
				"cannot cancel verification",
			);
			ai.emit({ phase: "saving" });
			assert(
				panel.querySelector(".gg-ai-cancel").hidden,
				"cancel allowed during commit",
			);
			ai.setEnabled(true);
			assert(
				!search.disabled &&
					!properties.disabled &&
					models.getAttribute("aria-selected") === "true",
				"install did not unlock tabs in place",
			);
			pressKey(models, "ArrowLeft");
			assert(
				document.activeElement === properties &&
					!panel.querySelector(".gg-ai-properties").hidden,
				"properties tab unreachable",
			);
			button.click();
			button.click();
			assert(
				document.activeElement === search &&
					!panel.querySelector(".gg-ai-search").hidden,
				"installed model should open search",
			);
			models.click();
			const toggle = panel.querySelector(".gg-ai-disable");
			const fields = [
				...panel.querySelectorAll(
					".gg-ai-settings :is(select, input, [role=switch])",
				),
			];
			assert(
				fields.length === 4 && fields.every((field) => !field.disabled),
				"search controls not ready",
			);
			toggle.focus();
			toggle.click();
			assert(
				panel.dataset.state === "disabled" &&
					fields.every((field) => field.disabled) &&
					!search.disabled &&
					!properties.disabled,
				"cannot disable without locking tabs",
			);
			assert(
				document.activeElement === toggle && !toggle.hidden,
				"disabling replaced the toggle or moved focus to Remove",
			);
			toggle.click();
			assert(
				panel.dataset.state === "enabled" &&
					fields.every((field) => !field.disabled),
				"cannot re-enable search settings",
			);
			panel.querySelector(".gg-ai-remove").click();
			ai.emit({ phase: "enabled", id: "two" });
			assert(
				panel.querySelector(".gg-ai-danger").hidden,
				"stale confirmation survived replacement",
			);
			ai.setEnabled(true);
			panel.querySelector(".gg-ai-remove").click();
			panel.querySelector(".gg-ai-danger").click();
			assert(
				locked() && !install.hidden && input.value === "one",
				"remove affected search or left model installed",
			);
			ai.setEnabled(true);
			search.click();
			panel.querySelector(".gg-aiMode").focus();
			ai.emit({ phase: "removing" });
			assert(
				locked() && document.activeElement === models,
				"remote removal stranded focus in hidden search",
			);
			ai.emit({ phase: "damaged", id: "broken" });
			assert(
				locked() && !install.hidden,
				"damaged model did not offer repair",
			);
		},
		undefined,
		{ ai, changeAiSearch() {} },
	);
	await checkGraph(
		"AI shares panel focus, dismissal and search precedence without installing a model",
		({ host, graph }) => {
			const field = host.querySelector(".gg-search");
			const button = host.querySelector(".gg-ai-toggle");
			const panel = host.querySelector(".gg-ai-panel");
			const help = panel.querySelector(".gg-ai-help");
			const tip = panel.querySelector(".gg-ai-tip");
			const settings = host.querySelector(".gg-settings-toggle");
			field.focus();
			field.value = "one";
			field.dispatchEvent(new Event("input", { bubbles: true }));
			button.click();
			assert(
				!panel.hidden &&
					button.getAttribute("aria-expanded") === "true" &&
					panel.contains(document.activeElement) &&
					field.value === "one" &&
					field.getAttribute("aria-expanded") === "false",
				"opening AI interfered with search or lost focus",
			);
			assert(
				panel.querySelector(".gg-ai-primary").disabled &&
					panel.querySelectorAll(
						".gg-ai-actions button:not([hidden])",
					).length === 1 &&
					panel.querySelector(".gg-ai-remove").getClientRects()
						.length === 0,
				"preview controls leaked into production",
			);
			help.click();
			const link = tip.querySelector("a");
			link.focus();
			assert(
				document.activeElement === link && !tip.hidden,
				"model help closed before its link could receive focus",
			);
			pressKey(link, "Escape");
			assert(
				!panel.hidden && tip.hidden && document.activeElement === help,
				"Escape did not dismiss only the model help",
			);
			pressKey(help, "Escape");
			assert(
				panel.hidden &&
					document.activeElement === button &&
					field.value === "one",
				"closing AI lost toolbar focus or query",
			);
			button.click();
			settings.click();
			assert(
				panel.hidden &&
					settings.getAttribute("aria-expanded") === "true",
				"settings did not replace AI",
			);
			button.click();
			assert(
				!panel.hidden &&
					settings.getAttribute("aria-expanded") === "false",
				"AI did not replace settings",
			);
			assert(
				graph.focusSearch() && panel.hidden && field.value === "one",
				"find did not restore search",
			);
			button.click();
			host.querySelector(".gg-canvas").dispatchEvent(
				new MouseEvent("click", { bubbles: true }),
			);
			assert(
				panel.hidden && document.activeElement !== button,
				"outside click did not dismiss AI independently",
			);
			button.click();
			panel.querySelector(".gg-panel-close").click();
			assert(
				panel.hidden && document.activeElement === button,
				"close button did not return focus to AI",
			);
		},
	);

	await checkGraph(
		"search remains usable when preferences are unavailable",
		({ host, graph }) => {
			graph.setSettingsState(false, false);
			assert(
				!host.querySelector(".gg-search").disabled,
				"search requires writable settings",
			);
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
				balance.closest("details").open = true;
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
			panel.querySelector(".gg-folder-color").closest("details").open =
				true;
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
				host.querySelector(".gg-folder-color").closest("details").open =
					true;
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
			panel.querySelector("summary").dispatchEvent(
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
					"opening unavailable settings did not focus the first disclosure",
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
				balance.closest("details").open = true;
				color.closest("details").open = true;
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
					panel
						.querySelector(".gg-folder-color")
						.closest("details").open = true;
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
