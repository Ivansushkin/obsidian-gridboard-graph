import { assert, note, pressKey as press } from "./fixture.mjs";

export async function runKeyboardNavigation({ checkGraph }) {
	await checkGraph(
		"one graph entry follows focus and retains a separate native pin",
		({ host }) => {
			const canvas = host.querySelector(".gg-canvas");
			const first = host.querySelector(
				'[data-note="A.md"] .gg-note-link',
			);
			const second = host.querySelector(
				'[data-note="B.md"] .gg-note-link',
			);
			const stops = () => [...canvas.querySelectorAll('[tabindex="0"]')];
			assert(
				canvas.getAttribute("tabindex") === "-1" &&
					stops().length === 2 &&
					stops()[0] === first &&
					stops()[1].matches(".gg-note-pin"),
				"the scene must offer only the first card and its pin to Tab",
			);
			first.focus();
			assert(
				press(first, "ArrowDown") &&
					document.activeElement === second &&
					stops()[0] === second &&
					stops().length === 2,
				"Down must transfer both focus and the entry point",
			);
			assert(
				press(second, "Home") && document.activeElement === first,
				"Home did not return to the first card",
			);
			assert(
				press(first, "Escape") && document.activeElement === canvas,
				"Escape must return to the canvas even without a context menu",
			);
		},
		{ folders: [], notes: [note("A.md"), note("B.md")], links: [] },
	);

	await checkGraph(
		"keyboard focus brings a zoomed card into the unobstructed canvas",
		async ({ host, graph }) => {
			const canvas = host.querySelector(".gg-canvas");
			const first = host.querySelector(".gg-note-link");
			const toolbar = host.querySelector(".gg-search-panel");
			const zoom = host.querySelector(".gg-zoom-controls");
			host.scrollIntoView({ block: "center" });
			for (let i = 0; i < 12; i++) {
				press(canvas, "+");
			}
			first.focus({ preventScroll: true, focusVisible: true });
			assert(press(first, "End"), "the graph did not handle End");
			const last = host.querySelector(
				'[data-note="Row 20.md"] .gg-note-link',
			);
			const visible = () => {
				const box = last
					.querySelector(".gg-note-card")
					.getBoundingClientRect();
				const viewport = canvas.getBoundingClientRect();
				return (
					box.left >= viewport.left &&
					box.right <= zoom.getBoundingClientRect().left &&
					box.top >= toolbar.getBoundingClientRect().bottom &&
					box.bottom <= viewport.bottom
				);
			};
			assert(
				document.activeElement === last && visible(),
				"End left focus out of view",
			);
			await graph.setData({
				folders: [],
				notes: [
					note("A first.md"),
					...Array.from({ length: 20 }, (_, i) =>
						note(`Row ${i + 1}.md`),
					),
				],
				links: [],
			});
			assert(
				document.activeElement === last && visible(),
				"relayout hid or lost active focus",
			);
		},
		{
			folders: [],
			notes: Array.from({ length: 20 }, (_, i) =>
				note(`Row ${i + 1}.md`),
			),
			links: [],
		},
	);

	await checkGraph(
		"keyboard focus stays visible when a resize lets settings cover the graph",
		({ host, graph }) => {
			const settings = host.querySelector(".gg-settings-toggle");
			const card = host.querySelector(".gg-note-link");
			const canvas = host.querySelector(".gg-canvas");
			settings.click();
			card.focus({ preventScroll: true, focusVisible: true });
			assert(
				press(card, "Escape") && document.activeElement === canvas,
				"Escape from the card did not reach the canvas",
			);
			press(canvas, "Escape", { repeat: true });
			assert(
				settings.getAttribute("aria-expanded") === "true" &&
					document.activeElement === canvas,
				"holding Escape on the canvas also dismissed settings",
			);
			card.focus({ preventScroll: true, focusVisible: true });
			host.style.cssText = "width:300px;height:220px";
			assert(
				settings.getAttribute("aria-expanded") === "true" &&
					getComputedStyle(host.querySelector(".gg-search"))
						.visibility === "hidden",
				"fixture must place settings over the compact graph",
			);
			graph.resize();
			const box = card
				.querySelector(".gg-note-card")
				.getBoundingClientRect();
			const view = canvas.getBoundingClientRect();
			assert(
				settings.getAttribute("aria-expanded") === "false" &&
					document.activeElement === card &&
					box.right > view.left &&
					box.left < view.right &&
					box.top < view.bottom &&
					box.bottom >
						host
							.querySelector(".gg-search-panel")
							.getBoundingClientRect().bottom,
				"resize obscured the focus or returned it to the settings button",
			);
		},
	);

	await checkGraph(
		"search enters matching items, announces changes and returns on Escape",
		async ({ host, graph, opened }) => {
			const search = host.querySelector(".gg-search");
			const status = host.querySelector(
				'.gg-search-panel [role="status"]',
			);
			const link = (path) =>
				host.querySelector(`[data-note="${path}"] .gg-note-link`);
			search.focus();
			const type = (value) => {
				search.value = value;
				search.dispatchEvent(new Event("input"));
			};
			type(".md");
			assert(
				status?.textContent.includes("2"),
				"search did not announce two matches",
			);
			assert(
				press(search, "Enter") &&
					document.activeElement === link("A/B/two.md") &&
					opened.path === "A/B/two.md" &&
					opened.count === 1,
				"Enter did not focus the first match",
			);
			assert(
				press(document.activeElement, "Enter", { repeat: true }) &&
					opened.count === 1,
				"holding Enter after focusing the search result opened the file",
			);
			assert(
				press(document.activeElement, "ArrowDown") &&
					document.activeElement === link("A/one.md") &&
					opened.count === 1,
				"Down did not move to the next result",
			);
			assert(
				press(document.activeElement, " ") && opened.count === 1,
				"Space changed the file during search traversal",
			);
			assert(
				press(document.activeElement, "Enter") &&
					document.activeElement === link("A/one.md") &&
					opened.path === "A/one.md" &&
					opened.count === 2 &&
					opened.search?.isCurrent(),
				"explicit Enter must open the focused result once",
			);
			assert(
				press(document.activeElement, "Escape") &&
					document.activeElement === search &&
					search.value === ".md",
				"Escape did not return to the query",
			);
			assert(
				press(search, "Escape", { repeat: true }) &&
					search.value === ".md",
				"holding Escape cleared the query without a second press",
			);
			assert(
				press(search, "Escape") &&
					search.value === ".md" &&
					press(search, "Escape") &&
					search.value === "",
				"pressing Escape again did not clear the query",
			);
			type("one");
			press(search, "Enter");
			host.querySelector(".gg-settings-toggle").focus();
			link("A/one.md").focus();
			press(document.activeElement, "End");
			assert(
				document.activeElement !== link("A/one.md") &&
					search.value === "one",
				"leaving the canvas kept navigation restricted to search matches",
			);
			search.focus();
			type("missing");
			assert(
				status.textContent === "Совпадений нет" &&
					!press(search, "Enter") &&
					document.activeElement === search,
				"empty results did not report or retained the wrong focus",
			);
			type("two");
			await graph.setData({ folders: ["Empty"], notes: [], links: [] });
			assert(
				status.textContent === "Совпадений нет" &&
					document.activeElement === search,
				"updating the layout left stale results or moved focus",
			);
		},
	);

	let restore;
	await checkGraph(
		"menu dismissal restores a surviving pin, a hidden file's parent or the canvas on deletion",
		async ({ host, graph }) => {
			const popup = host.appendChild(document.createElement("button"));
			const pin = host.querySelector(
				'[data-note="A/B/two.md"] .gg-note-pin',
			);
			const parent = host.querySelector('[data-folder="A/B"]');
			const layout = { layoutBalance: 0, blockSpacing: 112 };
			const showMenu = (target) => {
				target.focus();
				assert(
					press(target, "ContextMenu"),
					"control did not open its menu",
				);
				popup.focus();
			};
			showMenu(pin);
			await graph.applyLayoutState(layout, layout, "idle", {
				fileSortOrder: "name-desc",
			});
			restore();
			assert(
				document.activeElement === pin,
				"menu did not return to its pin",
			);
			showMenu(pin);
			await graph.applyLayoutState(layout, layout, "idle", {
				foldedFolders: ["A/B"],
			});
			assert(
				document.activeElement === popup,
				"folding stole focus from the menu",
			);
			restore();
			assert(
				parent.contains(document.activeElement) &&
					document.activeElement.matches(
						'[data-display-mode="folded"]',
					),
				"menu did not return to the nearest visible folder",
			);
			const mode = parent.querySelector('[data-display-mode="compact"]');
			showMenu(mode);
			await graph.applyLayoutState(layout, layout, "idle", {
				foldedFolders: [],
			});
			restore();
			assert(
				document.activeElement === mode,
				"folder menu lost the invoking control after a display change",
			);
			const file = host.querySelector(
				'[data-note="A/B/two.md"] .gg-note-link',
			);
			showMenu(file);
			await graph.setData({
				folders: ["A/B"],
				notes: [note("A/one.md")],
				links: [],
			});
			restore();
			assert(
				document.activeElement === host.querySelector(".gg-canvas"),
				"menu treated a deleted file as a folded descendant",
			);
			showMenu(parent.querySelector(".gg-folder-label"));
			graph.dispose();
			restore();
			assert(
				document.activeElement === popup,
				"a disposed graph reclaimed focus",
			);
		},
		undefined,
		{
			contextMenu: (_target, anchor) => {
				restore = anchor.keyboard.restore;
			},
		},
	);
	const menus = [];
	await checkGraph(
		"keyboard context menu targets a file, an empty folder and the canvas",
		({ host }) => {
			const file = host.querySelector(
				'[data-note="A/one.md"] .gg-note-link',
			);
			const folder = host.querySelector(
				'[data-folder="Empty"] .gg-folder-label',
			);
			const search = host.querySelector(".gg-search");
			search.focus();
			search.value = "one";
			search.dispatchEvent(new Event("input"));
			press(search, "Enter");
			assert(
				press(file, "F10", { shiftKey: true }),
				"Shift+F10 did not open the file menu",
			);
			const popup = host.appendChild(document.createElement("button"));
			popup.focus();
			menus[0].anchor.keyboard.restore();
			popup.remove();
			assert(
				document.activeElement === file &&
					press(file, "Escape") &&
					document.activeElement === search,
				"restoring focus from the menu lost the search navigation",
			);
			folder.focus();
			assert(
				document.activeElement === folder &&
					press(folder, "ContextMenu"),
				"empty folder cannot open its menu",
			);
			const canvas = host.querySelector(".gg-canvas");
			assert(
				press(folder, "Escape") && document.activeElement === canvas,
				"folder focus cannot return to the canvas",
			);
			assert(
				press(canvas, "ContextMenu"),
				"canvas cannot open the root menu",
			);
			const rootPopup = host.appendChild(
				document.createElement("button"),
			);
			rootPopup.focus();
			menus[2].anchor.keyboard.restore();
			rootPopup.remove();
			assert(
				document.activeElement === canvas,
				"root menu did not restore canvas focus",
			);
			assert(
				menus.length === 3 &&
					menus[0].kind === "file" &&
					menus[0].path === "A/one.md" &&
					menus[1].kind === "folder" &&
					menus[1].path === "Empty" &&
					menus[2].kind === "root",
				"keyboard menu received the wrong targets",
			);
		},
		undefined,
		{
			contextMenu: (target, anchor) => menus.push({ ...target, anchor }),
		},
	);
}
