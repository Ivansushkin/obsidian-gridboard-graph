import { assert, note, pressKey } from "./fixture.mjs";

const notes = {
	version: "1.1.0",
	language: "en",
	points: Array(12).fill("<A long point about the latest release>"),
};

export async function runReleaseNotes({ checkGraph }) {
	let dismissals = 0;
	await checkGraph(
		"release notes stay non-modal, fit beside graph controls and wait for dismissal",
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
			const list = panel.querySelector("ul");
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
			assert(
				list.lang === "en" &&
					list.firstElementChild.textContent === notes.points[0],
				"content was not rendered as localized text",
			);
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
			toggle.click();
			const settings = host
				.querySelector(".gg-settings-panel")
				.getBoundingClientRect();
			assert(
				settings.height > 0 &&
					settings.top >= panel.getBoundingClientRect().bottom &&
					changelog.getBoundingClientRect().bottom <=
						panel.getBoundingClientRect().bottom,
				"settings overlap the release notes or push the footer out of the card",
			);
			toggle.click();
			close.focus();
			pressKey(close, "Escape");
			assert(
				!panel.hidden && dismissals === 0,
				"Escape dismissed the release",
			);
			graph.setReleaseNotes(notes, false);
			close.click();
			assert(
				dismissals === 0 && document.activeElement === close,
				"a pending write accepted another close or lost focus",
			);
			graph.setReleaseNotes(notes, true);
			close.click();
			assert(
				dismissals === 1 && !panel.hidden,
				"a close bypassed the saved settings",
			);
			graph.setReleaseNotes(undefined, false);
			assert(
				panel.hidden && document.activeElement === toggle,
				"saved dismissal hid the focused control without returning focus",
			);
			assert(
				stage.getAttribute("transform") === initialCamera,
				"notes changed the camera",
			);
		},
		undefined,
		{ dismissReleaseNotes: () => dismissals++ },
	);

	await checkGraph(
		"release notes can be read and closed in the shortest narrow pane",
		({ host, graph }) => {
			host.style.cssText = "width:220px;height:140px";
			host.scrollIntoView({ block: "center" });
			graph.setReleaseNotes(notes, true);
			const panel = host.querySelector(".gg-release-notes");
			const list = panel.querySelector("ul");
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
				list.clientHeight > 0 && list.scrollHeight > list.clientHeight,
				"the list has no scrollable visible area",
			);
			host.querySelector(".gg-settings-toggle").click();
			assert(
				list.clientHeight > 0 &&
					changelog.getBoundingClientRect().bottom <=
						panel.getBoundingClientRect().bottom,
				"opening compact settings squeezed out the list or footer",
			);
		},
		undefined,
		{ dismissReleaseNotes() {} },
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
				host.querySelector(".gg-fit-pins").click();
				assert(
					!overlaps(),
					`${width}px: pin fitting is covered by the release notes`,
				);
				pin.click();
				graph.setReleaseNotes(undefined, false);
			}
		},
		{ folders: [], notes: [note("Pinned note.md")], links: [] },
		{ dismissReleaseNotes() {} },
	);
}
