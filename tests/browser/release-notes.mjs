import { getTranslator } from "../../src/i18n.ts";
import { GraphRenderer } from "../../src/renderer.ts";
import { assert, note, pressKey } from "./fixture.mjs";

const notes = {
	version: "1.1.0",
	language: "en",
	sections: ["Search", "Cards"].map((title) => ({
		title,
		points: Array(6).fill("<A long point about the latest release>"),
	})),
};

export async function runReleaseNotes({ check, checkGraph }) {
	let dismissals = 0;
	await checkGraph(
		"release notes fit beside the toolbar and switch exclusively without dismissing twice",
		({ host, graph }) => {
			const search = host.querySelector(".gg-search");
			const toggle = host.querySelector(".gg-settings-toggle");
			const zoom = host.querySelector(".gg-zoom-controls");
			const viewport = host.querySelector(".gg-viewport");
			const stage = host.querySelector(".gg-stage");
			const initialCamera = stage.getAttribute("transform");
			host.style.cssText = "width:300px;height:200px";
			search.focus();
			graph.setReleaseNotes(notes, true);
			const panel = host.querySelector(".gg-release-notes");
			const close = panel.querySelector("button");
			const changelog = panel.querySelector("a");
			const list = panel.querySelector(".gg-release-notes-body");
			const heading = panel.querySelector("h2");
			assert(
				changelog?.closest("footer")?.previousElementSibling === list,
				"the changelog belongs below the list in a separate footer",
			);
			assert(document.activeElement === search, "showing moved focus");
			assert(
				!panel.hidden && panel.tagName === "SECTION",
				"not a visible region",
			);
			assert(
				heading.textContent.includes(notes.version),
				"version missing",
			);
			const headings = list.querySelectorAll("h3");
			assert(
				list.lang === "en" && headings.length === notes.sections.length,
				"localized release headings missing",
			);
			for (const [index, { title, points }] of notes.sections.entries()) {
				const heading = headings[index];
				const bullets = heading.nextElementSibling;
				assert(
					heading.textContent === title &&
						bullets.tagName === "UL" &&
						bullets.children.length === points.length &&
						bullets.firstElementChild.textContent === points[0],
					"each heading needs its own list of plain text points",
				);
			}
			assert(
				list.scrollHeight > list.clientHeight,
				"long notes do not scroll",
			);
			assert(
				changelog?.href ===
					"https://github.com/Ivansushkin/obsidian-gridboard-graph/blob/main/CHANGELOG.md" &&
					changelog.target === "_blank" &&
					changelog.textContent === "Полный ченджлог",
				"the release notes need a localized link to the full changelog",
			);
			const linkBounds = changelog.getBoundingClientRect();
			assert(
				linkBounds.left === heading.getBoundingClientRect().left &&
					linkBounds.top >= list.getBoundingClientRect().bottom,
				"the footer link is not aligned under the notes",
			);
			list.scrollTop = list.scrollHeight;
			graph.setReleaseNotes({ ...notes }, true);
			assert(
				list.scrollTop > 0 &&
					changelog.getBoundingClientRect().top === linkBounds.top,
				"the changelog link moved when the release notes scrolled",
			);
			const cardBounds = panel.getBoundingClientRect();
			const viewportBounds = viewport.getBoundingClientRect();
			assert(
				cardBounds.top >= search.getBoundingClientRect().bottom &&
					cardBounds.bottom <= viewportBounds.bottom &&
					cardBounds.right < zoom.getBoundingClientRect().left &&
					host.contains(
						document.elementFromPoint(
							viewportBounds.left + 13,
							viewportBounds.bottom - 3,
						),
					),
				"short pane clipped notes or covered toolbar controls",
			);
			const exposed = document.elementFromPoint(
				viewportBounds.left + 13,
				viewportBounds.bottom - 3,
			);
			assert(
				exposed.closest(".gg-canvas"),
				"the overlay blocks the uncovered graph",
			);
			const settings = host.querySelector(".gg-settings-panel");
			const release = host.querySelector(".gg-release-notes-toggle");
			const shortcuts = host.querySelector(".gg-shortcuts-toggle");
			const help = host.querySelector(".gg-shortcuts-panel");
			const selected = (button) => {
				const active = host.querySelectorAll(
					'.gg-panel-toggle[aria-expanded="true"]',
				);
				const visible = host.querySelectorAll(
					".gg-right-panels > :not([hidden])",
				);
				assert(
					active.length === (button ? 1 : 0) &&
						visible.length === active.length &&
						(!button ||
							(button === active[0] &&
								button.getAttribute("aria-controls") ===
									visible[0].id)),
					"the highlighted button and the visible panel disagree",
				);
			};
			selected(release);
			const inactive = getComputedStyle(toggle).backgroundColor;
			toggle.click();
			selected(toggle);
			assert(
				dismissals === 1 &&
					!settings.hidden &&
					getComputedStyle(toggle).backgroundColor !== inactive,
				"switching did not acknowledge the release and highlight settings",
			);
			graph.setReleaseNotes(notes, true);
			selected(toggle);
			shortcuts.click();
			selected(shortcuts);
			assert(
				help.querySelector("kbd") &&
					help.querySelector("dl").scrollHeight >
						help.querySelector("dl").clientHeight,
				"shortcut keys are missing or clipped",
			);
			release.click();
			graph.setReleaseNotes(notes, false);
			selected(release);
			assert(
				dismissals === 1 && !panel.hidden,
				"a delayed write hid a manually reopened release",
			);
			close.focus();
			pressKey(close, "Escape");
			selected();
			assert(
				document.activeElement === release && dismissals === 1,
				"Escape did not restore focus or wrote a second dismissal",
			);
			release.click();
			close.click();
			selected();
			for (const button of [toggle, release, shortcuts]) {
				button.click();
				selected(button);
				button.click();
				selected();
				button.click();
				host.querySelector(".gg-canvas").dispatchEvent(
					new MouseEvent("click", { bubbles: true }),
				);
				selected();
			}
			assert(
				dismissals === 1 &&
					getComputedStyle(toggle).backgroundColor === inactive,
				"manual closes rewrote the release or left an active style",
			);
			assert(
				stage.getAttribute("transform") === initialCamera,
				"notes changed the camera",
			);
		},
		undefined,
		{ dismissReleaseNotes: () => dismissals++ },
	);

	let attempts = 0;
	let finishSave;
	await checkGraph(
		"manual release dismissal retries a failed save without duplicating a pending write",
		async ({ host, graph }) => {
			const release = host.querySelector(".gg-release-notes-toggle");
			const panel = host.querySelector(".gg-release-notes");
			host.querySelector(".gg-shortcuts-toggle").click();
			graph.setReleaseNotes(notes, true);
			assert(panel.hidden, "a late auto-show request replaced help");
			release.click();
			release.click();
			assert(
				attempts === 1,
				"manual dismissal did not save the unread version",
			);
			release.click();
			release.click();
			assert(attempts === 1, "closing again duplicated a pending save");
			graph.setReleaseNotes(notes, true);
			finishSave();
			await Promise.resolve();
			assert(
				panel.hidden,
				"failed save immediately reopened the release",
			);
			release.click();
			host.querySelector(".gg-settings-toggle").click();
			assert(
				attempts === 2,
				"switching panels did not retry after failure",
			);
			release.click();
			graph.setReleaseNotes(notes, false);
			finishSave();
			await Promise.resolve();
			assert(
				!panel.hidden,
				"the delayed save closed the reopened release",
			);
			release.click();
			assert(attempts === 2, "closing a read release saved it again");
		},
		undefined,
		{
			dismissReleaseNotes() {
				attempts++;
				return new Promise((resolve) => {
					finishSave = resolve;
				});
			},
		},
	);

	await checkGraph(
		"outside clicks cannot dismiss an automatic release in a hidden graph",
		({ host, graph }) => {
			const before = dismissals;
			host.style.display = "none";
			graph.setReleaseNotes(notes, true);
			document.body.click();
			host.style.display = "";
			assert(
				dismissals === before &&
					!host.querySelector(".gg-release-notes").hidden,
				"a click in another tab acknowledged an unseen release",
			);
			document.body.click();
			assert(
				dismissals === before + 1,
				"visible graph ignored the outside click",
			);
		},
		undefined,
		{ dismissReleaseNotes: () => dismissals++ },
	);

	await checkGraph(
		"unavailable settings reveal their first keyboard target in a short pane",
		({ host, graph }) => {
			host.style.cssText = "width:300px;height:200px";
			const button = host.querySelector(".gg-settings-toggle");
			const body = host.querySelector(".gg-settings-body");
			graph.setSettingsState(false, false);
			button.click();
			const bounds = body.getBoundingClientRect();
			const focused = document.activeElement.getBoundingClientRect();
			assert(
				body.contains(document.activeElement) &&
					focused.top >= bounds.top &&
					focused.bottom <= bounds.bottom,
				"keyboard focus landed outside the scrollable settings body",
			);
			button.click();
			graph.setSettingsState(true, false);
			button.click();
			assert(
				body.scrollTop === 0 &&
					document.activeElement === body.querySelector("summary"),
				"reopening available settings lost the first control",
			);
		},
	);

	await checkGraph(
		"scrolling keeps release text and shortcut keys clear of overlay scrollbars",
		({ host, graph }) => {
			graph.setReleaseNotes(notes, false);
			for (const width of [720, 300, 220]) {
				host.style.cssText = `width:${width}px;height:200px`;
				for (const [name, content] of [
					["release-notes", "li, h3"],
					["shortcuts", "kbd"],
				]) {
					const button = host.querySelector(`.gg-${name}-toggle`);
					button.click();
					const list = host.querySelector(
						".gg-right-panels > :not([hidden]) .gg-panel-scroll",
					);
					const header = list.previousElementSibling;
					const top = header.getBoundingClientRect().top;
					list.scrollTop = list.scrollHeight;
					assert(
						list.scrollTop > 0 &&
							header.getBoundingClientRect().top === top,
						`${width}px: ${name} must scroll independently of its header`,
					);
					const edge =
						list.getBoundingClientRect().left + list.clientWidth;
					for (const item of list.querySelectorAll(content)) {
						assert(
							edge - item.getBoundingClientRect().right >= 12,
							`${width}px: ${name} content reaches the overlay scrollbar`,
						);
					}
					button.click();
				}
			}
		},
	);

	await checkGraph(
		"release notes can be read and closed in the shortest narrow pane",
		({ host, graph }) => {
			host.style.cssText = "width:220px;height:140px";
			host.scrollIntoView({ block: "center" });
			graph.setReleaseNotes(notes, true);
			const panel = host.querySelector(".gg-release-notes");
			const list = panel.querySelector(".gg-release-notes-body");
			const close = panel.querySelector("button");
			const changelog = panel.querySelector("a");
			assert(
				changelog?.textContent === "Полный ченджлог" &&
					changelog.querySelector("span").getBoundingClientRect()
						.width > 0,
				"the compact link needs an accessible name",
			);
			const bounds = close.getBoundingClientRect();
			const centerX = bounds.x + bounds.width / 2;
			const centerY = bounds.y + bounds.height / 2;
			const icon = close
				.querySelector("svg path")
				?.getBoundingClientRect();
			assert(
				icon &&
					Math.abs(icon.x + icon.width / 2 - centerX) < 0.5 &&
					Math.abs(icon.y + icon.height / 2 - centerY) < 0.5,
				"the close icon is not centered in the button",
			);
			const hit = document.elementFromPoint(centerX, centerY);
			assert(
				close.contains(hit),
				"the close button is clipped or covered",
			);
			const linkBounds = changelog.getBoundingClientRect();
			const linkHit = document.elementFromPoint(
				linkBounds.x + linkBounds.width / 2,
				linkBounds.y + linkBounds.height / 2,
			);
			assert(
				changelog.contains(linkHit),
				"the changelog link is clipped or covered",
			);
			assert(
				list.clientHeight >=
					parseFloat(getComputedStyle(list).lineHeight) &&
					list.scrollHeight > list.clientHeight,
				"the list has no room for a line of text",
			);
			host.querySelector(".gg-settings-toggle").click();
			assert(
				panel.hidden &&
					!host.querySelector(".gg-settings-panel").hidden,
				"compact settings left the release visible",
			);
			host.querySelector(".gg-shortcuts-toggle").click();
			const shortcuts = host.querySelector(".gg-shortcuts-list");
			assert(
				shortcuts.clientHeight > 0 &&
					shortcuts.scrollHeight > shortcuts.clientHeight &&
					shortcuts.scrollWidth <= shortcuts.clientWidth + 1,
				"compact shortcut list is clipped",
			);
			assert(
				graph.focusSearch() &&
					host.querySelector(".gg-shortcuts-panel").hidden,
				"compact help blocked keyboard search",
			);
		},
	);

	await check(
		"long localized release headings leave a readable row in short panes",
		() => {
			for (const [locale, width, heights] of [
				["kk", 275, [146, 200]],
				["uz", 246, [146, 300]],
				["ru", 300, [200, 300]],
				["kk", 220, [420]],
				["kk", 600, [140]],
			]) {
				const host = document.createElement("div");
				host.style.width = `${width}px`;
				document.body.append(host);
				const graph = new GraphRenderer(
					host,
					{ open() {} },
					getTranslator(locale, locale),
				);
				try {
					graph.setReleaseNotes(notes, true);
					const list = host.querySelector(".gg-release-notes-body");
					const panel = host.querySelector(".gg-release-notes");
					const text = document.createRange();
					text.selectNodeContents(list.firstElementChild);
					for (const height of heights) {
						host.style.height = `${height}px`;
						assert(
							list.clientHeight >=
								text.getClientRects()[0].height &&
								panel.querySelector("a").getBoundingClientRect()
									.bottom <=
									panel.getBoundingClientRect().bottom,
							`${locale} at ${width}x${height}: heading or footer clipped the release list`,
						);
					}
				} finally {
					graph.dispose();
					host.remove();
				}
			}
		},
	);

	await checkGraph(
		"automatic releases close on Escape or an outside click but do not interrupt search",
		({ host, graph }) => {
			const search = host.querySelector(".gg-search");
			const panel = host.querySelector(".gg-release-notes");
			const before = dismissals;
			graph.setReleaseNotes(notes, true);
			search.focus();
			search.value = "test";
			pressKey(search, "Escape");
			assert(
				!panel.hidden && !search.value && dismissals === before,
				"clearing search dismissed the release",
			);
			pressKey(panel.querySelector("button"), "Escape");
			assert(
				panel.hidden && dismissals === before + 1,
				"Escape did not dismiss the automatic release",
			);
			graph.setReleaseNotes(notes, true);
			assert(
				panel.hidden,
				"a failed or delayed save immediately reopened the dismissed panel",
			);
			graph.setReleaseNotes({ ...notes, version: "2.0.0" }, true);
			assert(!panel.hidden, "a new version failed to appear");
			search.focus();
			search.click();
			assert(
				panel.hidden &&
					dismissals === before + 2 &&
					document.activeElement === search,
				"outside click lost focus or dismissal",
			);
		},
		undefined,
		{ dismissReleaseNotes: () => dismissals++ },
	);

	await checkGraph(
		"keyboard focus and fitted pins stay visible around open release notes",
		({ host, graph }) => {
			const link = host.querySelector(".gg-note-link");
			const card = link.querySelector(".gg-note-card");
			const panel = host.querySelector(".gg-release-notes");
			const fit = host.querySelector(
				'[aria-label="Вписать граф в окно"]',
			);
			const overlaps = () => {
				const target = card.getBoundingClientRect();
				const overlay = panel.getBoundingClientRect();
				return (
					target.left < overlay.right &&
					target.right > overlay.left &&
					target.top < overlay.bottom &&
					target.bottom > overlay.top
				);
			};
			for (const width of [600, 355]) {
				host.style.cssText = `width:${width}px;height:430px`;
				fit.focus({ preventScroll: true });
				fit.click();
				graph.setReleaseNotes(notes, true);
				assert(
					overlaps(),
					`${width}px: the fixture did not cover the card`,
				);
				link.focus({ preventScroll: true, focusVisible: true });
				assert(
					!overlaps() &&
						document.activeElement === link &&
						!panel.hidden,
					`${width}px: keyboard focus is covered by the release notes`,
				);
				const pin = host.querySelector(".gg-note-pin");
				pin.click();
				graph.setReleaseNotes(notes, false);
				host.querySelector(".gg-release-notes-toggle").click();
				pressKey(panel.querySelector("button"), "2", {
					shiftKey: true,
				});
				assert(
					!panel.hidden && !overlaps(),
					`${width}px: pin fitting is covered by the release notes`,
				);
				pin.click();
				graph.setReleaseNotes(undefined, false);
			}
		},
		{ folders: [], notes: [note("Pinned note.md")], links: [] },
	);
}
