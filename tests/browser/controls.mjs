import { defaultAiSearch } from "../../src/settings/ai-search.ts";
import { AnalysisScheduler } from "../../src/ai/scheduler.ts";
import { defaultModels, modelCatalog } from "../../src/ai/features.ts";
import { MODEL_BUNDLES, ModelFailure } from "../../src/ai/manifest.ts";
import { generateProperties } from "../../src/ai/property-batch.ts";
import { createPropertySession } from "../../src/obsidian/property-vault.ts";
import { readProperties } from "../../src/obsidian/property-yaml.ts";
import { previewProperties } from "../../src/preview-properties.ts";
import { AiManager } from "../../src/ai/manager.ts";
import { ModelStore } from "../../src/ai/store.ts";
import { createDownload } from "../../src/obsidian/model-download.ts";
import { GraphRenderer } from "../../src/renderer.ts";
import { getTranslator, LANGUAGE_NAMES } from "../../src/i18n.ts";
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
				const name = panel
					.querySelector(".gg-ai-choice")
					.getBoundingClientRect();
				const description = panel
					.querySelector(".gg-ai-model-description")
					.getBoundingClientRect();
				const size = panel
					.querySelector(".gg-ai-size")
					.getBoundingClientRect();
				assert(
					description.top >= name.bottom &&
						(size.top < name.bottom ||
							size.top >= description.bottom),
					"model size separates the description from the name at " +
						width,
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
	await check(
		"A slow BGE installation and legacy selection never block or replace Blink",
		async () => {
			const previous = ModelStore.prototype.readStatus;
			const load = ModelStore.prototype.loadVerified;
			const assignments = [];
			const settings = {
				aiEnabledInstallId: "fast",
				aiBgeInstallId: "slow",
				aiSearchModel: "bge",
				aiPropertiesModel: "blink",
				settingsScopeRevision: 0,
				async assignAiModel(feature, key) {
					assignments.push([feature, key]);
				},
			};
			const manager = new AiManager(settings, () => {
				throw Error("unexpected download");
			});
			let state;
			let release;
			const pending = new Promise((resolve) => {
				release = resolve;
			});
			try {
				ModelStore.prototype.readStatus = function () {
					return this.model.encoding.adapter === "bge"
						? pending
						: Promise.resolve({ id: "fast", compatible: true });
				};
				manager.subscribe((next) => {
					state = next;
				});
				await new Promise(requestAnimationFrame);
				assert(
					state.catalog.blink.phase === "enabled" &&
						state.catalog.bge.phase === "reading" &&
						manager.isEnabled("blink") &&
						!manager.isEnabled("bge"),
					"Blink waited for BGE",
				);
				release({ id: "slow", compatible: true });
				await pending;
				assert(
					manager.isEnabled("bge") &&
						manager.models.search === modelCatalog.blink &&
						manager.models.properties === modelCatalog.blink,
					"legacy search assignment replaced Blink",
				);
				settings.aiEnabledInstallId = null;
				manager.settingsChanged();
				assert(
					!manager.isEnabled("blink") &&
						manager.isEnabled("bge") &&
						manager.isEnabled() &&
						manager.models.search === modelCatalog.blink,
					"BGE must remain independent of Blink",
				);
				ModelStore.prototype.loadVerified = async () => {
					throw new ModelFailure("aiInvalid");
				};
				manager.assignModel("properties", "bge");
				assert(
					state.assigningProperties,
					"properties remained available while model was being verified",
				);
				await new Promise(requestAnimationFrame);
				assert(
					!state.assigningProperties &&
						!assignments.length &&
						state.catalog.bge.phase === "damaged",
					"a matching saved ID allowed assignment of a damaged installation",
				);
				const close = manager.refresh();
				close();
				await new Promise(requestAnimationFrame);
				assert(
					state.catalog.blink.phase === "damaged",
					"closing before metadata arrived skipped the requested model check",
				);
			} finally {
				ModelStore.prototype.readStatus = previous;
				ModelStore.prototype.loadVerified = load;
				manager.dispose();
			}
		},
	);
	const aiWrites = [];
	await checkGraph(
		"AI search controls preserve independent list and card choices in the active scope",
		({ host, graph }) => {
			const values = { ...defaultAiSearch };
			let revision = 1;
			const sync = () =>
				graph.setSearchOptions(true, [], values, revision);
			sync();
			const mode = host.querySelector(".gg-aiMode");
			const card = host.querySelector(".gg-aiCardMode");
			const exact = host.querySelector(".gg-ai-exact");
			const select = (el, value) => {
				el.value = value;
				el.dispatchEvent(new Event("change"));
				const saved = aiWrites.shift();
				const key = el === mode ? "aiSearchMode" : "aiCardMode";
				assert(
					saved?.scope === revision &&
						!aiWrites.length &&
						Object.keys(saved.patch).length === 1 &&
						saved.patch[key] === value,
					"AI change affected another setting or used the wrong scope",
				);
				Object.assign(values, saved.patch);
				sync();
			};
			assert(
				!host.querySelector(
					'.gg-ai-settings input[type="range"], .gg-ai-settings > button',
				) &&
					mode.value === "hybrid" &&
					card.value === "auto",
				"search controls exposed scoring or omitted defaults",
			);
			exact.click();
			assert(
				aiWrites.shift()?.patch.aiSearchPreferExact === false,
				"exact toggle did not write the preference",
			);
			select(card, "manual");
			revision++;
			sync();
			select(mode, "textOnly");
			assert(
				card.value === "manual" &&
					!card.disabled &&
					exact.disabled &&
					exact.parentElement.hidden,
				"text-only list suppressed an on-demand card or kept exact priority",
			);
			select(card, "off");
			assert(
				!card.disabled &&
					!card.closest("[hidden].gg-ai-card-settings") &&
					mode.value === "textOnly",
				"disabled card hid its own selector",
			);
			select(card, "auto");
			select(mode, "hybrid");
			assert(
				!exact.disabled && card.value === "auto",
				"restoring hybrid changed the card",
			);
			select(mode, "semantic");
			select(card, "off");
			assert(
				mode.value === "semantic" && exact.disabled && !card.disabled,
				"disabling the card changed a semantic list with Blink enabled",
			);
			select(card, "manual");
			assert(
				mode.value === "semantic" && card.value === "manual",
				"restoring a card changed list mode",
			);
		},
		undefined,
		{
			ai: {
				subscribe(listener) {
					listener({
						phase: "enabled",
						id: "synthetic",
						catalog: {
							blink: { phase: "enabled", id: "synthetic" },
							bge: { phase: "enabled", id: "deep" },
						},
					});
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
			const intro = page.querySelector(".gg-prop-model");
			assert(
				intro.querySelector(".gg-prop-intro").offsetHeight &&
					!intro.querySelector("button, [role=tooltip]"),
				"property introduction should contain only guidance",
			);
			const [tags, type] = page.querySelectorAll(".gg-prop-head input");
			assert(
				!page.querySelector(".gg-prop-head button") &&
					[tags, type].every(
						(field) =>
							field.type === "checkbox" &&
							!field.hasAttribute("role") &&
							field.offsetWidth > 1 &&
							field.offsetHeight > 1,
					),
				"tags and type must have visible native checkboxes",
			);
			const language = page.querySelector(".gg-prop-form select");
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
			assert(
				page.querySelector(".gg-prop-discover").hidden,
				"closed vocabulary offered new topics",
			);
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
			const spinner = host.querySelector(
				".gg-task-slot .gg-task-spinner",
			);
			const caption = host.querySelector(".gg-task-slot .gg-task-badge");
			const showsAction = (key) =>
				caption.checkVisibility() &&
				caption.querySelector(".gg-task-text").innerText ===
					getTranslator("ru", "ru")(key);
			assert(
				showsAction("taskTags") &&
					!host.querySelector(".gg-prop-done progress"),
				"tag operation must have one named loader in the header",
			);
			const status = host.querySelector(".gg-prop-done strong");
			const fragments = host.querySelector(".gg-prop-done .gg-ai-hint");
			const panel = host.querySelector(".gg-ai-panel");
			const toggle = host.querySelector(".gg-ai-toggle");
			const close = panel.querySelector(".gg-panel-close");
			assert(
				spinner.checkVisibility() &&
					spinner.offsetWidth === spinner.offsetHeight &&
					getComputedStyle(spinner).borderRadius === "50%" &&
					spinner.getAnimations().length > 0 ===
						matchMedia("(prefers-reduced-motion: no-preference)")
							.matches &&
					!caption.querySelector("progress,button:not([hidden])") &&
					!caption.innerText.includes("%") &&
					!status.textContent.includes("0 /") &&
					fragments.checkVisibility() &&
					fragments.textContent.includes("7"),
				"a long first note still looks stuck at zero",
			);
			close.click();
			assert(panel.hidden, "generation blocked closing the panel");
			await Promise.resolve();
			toggle.click();
			assert(
				page.checkVisibility() &&
					spinner.checkVisibility() &&
					caption.innerText.includes("<1%") &&
					status.textContent.includes("1") &&
					status.textContent.includes("2000"),
				"reopening lost the first step of a running batch",
			);
			pressKey(document.activeElement, "Escape");
			await new Promise(requestAnimationFrame);
			assert(
				panel.hidden && document.activeElement === toggle,
				"finishing in the background reopened AI or stole focus",
			);
			toggle.click();
			assert(page.checkVisibility(), "reopening lost the finished batch");
			const skipped = page.querySelector(".gg-prop-report");
			assert(skipped && !skipped.open, "missing collapsed reasons");
			assert(
				page
					.querySelector(".gg-prop-model .gg-ai-badge")
					.checkVisibility() &&
					!page
						.querySelector(".gg-ai-property-roles")
						.checkVisibility(),
				"review must show the confirmed model without a live choice",
			);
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
			assert(
				chips[0].getAttribute("aria-pressed") === "false" &&
					chips[1].getAttribute("aria-pressed") === "true",
				"manual suggestion preselected",
			);
			const firstRow = list.querySelector(".gg-prop-note");
			const manualPick = firstRow.querySelector(".gg-prop-title input");
			assert(
				manualPick.disabled && !manualPick.checked,
				"manual-only row appeared selected",
			);
			firstRow.querySelector(".gg-prop-expand").click();
			assert(
				firstRow
					.querySelector(".gg-prop-excerpt")
					.textContent.includes("#demo"),
				"missing tag explanation",
			);
			firstRow.querySelector(".gg-prop-expand").click();
			chips[0].click();
			assert(
				manualPick.checked && !manualPick.disabled,
				"individual selection did not activate manual-only row",
			);
			chips.at(-1).click();
			list.scrollTop = list.scrollHeight;
			await new Promise(requestAnimationFrame);
			assert(
				list.textContent.includes("199.md") &&
					!firstRow.isConnected &&
					list.querySelectorAll(".gg-prop-note").length < 130,
				"preview did not reach final note",
			);
			list.scrollTop = 0;
			await new Promise(requestAnimationFrame);
			assert(
				list
					.querySelector(".gg-prop-chip.gg-prop-manual")
					?.getAttribute("aria-pressed") === "true",
				"manual choice lost on scroll",
			);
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
			assert(
				list
					.querySelector(".gg-prop-chip")
					.getAttribute("aria-pressed") === "false",
				"bulk action selected manual suggestion",
			);

			apply.click();
			assert(
				showsAction("taskWrite"),
				"analysis status persisted into writing",
			);
			close.click();
			assert(panel.hidden, "writing blocked dismissal");
			await new Promise(requestAnimationFrame);
			const done = host.querySelector(".gg-prop-done");
			toggle.click();
			assert(done.checkVisibility(), "missing background write result");
			document.body.click();
			assert(panel.hidden, "clicking outside did not hide the report");
			toggle.click();
			assert(
				done
					.querySelector(".gg-prop-cancel:not([hidden])")
					?.checkVisibility(),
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
			assert(
				showsAction("taskUndo"),
				"undo has no distinct progress status",
			);
			toggle.click();
			assert(panel.hidden, "undo blocked dismissal");
			await new Promise(requestAnimationFrame);
			toggle.click();
			assert(
				done.checkVisibility() &&
					!done.querySelector(".gg-prop-cancel:not([hidden])"),
				"background undo did not finish",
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
				async generateProperties(options, signal, progress) {
					progress(0, 2000, 7);
					await Promise.resolve();
					progress(1, 2000, 9);
					const plan = await previewProperties(options);
					const source = plan.rows;
					plan.rows = Array.from({ length: 200 }, (_, i) => {
						const original = source[i % source.length];
						const value = original.tags[0];
						return {
							...original,
							path: "Synthetic/" + i + ".md",
							tagEvidence: [
								{
									value,
									source: i === 0 ? "list" : "examples",
									examplePaths:
										i === 0 ? [] : ["Samples/Folded.md"],
									reviewOnly: i === 0,
								},
							],
						};
					});
					return plan;
				},
			}),
		},
	);
	await check(
		"AI language changes preserve selected suggestions, expanded reasons and undo",
		async () => {
			const host = document.createElement("div");
			host.style.cssText = "width:640px;height:660px";
			document.body.append(host);
			let t = getTranslator("en", "en");
			const localAi = { ...ai, generateProperties: previewProperties };
			const graph = new GraphRenderer(
				host,
				{ open() {}, ai: localAi },
				(...args) => t(...args),
			);
			const el = (selector) => host.querySelector(selector);
			const change = (language) => {
				t = getTranslator(language, "en");
				graph.localize();
			};
			try {
				localAi.setEnabled(true);
				el(".gg-ai-toggle").click();
				host.querySelectorAll(".gg-ai-tab")[1].click();
				el(".gg-prop-head input").click();
				el(".gg-prop-editor > .gg-prop-footer button").click();
				await new Promise(requestAnimationFrame);
				const report = el(".gg-prop-report");
				report.open = true;
				await new Promise(requestAnimationFrame);
				const expand = el(".gg-prop-expand");
				expand.click();
				const chip = el(".gg-prop-review .gg-prop-chip");
				chip.click();
				chip.focus();
				for (const language of Object.keys(LANGUAGE_NAMES)) {
					change(language);
					assert(
						expand.title === t("aiPropWhy") &&
							expand.getAttribute("aria-expanded") === "true" &&
							el(".gg-prop-explanation span").textContent ===
								t("aiPropFromText") &&
							el(".gg-prop-all").textContent ===
								t("aiPropRecommended") &&
							chip.textContent.includes(t("aiPropManual")) &&
							el(".gg-prop-count").textContent ===
								t("aiSelected", { count: 4, total: 6 }) &&
							report.open &&
							report.textContent.includes(t("aiPropNone")) &&
							document.activeElement === chip &&
							chip.getAttribute("aria-pressed") === "true",
						language + ": review retained old text or lost state",
					);
				}
				el(".gg-prop-review .gg-prop-primary").click();
				await new Promise(requestAnimationFrame);
				change("ru");
				const undo = el(".gg-prop-done .gg-prop-cancel:not([hidden])");
				assert(
					el(".gg-prop-done strong").textContent ===
						t("aiPropApplied", { count: 4, total: 4 }) &&
						el(".gg-prop-feedback").textContent.includes(
							t("aiPropUndoAvailable", { count: 4 }),
						) &&
						undo.textContent === t("aiPropUndo"),
					"the write result and undo action kept the previous language",
				);
				undo.click();
				await new Promise(requestAnimationFrame);
				change("en");
				assert(
					el(".gg-prop-done strong").textContent ===
						t("aiPropReverted", { count: 4, total: 4 }),
					"undo lost selected notes or retained the previous language",
				);
			} finally {
				graph.dispose();
				host.remove();
			}
		},
	);
	{
		const originals = [
			"---\nTags: [manual]\n---\n#Manual #inline [Link](https://example.org) First clue " +
				"middle ".repeat(65) +
				"\n## Details\nSecond clue",
			"Second body " + "middle ".repeat(65) + "Later detail",
			"Third body",
			"---\ntags: [\n---\n",
			"Only a weak tag",
			"A weak tag and a valid type",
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
		let clients = 0;
		const completed = [];
		const backend = {
			...modelCatalog.bge,
			name: "Test model",
			languages: ["de", "fr"],
			createClient() {
				clients++;
				return {
					async load(bundle) {
						used = bundle;
					},
					async startProperties(options, profile) {
						assert(
							profile === modelCatalog.bge.propertyProfile &&
								options.supportedLanguages ===
									backend.languages,
							"property worker did not receive the chosen model profile",
						);
					},
					async learn(notes) {
						assert(notes.length, "empty batch sent to the model");
					},
					async prepareProperties() {
						return [files[0].path];
					},
					async refreshProperties(notes) {
						assert(
							notes.length === 1 &&
								notes[0].doc.path === files[0].path,
							"unexpected template refresh",
						);
					},
					async collectTopics(notes) {
						assert(
							notes.length && notes.every((n) => !n.tags.length),
							"topic search received an empty batch or a tagged note",
						);
					},
					async topicDrafts() {
						return ["Draft", "Concept"].map((name) => ({
							names: [name, "Detail"],
							members: files.slice(1, 3).map((file) => ({
								path: file.path,
								offsets: [0, file.text.indexOf("Later detail")],
							})),
						}));
					},
					async suggest(notes) {
						return notes.map(({ doc }) => {
							const other = {
								value: "other",
								source: "fragment",
								examplePaths: ["Ideas/Second.md"],
								reviewOnly: false,
								weak: true,
							};
							if (
								doc.path === files[4].path ||
								doc.path === files[5].path
							) {
								return {
									path: doc.path,
									tags: ["other"],
									tagEvidence: [other],
									type:
										doc.path === files[5].path
											? "plan"
											: undefined,
								};
							}
							return {
								path: doc.path,
								tags: ["new", "other", "review"],
								tagEvidence: [
									{
										value: "new",
										source: "examples",
										examplePaths: ["Ideas/Source.md"],
										reviewOnly: false,
										offset:
											doc.path === files[0].path
												? originals[0].indexOf(
														"First clue",
													)
												: undefined,
									},
									other,
									{
										value: "review",
										source: "phrase",
										examplePaths: [],
										reviewOnly: true,
										offset:
											doc.path === files[0].path
												? originals[0].indexOf(
														"Second clue",
													)
												: undefined,
									},
								],
								type: "plan",
							};
						});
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
				this.options = options;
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
					(done, total) => {
						completed.push(done);
						progress(done, total);
					},
				);
			},
		};
		await checkGraph(
			"AI property model binding, stale files, partial undo and retry preserve later edits",
			async ({ host, graph }) => {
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
				assert(
					el(".gg-prop-model .gg-ai-badge").textContent ===
						"Test model" &&
						el(
							".gg-ai-properties .gg-ai-property-roles span.gg-ai-role:not([hidden])",
						).title === "Test model",
					"the property selector and review badge must name the bound model",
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
				const discover = el(".gg-prop-discover");
				const activeAction = () =>
					el(".gg-task-slot .gg-task-badge .gg-task-text").innerText;
				const actionLabel = getTranslator("ru", "ru");
				const next = () =>
					el(".gg-prop-review .gg-prop-primary:not([hidden])");
				const back = () =>
					el(
						".gg-prop-review > .gg-prop-footer .gg-prop-cancel",
					).click();
				discover.click();
				assert(
					activeAction() === actionLabel("taskTopics"),
					"topic discovery was labelled as ordinary tag generation",
				);
				await wait(() => !!el(".gg-topic-name"));
				assert(next().disabled, "a name alone queued changes");
				const cards = host.querySelectorAll(".gg-topic");
				cards[0].querySelector("summary").click();
				await wait(() => cards[0].textContent.includes("Second body"));
				cards[0].querySelectorAll(".gg-prop-chip")[1].click();
				cards[0].querySelector("summary").click();
				await wait(() => cards[0].textContent.includes("Later detail"));
				assert(
					!cards[0].textContent.includes("Second body"),
					"renamed topic retained another excerpt",
				);
				const rename = cards[0].querySelector(".gg-topic-name");
				rename.value = "узлы/17";
				rename.dispatchEvent(new Event("input"));
				for (const card of cards) {
					card.querySelector(".gg-topic-member input").click();
				}
				graph.localize();
				assert(
					el(".gg-prop-review > strong").textContent ===
						actionLabel("aiPropTopics") && !next().disabled,
					"localization reset the topic heading or selection",
				);
				next().click();
				await wait(() => !!el(".gg-prop-path"));
				assert(
					host.querySelectorAll(".gg-prop-path").length === 1 &&
						el(".gg-prop-note").textContent.includes("узлы/17") &&
						el(".gg-prop-note").textContent.includes("Concept"),
					"explicit topic choices did not merge",
				);
				back();
				const [source, rule] = host.querySelectorAll(
					".gg-prop-section select",
				);
				const set = (select, value) => {
					select.value = value;
					select.dispatchEvent(new Event("change"));
				};
				set(source, "aiPropList");
				set(rule, "aiPropOnly");
				const custom = el(".gg-prop-input input");
				custom.value = "узлы/17";
				custom.dispatchEvent(new Event("input"));
				const limit = el(".gg-prop-stepper input");
				const initialLimit = limit.value;
				limit.value = "2";
				limit.dispatchEvent(new Event("input"));
				const beforeManual = clients;
				completed.length = 0;
				discover.click();
				assert(
					activeAction() === actionLabel("taskReadNotes"),
					"manual selection announced model analysis",
				);
				await wait(() => !!el(".gg-topic-name"));
				assert(
					clients === beforeManual &&
						completed[0] === 0 &&
						completed.at(-1) === files.length,
					"manual selection started a model or skipped reading progress",
				);
				assert(
					el(".gg-topic-member input").disabled,
					"manual selection ignored existing YAML and inline tags",
				);
				back();
				limit.value = "3";
				limit.dispatchEvent(new Event("input"));
				discover.click();
				await wait(() => !!el(".gg-topic-name"));
				const name = el(".gg-topic-name");
				name.value = "forbidden";
				name.dispatchEvent(new Event("input"));
				assert(
					next().disabled && el(".gg-topic-member input").disabled,
					"list restrictions lost",
				);
				name.value = "УЗЛЫ/17";
				name.dispatchEvent(new Event("input"));
				assert(
					!el(".gg-topic-member input").disabled,
					"the same tag in YAML and prose used two slots",
				);
				el(".gg-topic-member input").click();
				next().click();
				await wait(() => !!el(".gg-prop-path"));
				assert(
					el(".gg-prop-note").textContent.includes("узлы/17"),
					"owner spelling lost",
				);
				back();
				limit.value = initialLimit;
				limit.dispatchEvent(new Event("input"));
				for (const [first, variant] of [
					["QA", "qa"],
					["qa", "QA"],
					["Cafe\u0301", "Café"],
				]) {
					el(".gg-prop-input .gg-prop-chip").click();
					custom.value = [first, variant].join(",");
					custom.dispatchEvent(new Event("input"));
					const entries = host.querySelectorAll(
						".gg-prop-input .gg-prop-chip",
					);
					assert(
						entries.length === 1 &&
							entries[0].firstChild.textContent === "#" + first,
						"duplicate or respelled tag in the field",
					);
					el(".gg-prop-editor > .gg-prop-footer button").click();
					await wait(() => !el(".gg-prop-review").hidden);
					assert(
						actions.options.tags.values.join(",") === first,
						"automatic analysis received a different tag list",
					);
					back();
					discover.click();
					await wait(() => !!el(".gg-topic-name"));
					const topic = el(".gg-topic-name");
					assert(
						topic.value === first,
						"manual selection received a different spelling",
					);
					topic.value = variant;
					topic.dispatchEvent(new Event("input"));
					el('.gg-topic-member input[aria-label="1/A.md"]').click();
					next().click();
					await wait(() => !!el(".gg-prop-path"));
					assert(
						el(".gg-prop-chip.gg-prop-manual") === null &&
							el(".gg-prop-note .gg-prop-chip").firstChild
								.textContent ===
								"#" + first,
						"review lost the first spelling of a manually chosen tag",
					);
					next().click();
					const finish = el(".gg-prop-done .gg-prop-primary");
					await wait(() => !finish.hidden);
					const written = readProperties(files[1].text).fields.tags
						?.values;
					assert(
						written?.length === 1 && written[0] === first,
						"YAML differs from the preview",
					);
					el(".gg-prop-done .gg-prop-cancel:not([hidden])").click();
					await wait(() => !finish.hidden);
					assert(
						files[1].text === originals[1],
						"tag undo changed the original file",
					);
					finish.click();
					el(".gg-ai-toggle").click();
					host.querySelectorAll(".gg-ai-tab")[1].click();
				}
				set(source, "aiPropAuto");
				completed.length = 0;
				el(".gg-prop-editor > .gg-prop-footer button").click();
				assert(
					el(".gg-task-slot .gg-task-spinner").checkVisibility() &&
						el(".gg-task-slot .gg-task-counter").hidden &&
						activeAction() === actionLabel("taskTagsTypes"),
					"model startup lost the selected operations or reported a stalled percentage",
				);
				await wait(() => !el(".gg-prop-review").hidden);
				assert(
					completed.find((n) => n > 0) === 1,
					"BGE-M3 withheld progress until a whole batch finished",
				);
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
				const visible = [...host.querySelectorAll(".gg-prop-note")];
				assert(
					visible.length === 4 &&
						visible.every(
							(row) =>
								!row.textContent.includes("other") &&
								!row.textContent.includes("Ideas/Second.md") &&
								!row.textContent.includes(files[4].path),
						) &&
						visible.at(-1).querySelectorAll(".gg-prop-chip")
							.length === 1 &&
						visible.at(-1).textContent.includes("plan"),
					"weak tag, supporting evidence or empty row survived filtering",
				);
				el(".gg-prop-expand").click();
				assert(
					el(".gg-prop-excerpt").textContent.includes(
						"Ideas/Source.md",
					),
					"preview lost supporting paths",
				);
				const reasons = el(".gg-prop-note").querySelectorAll(
					".gg-prop-explanation",
				);
				assert(
					reasons[0].textContent.includes("First clue") &&
						!reasons[0].textContent.includes("Second clue") &&
						reasons[1].textContent.includes("Second clue") &&
						!reasons[1].textContent.includes("First clue"),
					"each tag must show its own excerpt",
				);
				el(".gg-prop-all input").click();
				el(".gg-prop-all input").click();
				const pick = el(".gg-prop-note .gg-prop-title input");
				pick.click();
				pick.click();
				assert(
					el(".gg-prop-note .gg-prop-chip:last-child").getAttribute(
						"aria-pressed",
					) === "false",
					"row selected manual suggestion",
				);
				el(".gg-prop-note .gg-prop-chip").click();
				const manualTag = el(".gg-prop-note .gg-prop-manual");
				assert(
					manualTag.getAttribute("aria-pressed") === "false" &&
						manualTag.textContent.includes("review"),
					"bulk selection included a manual phrase",
				);
				manualTag.click();
				files[2].text = "Changed since preview";
				el(".gg-prop-review .gg-prop-primary").click();
				const finish = el(".gg-prop-done .gg-prop-primary");
				const undo = () =>
					el(".gg-prop-done .gg-prop-cancel:not([hidden])").click();
				await wait(() => !finish.hidden);
				assert(
					files[0].text.includes("Tags:") &&
						files[0].text.includes("review") &&
						!files[1].text.includes("review") &&
						!files[0].text.includes("other") &&
						!files[0].text.includes("new") &&
						files[1].text.includes("new") &&
						!files[1].text.includes("other") &&
						files[4].text === originals[4] &&
						files[5].text.includes("plan") &&
						!files[5].text.includes("other") &&
						files[2].text === "Changed since preview",
					"selection or stale check failed",
				);
				files[0].text =
					files[0].text
						.replace('"review"', '"review","later"')
						.replace('"plan"', '"edited"') + " manual";
				fail = true;
				undo();
				await wait(() => !finish.hidden);
				assert(
					files[0].text.includes("later") &&
						files[0].text.includes("edited") &&
						!files[0].text.includes("review") &&
						files[0].text.endsWith(" manual"),
					"manual changes lost",
				);
				el(".gg-ai-panel .gg-panel-close").click();
				assert(
					el(".gg-ai-panel").hidden && files[1].text.includes("new"),
					"failed rollback blocked dismissal or changed the note",
				);
				fail = false;
				actions.emit({ phase: "enabled", id: "replacement" });
				el(".gg-ai-toggle").click();
				assert(
					el(
						".gg-prop-done .gg-prop-cancel:not([hidden])",
					)?.checkVisibility(),
					"replacing the model discarded the partial undo journal",
				);
				files[0].text += " again";
				undo();
				await wait(() => !finish.hidden);
				assert(
					files[0].text.endsWith(" again") &&
						files[1].text === originals[1] &&
						files[5].text === originals[5] &&
						!el(".gg-prop-done .gg-prop-cancel:not([hidden])"),
					"retry did not finish undo",
				);
				finish.click();
			},
			undefined,
			{ ai: actions },
		);
	}
	await checkGraph(
		"AI activity follows the visible brain and finishes a cycle without a flash",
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
			const large = host.querySelector(".gg-ai-emblem svg");
			button.click();
			assert(
				!animations().length && large.getAnimations().length === 1,
				"activity did not move to the open panel",
			);
			button.click();
			assert(
				animations().length === 1 && !large.getAnimations().length,
				"activity did not return to the toolbar",
			);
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
	const catalog = {
		blink: { phase: "initial" },
		bge: { phase: "initial" },
	};
	const requests = [];
	const modelsAi = {
		...ai,
		models: { ...defaultModels },
		subscribe(fn) {
			this.emit = fn;
			this.publish();
			return () => {};
		},
		retrySearch(key) {
			requests.push("retry=" + key);
		},
		publish(properties = "blink") {
			this.models = {
				search: modelCatalog.blink,
				properties: modelCatalog[properties],
			};
			this.emit({ ...catalog[properties], catalog: { ...catalog } });
		},
		install(keys) {
			requests.push(keys.join("+"));
		},
		setEnabled(enabled, key) {
			requests.push([key, enabled].join("="));
		},
		assignModel(feature, key) {
			requests.push(feature + "=" + key);
		},
		remove(id) {
			requests.push("remove=" + id);
		},
	};
	await checkGraph(
		"AI dropdowns keep a single arrow in Obsidian's dark theme",
		({ host }) => {
			host.classList.add("theme-dark");
			const style = host.appendChild(document.createElement("style"));
			style.textContent =
				".theme-dark .dropdown { background-image: linear-gradient(red, red); }";
			host.querySelector(".gg-ai-toggle").click();
			const fields = host.querySelectorAll(".gg-ai-select-field select");
			assert(fields.length >= 2, "missing AI dropdowns");
			for (const field of fields) {
				assert(
					getComputedStyle(field).backgroundImage === "none" &&
						getComputedStyle(field.parentElement, "::after")
							.content !== "none",
					"the theme's background arrow overlaps the AI dropdown label or the custom arrow is missing",
				);
			}
		},
		undefined,
		{ ai: modelsAi, changeAiSearch() {} },
	);
	let transferActivity;
	await checkGraph(
		"AI roles stay stable while a single badge reports separate model tasks",
		async ({ host, graph }) => {
			host.querySelector(".gg-ai-toggle").click();
			const panel = host.querySelector(".gg-ai-panel");
			const [blink, bge, extra] = panel.querySelectorAll(".gg-ai-entry");
			const slot = panel.querySelector(".gg-task-slot");
			const t = getTranslator("ru", "ru");
			const showsStatus = (key) => slot.innerText.trim() === t(key);
			assert(
				showsStatus("taskNoModels"),
				"empty catalog should be distinct from disabled models",
			);
			const [searchTab, propsTab, modelsTab] =
				panel.querySelectorAll(".gg-ai-tab");
			const picker = panel.querySelector(
				".gg-ai-properties select.gg-ai-property-roles",
			);
			const roles = panel.querySelector(
				".gg-ai-search .gg-ai-search-roles",
			);
			assert(
				picker &&
					roles &&
					panel.querySelectorAll(".gg-ai-role-summary").length ===
						2 &&
					panel.querySelector(
						".gg-ai-models > .gg-ai-model-intro:first-child + .gg-ai-privacy + .gg-ai-footer",
					) &&
					!panel.querySelector(".gg-ai-models .gg-ai-roles"),
				"Models should show setup guidance, privacy and the catalog, with model choices on each feature tab",
			);
			const locked = () => picker.disabled;
			const propertyStatus = (model, key) =>
				picker.querySelector(`option[value="${model}"] .gg-ai-state`)
					.textContent === t(key);
			const [blinkPick, bgePick] = panel.querySelectorAll(".gg-ai-pick");
			const install = panel.querySelector(".gg-ai-install");
			const size = (bytes) =>
				t("aiSize", {
					value: (bytes / 1e6)
						.toFixed(2)
						.replace(".", t("aiDecimal")),
				});
			const modelStatus = (card) =>
				card.querySelector(".gg-ai-status").textContent;
			const roleStates = (model, expected) => {
				const row = roles.querySelector(
					'button[data-model="' + model + '"]',
				);
				return (
					!roles.hidden &&
					!row.hidden &&
					row.getAttribute("aria-pressed") ===
						String(expected === "aiRoleEnabled") &&
					row.querySelector(".gg-ai-state").textContent ===
						t(expected)
				);
			};
			const heading = panel.querySelector(".gg-ai-caption strong");
			const headingText = heading.textContent;
			const lists = [roles, picker];
			const searchKeys = (filter) =>
				Array.from(
					roles.querySelectorAll(
						".gg-ai-role:not([hidden])" + filter,
					),
					(row) => row.dataset.model,
				).join("|");
			const searchShows = (keys) =>
				searchKeys('[aria-pressed="true"]') === keys;
			const listMode = panel.querySelector(".gg-aiMode");
			const cardMode = panel.querySelector(".gg-aiCardMode");
			const bound = (keys, property, active = keys) =>
				picker.value === property &&
				picker.selectedOptions[0]?.getAttribute("aria-label") ===
					modelCatalog[property].name &&
				picker.querySelector("button .gg-ai-role:not([hidden])")
					?.dataset.model === property &&
				!roles.hidden &&
				searchKeys("") === keys &&
				searchShows(active) &&
				propertyStatus(property, "aiPropChosen") &&
				panel.querySelector(".gg-prop-model .gg-ai-badge")
					.textContent === modelCatalog[property].name;
			assert(
				blink.dataset.model === "blink" &&
					!extra &&
					bge.dataset.model === "bge" &&
					!bgePick.checked &&
					blinkPick.checked &&
					!requests.length &&
					install.textContent.includes(
						size(MODEL_BUNDLES.blink.size),
					),
				"BGE-M3 must be an explicit opt-in",
			);
			const body = panel.querySelector(".gg-ai-body");
			body.scrollTop =
				blink.getBoundingClientRect().top -
				body.getBoundingClientRect().top;
			const modelLayout = () =>
				[
					body.scrollTop,
					body.scrollHeight,
					blink.offsetHeight,
					bge.getBoundingClientRect().top,
				].join();
			const beforeHelp = modelLayout();
			blink
				.querySelector(".gg-ai-help")
				.dispatchEvent(
					new PointerEvent("pointerenter", { pointerType: "mouse" }),
				);
			assert(
				blink.querySelector(".gg-ai-tip:popover-open") &&
					modelLayout() === beforeHelp,
				"hovering the first model near the scroll boundary shifted the catalog",
			);
			bge.querySelector(".gg-ai-help").click();
			const page = bge.querySelector(".gg-ai-tip a");
			assert(
				!blink.querySelector(".gg-ai-tip:popover-open") &&
					bge.querySelector(".gg-ai-tip:popover-open") &&
					modelLayout() === beforeHelp &&
					page.href === MODEL_BUNDLES.bge.url,
				"BGE help must replace Blink help without moving the catalog or losing its link",
			);
			pressKey(page, "Escape");
			bgePick.click();
			assert(
				install.textContent.includes(
					size(MODEL_BUNDLES.blink.size + MODEL_BUNDLES.bge.size),
				),
				"incorrect total download size",
			);
			install.click();
			blinkPick.click();
			install.click();
			assert(
				requests.join("|") === "blink+bge|bge" &&
					install.textContent.includes(size(MODEL_BUNDLES.bge.size)),
				"single or combined installation included an unselected model",
			);
			catalog.bge = {
				phase: "installing",
				received: MODEL_BUNDLES.bge.size / 2,
			};
			modelsAi.publish("bge");
			assert(
				slot.innerText.includes("50%") &&
					slot.querySelector(".gg-task-spinner").checkVisibility() &&
					!blink.querySelector("progress") &&
					!bge.querySelector("progress") &&
					picker.hidden &&
					roles.hidden &&
					heading.textContent === headingText,
				"download progress changed unrelated model controls",
			);
			const help = bge.querySelector(".gg-ai-help");
			assert(
				help.checkVisibility(),
				"BGE help disappeared during download",
			);
			body.scrollTop = body.scrollHeight;
			help.click();
			assert(
				bge.querySelector(".gg-ai-tip").getBoundingClientRect().top >=
					body.getBoundingClientRect().top,
				"download help is clipped above the scrollable panel",
			);
			page.focus();
			for (const state of [
				{ phase: "installing", received: MODEL_BUNDLES.bge.size },
				{ phase: "verifying" },
				{ phase: "saving" },
			]) {
				catalog.bge = state;
				modelsAi.publish("bge");
				assert(
					help.checkVisibility() &&
						page.checkVisibility() &&
						document.activeElement === page &&
						help.getAttribute("aria-expanded") === "true",
					"model help lost focus or closed while " + state.phase,
				);
			}
			pressKey(page, "Escape");
			assert(
				document.activeElement === help &&
					!page.checkVisibility() &&
					!panel.hidden,
				"dismissing model help during installation closed the panel",
			);
			catalog.bge = { phase: "enabled", id: "two" };
			modelsAi.publish("bge");
			assert(
				bound("bge", "bge") &&
					listMode.value === "textOnly" &&
					!cardMode.disabled &&
					locked() &&
					roleStates("bge", "aiRoleEnabled") &&
					modelStatus(bge) === t("aiEnabled") &&
					install.disabled,
				"BGE-M3-only installation failed",
			);
			catalog.blink = { phase: "enabled", id: "one" };
			modelsAi.publish("bge");
			propsTab.click();
			assert(
				picker.checkVisibility() &&
					bound("blink|bge", "bge") &&
					!locked() &&
					propertyStatus("blink", "aiPropChoose") &&
					[...picker.options]
						.map((option) => option.value)
						.join("|") === "blink|bge" &&
					picker.getAttribute("aria-label") ===
						t("aiNoteProperties") &&
					picker.querySelector("button").innerText.includes("BGE") &&
					!picker
						.querySelector("button")
						.innerText.includes("Blink") &&
					[...picker.options].every(
						(option) => !option.checkVisibility(),
					),
				"Properties should show only the confirmed model until the picker opens",
			);
			const descriptions = lists.flatMap((list) =>
				[...list.querySelectorAll(".gg-ai-role-description")].map(
					(el) => el.firstChild,
				),
			);
			const stable = () =>
				heading.textContent === headingText &&
				descriptions.every((node) => node.isConnected) &&
				roles.isConnected &&
				picker.isConnected;
			searchTab.click();
			const [firstRole, secondRole] =
				roles.querySelectorAll(".gg-ai-role");
			assert(
				firstRole.offsetHeight &&
					firstRole.offsetTop + firstRole.offsetHeight <=
						secondRole.offsetTop + 1 &&
					roleStates("blink", "aiRoleEnabled") &&
					roleStates("bge", "aiRoleEnabled"),
				"search models should have separate rows with explicit statuses",
			);
			const rowY = secondRole.offsetTop;
			const modes = {
				...defaultAiSearch,
				aiSearchMode: "semantic",
				aiCardMode: "manual",
			};
			graph.setSearchOptions(true, [], modes, 2);
			const beforeToggle = requests.length;
			firstRole.click();
			secondRole.click();
			assert(
				requests.slice(beforeToggle).join("|") ===
					"aiSearchMode=textOnly|aiCardMode=off" &&
					bound("blink|bge", "bge"),
				"search badges changed a model installation, assignment or unconfirmed status",
			);
			const paused = {
				...modes,
				aiSearchMode: "textOnly",
				aiCardMode: "off",
			};
			graph.setSearchOptions(true, [], paused, 2);
			assert(
				bound("blink|bge", "bge", "") &&
					!firstRole.disabled &&
					!secondRole.disabled,
				"turning off search hid the controls needed to turn it back on",
			);
			firstRole.click();
			secondRole.click();
			assert(
				requests.slice(-2).join("|") ===
					"aiSearchMode=semantic|aiCardMode=manual",
				"the search badges forgot the chosen modes",
			);
			graph.setSettingsState(true, true);
			const pending = requests.length;
			firstRole.click();
			secondRole.click();
			assert(
				firstRole.disabled &&
					secondRole.disabled &&
					requests.length === pending,
				"search badges bypassed the settings lock",
			);
			graph.setSettingsState(true, false);
			graph.setSearchOptions(true, [], paused, 3);
			firstRole.click();
			secondRole.click();
			assert(
				requests.slice(pending).join("|") ===
					"aiSearchMode=hybrid|aiCardMode=auto",
				"a different settings scope inherited the previous scope's modes",
			);
			graph.setSearchOptions(true, [], {
				...defaultAiSearch,
				aiCardMode: "off",
			});
			assert(
				stable() &&
					searchShows("blink") &&
					roleStates("blink", "aiRoleEnabled") &&
					roleStates("bge", "aiSearchOff") &&
					!locked() &&
					propertyStatus("bge", "aiPropChosen") &&
					modelStatus(bge) === t("aiEnabled"),
				"disabling the card looked like an installation change",
			);
			assert(
				!cardMode.disabled &&
					cardMode.value === "off" &&
					!cardMode.closest(".gg-ai-card-settings").hidden,
				"missing BGE recovery in search",
			);
			const beforeCard = requests.length;
			cardMode.value = "auto";
			cardMode.dispatchEvent(new Event("change"));
			assert(
				requests.slice(beforeCard).join("|") === "aiCardMode=auto" &&
					searchShows("blink"),
				"restoring BGE changed another setting or anticipated confirmation",
			);
			for (const [mode, text, cards, expected] of [
				["textOnly", true, "auto", "bge"],
				["textOnly", true, "off", ""],
				["semantic", true, "off", "blink"],
				["semantic", true, "manual", "blink|bge"],
				["hybrid", false, "auto", ""],
			]) {
				graph.setSearchOptions(text, [], {
					...defaultAiSearch,
					aiSearchMode: mode,
					aiCardMode: cards,
				});
				assert(
					bound("blink|bge", "bge", expected) &&
						firstRole.disabled === !text &&
						secondRole.disabled === !text &&
						panel.querySelector(".gg-ai-exact-row").hidden,
					"search and property summaries diverged for " +
						[mode, text, cards],
				);
			}
			graph.setSearchOptions(true, [], defaultAiSearch);
			assert(
				stable() &&
					roleStates("bge", "aiRoleEnabled") &&
					secondRole.offsetTop === rowY,
				"restoring search changed role descriptions or placement",
			);
			propsTab.click();
			picker.value = "blink";
			picker.dispatchEvent(new Event("change"));
			assert(
				requests.at(-1) === "properties=blink" &&
					bound("blink|bge", "bge"),
				"an unconfirmed assignment changed the badge or selector",
			);
			modelsAi.publish("blink");
			assert(
				bound("blink|bge", "blink") &&
					modelStatus(bge) === t("aiEnabled") &&
					modelStatus(blink) === t("aiEnabled"),
				"assigning features changed the enabled status of a model",
			);
			picker.value = "bge";
			picker.dispatchEvent(new Event("change"));
			assert(
				requests.at(-1) === "properties=bge" &&
					bound("blink|bge", "blink"),
				"the property badge should allow switching back without anticipating confirmation",
			);
			modelsAi.publish("bge");
			assert(
				bound("blink|bge", "bge") &&
					stable() &&
					roleStates("blink", "aiRoleEnabled") &&
					roleStates("bge", "aiRoleEnabled"),
				"switching property models changed search or unrelated text",
			);
			panel.querySelector(".gg-prop-head input").click();
			panel
				.querySelector(".gg-prop-editor > .gg-prop-footer button")
				.click();
			assert(
				locked() && picker.parentElement.hidden,
				"generating suggestions must lock the property selector",
			);
			panel.querySelector(".gg-prop-done .gg-prop-cancel").click();
			assert(
				!locked() &&
					!picker.parentElement.hidden &&
					bound("blink|bge", "bge"),
				"cancelling generation must restore the property selector",
			);
			searchTab.click();
			modelsAi.publish("blink");
			const badge = host.querySelector(".gg-task-badge");
			const spinner = badge.querySelector(".gg-task-spinner");
			const retry = (model) =>
				badge.querySelector(
					'.gg-task-action[data-model="' + model + '"]:not([hidden])',
				);
			const geometry = () =>
				[
					...panel.querySelectorAll(
						".gg-ai-heading,.gg-ai-emblem,.gg-panel-close,.gg-ai-tabs",
					),
					firstRole,
					secondRole,
				]
					.map((el) => {
						const { x, y, width, height } =
							el.getBoundingClientRect();
						return [x, y, width, height].join();
					})
					.join("|");
			const originalWidth = host.style.width;
			catalog.blink.index = "ready";
			catalog.bge.index = "idle";
			modelsAi.publish();
			assert(
				showsStatus("taskModelsEnabled"),
				"an unconfirmed model was announced as ready",
			);
			catalog.bge.index = "ready";
			modelsAi.publish();
			for (const width of [originalWidth, "388px"]) {
				host.style.width = width;
				const idle = geometry();
				assert(
					showsStatus("taskModelsReady"),
					"missing readiness summary at " + width,
				);
				catalog.bge.index = "preparing";
				modelsAi.publish();
				await new Promise((resolve) => setTimeout(resolve, 550));
				assert(
					badge.checkVisibility() &&
						spinner.checkVisibility() &&
						badge.title.includes(t("aiPreparingIndex")) &&
						geometry() === idle,
					"preparation moved the title, tabs or rows at " + width,
				);
				catalog.bge.index = { done: 2, total: 71 };
				modelsAi.publish();
				assert(
					badge.textContent.includes("2/71") &&
						badge.innerText.includes(t("taskDeepSearch")) &&
						spinner.checkVisibility() &&
						!roles.querySelector("progress,.gg-ai-role-status"),
					"progress inside a model row or missing header count",
				);
				badge.click();
				assert(
					!badge.matches("button,[aria-expanded],[aria-controls]") &&
						badge.tabIndex < 0 &&
						!host.querySelector(".gg-task-details") &&
						!badge.querySelector("progress,button:not([hidden])") &&
						badge.title.includes(t("taskFastReady")) &&
						geometry() === idle,
					"task status opened a menu or lost model information",
				);
				await graph.setLayoutBalance(width === originalWidth ? 30 : 40);
				assert(
					panel.contains(badge) &&
						spinner.checkVisibility() &&
						geometry() === idle,
					"short layout displaced the AI status",
				);
				catalog.bge.index = { done: 12345, total: 20000 };
				modelsAi.publish();
				assert(
					badge.textContent.includes("61%") &&
						badge.title.includes("12345") &&
						geometry() === idle,
					"large index counts lost precision or moved the title",
				);
				catalog.blink.index = { done: 3, total: 7 };
				modelsAi.publish();
				assert(
					spinner.checkVisibility() &&
						badge.innerText.includes(t("taskBothSearch")) &&
						!badge.innerText.includes("%") &&
						badge.title.includes(
							t("aiIndexing", { done: 3, total: 7 }),
						) &&
						badge.title.includes("12345") &&
						geometry() === idle,
					"overlapping indexes merged or moved rows",
				);
				catalog.bge.index = catalog.blink.index = "ready";
				modelsAi.publish();
				assert(
					badge.hidden &&
						showsStatus("taskModelsReady") &&
						geometry() === idle,
					"idle header changed after completion",
				);
			}
			host.style.width = originalWidth;
			const aiToggle = host.querySelector(".gg-ai-toggle");
			modelsAi.activity("warm");
			await new Promise((resolve) => setTimeout(resolve, 550));
			assert(
				badge.checkVisibility() &&
					badge.title.includes(t("aiWarmQuotes")),
				"ready search lost quote preparation",
			);
			aiToggle.click();
			assert(
				badge.hidden && aiToggle.title.includes(t("aiWarmQuotes")),
				"background quote preparation should only use the brain",
			);
			modelsAi.activity("idle");
			catalog.bge.index = { done: 2, total: 71 };
			modelsAi.publish();
			assert(badge.hidden, "short background work flashed on the board");
			transferActivity(true, false);
			await new Promise((resolve) => setTimeout(resolve, 2050));
			const dock = host.querySelector(".gg-task-dock");
			assert(
				dock.contains(badge) &&
					badge.checkVisibility() &&
					badge.textContent.includes(t("taskImport")) &&
					badge.title.includes(
						t("aiIndexing", { done: 2, total: 71 }),
					) &&
					spinner.checkVisibility(),
				"long transfer and indexing did not share the dock",
			);
			aiToggle.click();
			assert(
				dock.contains(badge) &&
					panel.getBoundingClientRect().bottom <=
						badge.getBoundingClientRect().top,
				"board activity covered the AI panel",
			);
			transferActivity(false, false);
			assert(
				panel.contains(badge) &&
					badge.checkVisibility() &&
					badge.textContent.includes("2/71"),
				"transfer completion suppressed active search work",
			);
			catalog.bge.index = "failed";
			catalog.blink.index = { done: 3, total: 7 };
			modelsAi.publish();
			aiToggle.click();
			assert(
				host.querySelector(".gg-task-dock").contains(badge) &&
					badge.checkVisibility() &&
					aiToggle.classList.contains("has-task-error"),
				"failure vanished when closing AI",
			);
			aiToggle.click();
			modelsTab.click();
			assert(
				!spinner.checkVisibility() &&
					badge.title.includes(
						t("aiIndexing", { done: 3, total: 7 }),
					) &&
					!retry("blink") &&
					retry("bge")?.checkVisibility() &&
					badge.title.includes(t("aiIndexError")),
				"model progress and errors should stay separate",
			);
			assert(
				stable() &&
					roleStates("bge", "aiSearchOff") &&
					searchShows("blink") &&
					!cardMode.disabled &&
					!cardMode.closest(".gg-ai-card-settings").hidden,
				"failed index looked active or hid card preferences",
			);
			retry("bge").click();
			assert(
				requests.at(-1) === "retry=bge",
				"retry targeted the wrong model",
			);
			catalog.bge.index = "partial";
			catalog.bge.coverage = { done: 64, total: 65, missing: 1 };
			modelsAi.publish();
			const recover = retry("bge");
			assert(
				searchShows("blink|bge") &&
					recover?.checkVisibility() &&
					badge.title.includes("64"),
				"partial BGE lost coverage or retry",
			);
			recover.click();
			assert(
				requests.at(-1) === "retry=bge",
				"partial retry targeted the wrong model",
			);
			catalog.blink.index = "ready";
			delete catalog.bge.coverage;
			for (const index of ["partial", "off", "ready"]) {
				catalog.bge.index = index;
				modelsAi.publish();
				assert(
					searchShows(index === "ready" ? "blink|bge" : "blink"),
					"stale search controls after index transition to " + index,
				);
			}
			bge.querySelector(".gg-ai-model-toggle").click();
			assert(requests.at(-1) === "bge=false", "disabled the wrong model");
			catalog.bge = { phase: "disabled", id: "two" };
			modelsAi.publish();
			assert(
				modelStatus(bge) === t("aiDisabled") &&
					showsStatus("taskModelReady") &&
					modelStatus(blink) === t("aiEnabled") &&
					bound("blink|bge", "blink", "blink") &&
					cardMode.disabled &&
					cardMode.closest(".gg-ai-card-settings").hidden &&
					locked() &&
					stable() &&
					roleStates("blink", "aiRoleEnabled") &&
					roleStates("bge", "aiRoleDisabled") &&
					propertyStatus("bge", "aiRoleDisabled"),
				"disabling BGE-M3 did not update its status and the property selector",
			);
			bge.querySelector(".gg-ai-model-toggle").click();
			assert(requests.at(-1) === "bge=true", "enabled the wrong model");
			catalog.bge = { phase: "enabled", id: "two" };
			modelsAi.publish("bge");
			const remove = bge.querySelector(".gg-ai-remove");
			remove.click();
			assert(
				!bge.querySelector(".gg-ai-warning").hidden &&
					blink.querySelector(".gg-ai-warning").hidden,
				"removal warning shown on the wrong model",
			);
			pressKey(panel.querySelector(".gg-ai-cancel"), "Escape");
			assert(
				document.activeElement === remove &&
					requests.at(-1) === "bge=true",
				"cancelled removal lost focus or affected the model",
			);
			remove.click();
			bge.querySelector(".gg-ai-danger").click();
			assert(
				requests.at(-1) === "remove=two",
				"removing BGE-M3 targeted another installation",
			);
			catalog.bge = { phase: "initial" };
			modelsAi.publish();
			assert(
				bound("blink", "blink") &&
					!bgePick.hidden &&
					modelStatus(blink) === t("aiEnabled") &&
					install.disabled,
				"removal did not update the picker, badges and model cards",
			);
			bgePick.click();
			assert(
				install.textContent.includes(size(MODEL_BUNDLES.bge.size)),
				"wrong BGE size",
			);
			install.click();
			assert(requests.at(-1) === "bge", "BGE installed another bundle");
			catalog.bge = { phase: "enabled", id: "three" };
			modelsAi.publish("bge");
			assert(
				bound("blink|bge", "bge") &&
					modelStatus(bge) === t("aiEnabled"),
				"BGE property assignment",
			);
			catalog.bge = { phase: "disabled", id: "three" };
			modelsAi.publish("blink");
			assert(
				bound("blink|bge", "blink", "blink") &&
					modelStatus(bge) === t("aiDisabled"),
				"stale BGE assignment after disable",
			);
			catalog.blink = { phase: "disabled", id: "one" };
			modelsAi.publish();
			assert(
				stable() &&
					showsStatus("taskModelsDisabled") &&
					searchShows("") &&
					roles.parentElement.querySelector("p").textContent ===
						t("aiNeedModelTab") &&
					firstRole.disabled &&
					secondRole.disabled &&
					roleStates("blink", "aiRoleDisabled") &&
					roleStates("bge", "aiRoleDisabled") &&
					locked() &&
					picker.hidden &&
					picker.selectedIndex === -1,
				"disabling the last model changed unrelated text",
			);
		},
		undefined,
		{
			ai: modelsAi,
			subscribeTransfers(listener) {
				transferActivity = listener;
				return () => {
					transferActivity = undefined;
				};
			},
			changeAiSearch(patch) {
				for (const [field, value] of Object.entries(patch)) {
					requests.push(field + "=" + value);
				}
			},
		},
	);
	const draftAi = {
		...modelsAi,
		generateProperties(options, signal) {
			this.last = { options, signal };
			return previewProperties(options);
		},
	};
	await checkGraph(
		"Property drafts keep the language and protect their installation through review",
		async ({ host }) => {
			const el = (selector) => host.querySelector(selector);
			catalog.blink = { phase: "enabled", id: "fast" };
			catalog.bge = { phase: "enabled", id: "deep" };
			draftAi.publish("blink");
			el(".gg-ai-toggle").click();
			const [, props, models] = host.querySelectorAll(".gg-ai-tab");
			props.click();
			const language = el(".gg-prop-form select");
			language.value = "ru";
			language.dispatchEvent(new Event("change"));
			el(".gg-prop-head input").click();
			models.click();
			draftAi.publish("bge");
			draftAi.publish("blink");
			const generate = el(".gg-prop-editor > .gg-prop-footer button");
			const fast = el('.gg-ai-entry[data-model="blink"]');
			const deep = el('.gg-ai-entry[data-model="bge"]');
			const toggle = (card) => card.querySelector(".gg-ai-model-toggle");
			const remove = (card) => card.querySelector(".gg-ai-remove");
			remove(fast).click();
			const confirm = el(".gg-ai-danger");
			const before = requests.length;
			// A delayed action can start while an earlier confirmation is still open.
			generate.click();
			confirm.dispatchEvent(new Event("click"));
			assert(
				draftAi.last.options.language === "ru" &&
					confirm.disabled &&
					requests.length === before,
				"the model transition reset the language or allowed a stale removal",
			);
			el(".gg-ai-cancel").click();
			const checkLocked = () => {
				const count = requests.length;
				toggle(deep).click();
				remove(deep).click();
				assert(
					requests.length === count &&
						toggle(deep).getAttribute("aria-disabled") === "true" &&
						remove(deep).disabled &&
						el("select.gg-ai-property-roles").disabled &&
						toggle(fast).getAttribute("aria-disabled") ===
							"false" &&
						!remove(fast).disabled,
					"only the installation in use must be protected",
				);
			};
			el(".gg-ai-panel .gg-panel-close").click();
			assert(
				!draftAi.last.signal.aborted && el(".gg-ai-panel").hidden,
				"closing AI stopped property analysis",
			);
			catalog.blink = { phase: "enabled", id: "replacement" };
			draftAi.publish("blink");
			await new Promise(requestAnimationFrame);
			el(".gg-ai-toggle").click();
			assert(
				draftAi.last.signal.aborted &&
					el(".gg-prop-review").hidden &&
					el(".gg-ai-body > [role=status]:not([hidden])")
						?.textContent,
				"external replacement left a stale calculation or silently reset the draft",
			);
			draftAi.publish("bge");
			props.click();
			el(".gg-prop-discover").click();
			models.click();
			checkLocked();
			await new Promise(requestAnimationFrame);
			props.click();
			const member = el(".gg-topic-member input");
			member.click();
			el(".gg-settings-toggle").click();
			assert(el(".gg-ai-panel").hidden, "settings did not replace AI");
			el(".gg-ai-toggle").click();
			assert(
				member.checkVisibility() && member.checked,
				"switching panels lost the topic selection",
			);
			models.click();
			checkLocked();
			toggle(fast).click();
			assert(
				requests.at(-1) === "blink=false",
				"unrelated model is locked",
			);
			catalog.blink = { phase: "disabled", id: "replacement" };
			draftAi.publish("bge");
			props.click();
			assert(
				member.isConnected && member.checked,
				"switching tabs or Blink lost the draft",
			);
			el(".gg-prop-review .gg-prop-primary:not([hidden])").click();
			await new Promise(requestAnimationFrame);
			models.click();
			checkLocked();
			props.click();
			assert(
				el(".gg-prop-path") && language.value === "ru",
				"review or language lost on return",
			);
			el(".gg-prop-review .gg-prop-cancel").click();
			generate.click();
			el(".gg-ai-toggle").click();
			el(".gg-ai-toggle").click();
			el(".gg-prop-done .gg-prop-cancel").click();
			await new Promise(requestAnimationFrame);
			assert(
				draftAi.last.signal.aborted && el(".gg-prop-review").hidden,
				"Stop after reopening allowed a late preview",
			);
			models.click();
			assert(
				!remove(deep).disabled &&
					toggle(deep).getAttribute("aria-disabled") === "false",
				"cancelling review left model controls locked",
			);
		},
		undefined,
		{ ai: draftAi },
	);
	await checkGraph(
		"AI drives installation independently of dropdown visibility and preserves the query",
		async ({ host }) => {
			const button = host.querySelector(".gg-ai-toggle");
			const panel = host.querySelector(".gg-ai-panel");
			const input = host.querySelector(".gg-search");
			input.value = "one";
			button.click();
			const install = panel.querySelector(".gg-ai-primary");
			const [search, properties, models] =
				panel.querySelectorAll('[role="tab"]');
			const checkAssignments = (expected) => {
				const field = panel.querySelector(
					".gg-ai-properties select.gg-ai-property-roles",
				);
				assert(
					field.disabled &&
						(field.selectedOptions[0]?.getAttribute("aria-label") ??
							"") === expected &&
						(field.querySelector("span.gg-ai-role:not([hidden])")
							?.title ?? "") === expected,
					"incorrect single-model bindings during " +
						panel.dataset.state,
				);
			};
			const locked = () =>
				search.disabled &&
				properties.disabled &&
				!models.disabled &&
				models.getAttribute("aria-selected") === "true";
			assert(
				locked() && document.activeElement === models,
				"missing model did not lock feature tabs",
			);
			checkAssignments("");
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
			const status = panel.querySelector(".gg-task-badge");
			assert(
				locked() &&
					status.innerText.includes("50%") &&
					status.querySelector(".gg-task-spinner").checkVisibility(),
				"actual progress lost on reopen",
			);
			checkAssignments("");
			panel.querySelector(".gg-ai-cancel").click();
			assert(!install.hidden, "cannot retry after cancellation");
			install.click();
			ai.emit({ phase: "verifying", remote: true });
			await new Promise((resolve) => setTimeout(resolve, 550));
			assert(
				panel.querySelector(".gg-ai-cancel").hidden &&
					!host.querySelector(".gg-task-action:not([hidden])"),
				"other window's installation could be cancelled",
			);
			ai.emit({ phase: "verifying" });
			assert(
				panel.querySelector(".gg-ai-cancel").checkVisibility(),
				"cannot cancel verification",
			);
			ai.emit({ phase: "saving" });
			assert(
				panel.querySelector(".gg-ai-cancel").hidden &&
					!host.querySelector(".gg-task-action:not([hidden])") &&
					status.querySelector(".gg-task-counter").hidden,
				"cancel or percentage offered during commit",
			);
			ai.setEnabled(true);
			checkAssignments(defaultModels.search.name);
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
			].filter((field) => !field.closest(".gg-ai-card-settings[hidden]"));
			assert(
				fields.length === 2 && fields.every((field) => !field.disabled),
				"search controls not ready",
			);
			toggle.focus();
			toggle.click();
			checkAssignments("");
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
			checkAssignments(defaultModels.search.name);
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
			checkAssignments("");
			assert(
				locked() && !install.hidden && input.value === "one",
				"remove affected search or left model installed",
			);
			ai.setEnabled(true);
			search.click();
			panel.querySelector(".gg-aiMode").focus();
			ai.emit({ phase: "removing" });
			checkAssignments("");
			assert(
				locked() && document.activeElement === models,
				"remote removal stranded focus in hidden search",
			);
			ai.emit({ phase: "damaged", id: "broken" });
			checkAssignments("");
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
