import { GraphRenderer } from "../../src/renderer.ts";
import { getTranslator } from "../../src/i18n.ts";
import { normalizeGraphData } from "../../src/layout/model.ts";
import {
	isolatedNotes,
	finishHighlights,
	noteOpacity,
	assert,
	note,
	pressKey,
	settle,
	withGraph,
} from "./fixture.mjs";

const repackingFolders = ["A/history", "B", "C", "D"];
const repackingScene = {
	folders: repackingFolders,
	notes: repackingFolders.flatMap((folder, index) =>
		Array.from({ length: [8, 4, 10, 6][index] }, (_, i) =>
			note(`${folder}/${i}.md`),
		),
	),
	links: [],
};
const longFolder =
	"A/Expedition planning and reference material for remote field teams working in the northern mountains";

const displaySettingsScene = {
	folders: ["A"],
	notes: [
		note("A/0.png"),
		{ ...note("A/1.md"), hasNoteProperties: true },
		note("A/2.md"),
	],
	links: [],
};
const displaySwitches = [
	".gg-image-previews-toggle",
	".gg-note-properties-toggle",
];

function center(element) {
	const box = element.getBoundingClientRect();
	return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}

function samePosition(a, b) {
	return Math.abs(a.x - b.x) < 0.6 && Math.abs(a.y - b.y) < 0.6;
}

function expectPinRefit(host, previous, message) {
	const stage = host.querySelector(".gg-stage");
	const automatic = stage.getAttribute("transform");
	host.querySelector(".gg-fit-pins").click();
	assert(
		automatic !== previous && stage.getAttribute("transform") === automatic,
		message,
	);
}

export async function runViewport({ check, checkGraph }) {
	let hideMenu;
	await checkGraph(
		"a captured pan never checks the old press point after release",
		async ({ host }) => {
			host.scrollIntoView({ block: "center" });
			const svg = host.querySelector(".gg-canvas");
			const box = host
				.querySelector(".gg-note-card")
				.getBoundingClientRect();
			const x = box.right + 30,
				y = (box.top + box.bottom) / 2;
			const end = x + (x - (box.left + box.right) / 2);
			const send = (type, clientX, buttons) =>
				svg.dispatchEvent(
					new PointerEvent(type, {
						bubbles: true,
						pointerType: "mouse",
						pointerId: 7,
						clientX,
						clientY: y,
						buttons,
					}),
				);
			let captured = false;
			svg.setPointerCapture = () => {
				captured = true;
			};
			svg.hasPointerCapture = () => captured;
			svg.releasePointerCapture = () => {
				captured = false;
			};
			send("pointerover", x, 0);
			send("pointerdown", x, 1);
			send("pointermove", end, 1);
			send("pointerup", end, 0);
			await new Promise(requestAnimationFrame);
			assert(
				document.elementFromPoint(x, y)?.closest(".gg-note") &&
					document.elementFromPoint(end, y) === svg,
				"pan fixture missed old position",
			);
			assert(
				!host.querySelector(".gg-note.is-active"),
				"pan revived a card at obsolete coordinates",
			);
		},
		isolatedNotes,
	);
	await checkGraph(
		"free pointer motion stops panning when the mouse button was released elsewhere",
		({ host }) => {
			const svg = host.querySelector(".gg-canvas"),
				stage = host.querySelector(".gg-stage");
			const send = (type, pointerId, buttons, clientX) =>
				svg.dispatchEvent(
					new PointerEvent(type, {
						bubbles: true,
						pointerId,
						buttons,
						clientX,
					}),
				);
			const capture = svg.setPointerCapture;
			svg.setPointerCapture = () => {};
			try {
				send("pointerdown", 12, 1, 100);
				send("pointerup", 13, 0, 100);
				assert(
					svg.classList.contains("is-dragging"),
					"a second pointer ended the pan",
				);
				const before = stage.getAttribute("transform");
				send("pointermove", 12, 0, 140);
				assert(
					stage.getAttribute("transform") === before &&
						!svg.classList.contains("is-dragging"),
					"motion without buttons moved camera",
				);
			} finally {
				svg.setPointerCapture = capture;
			}
		},
	);
	await checkGraph(
		"creating a file under a menu rechecks a stationary pointer after fitting",
		async ({ host, graph }) => {
			host.scrollIntoView({ block: "center" });
			const heading = host.querySelector(".gg-folder-label");
			const rect = host
				.querySelector('[data-note="Folder/N0.md"] .gg-note-card')
				.getBoundingClientRect();
			const point = {
				clientX: rect.left + 2,
				clientY: rect.top + rect.height / 2,
			};
			heading.dispatchEvent(
				new PointerEvent("pointerover", { bubbles: true }),
			);
			heading.dispatchEvent(
				new MouseEvent("contextmenu", {
					bubbles: true,
					cancelable: true,
					button: 2,
				}),
			);
			document.body.dispatchEvent(
				new PointerEvent("pointermove", { bubbles: true, ...point }),
			);
			hideMenu();
			assert(
				host.querySelector('[data-note="Folder/N0.md"].is-active'),
				"missing hover under menu",
			);
			const updating = graph.setData({
				...isolatedNotes,
				notes: [...isolatedNotes.notes, note("Folder/Znew.md")],
			});
			graph.captureCreationReveal()({
				kind: "file",
				path: "Folder/Znew.md",
			});
			await updating;
			await new Promise((resolve) => setTimeout(resolve, 1300));
			const hit = document
				.elementFromPoint(point.clientX, point.clientY)
				?.closest(".gg-note");
			assert(
				(host.querySelector(".gg-note.is-active") ?? null) ===
					(hit ?? null),
				"hover stayed on the previous card after creation",
			);
		},
		isolatedNotes,
		{
			contextMenu: (_, anchor) => {
				hideMenu = anchor.holdHover();
			},
		},
	);

	await checkGraph(
		"offscreen keyboard targets do not dim the viewport after panning or clearing pins",
		async ({ host }) => {
			const a = host.querySelector(
				'[data-note="Folder/N0.md"] .gg-note-link',
			);
			const b = host.querySelector(
				'[data-note="Folder/N11.md"] .gg-note-pin',
			);
			const svg = host.querySelector(".gg-canvas");
			const checkFocus = async () => {
				await new Promise(requestAnimationFrame);
				await finishHighlights(host);
				const bounds = svg.getBoundingClientRect(),
					box = a.getBoundingClientRect();
				assert(
					box.bottom < bounds.top || box.top > bounds.bottom,
					"expected offscreen card",
				);
				assert(
					document.activeElement === a &&
						!host.querySelector(".gg-note.is-active") &&
						noteOpacity(b.closest(".gg-note")) === 1,
					"offscreen focus dimmed notes or moved",
				);
			};
			a.focus({ focusVisible: true });
			for (let i = 0; i < 5; i++) {
				pressKey(a, "ArrowDown", { shiftKey: true });
			}
			await checkFocus();
			pressKey(a, "0", { code: "Digit0" });
			await new Promise(requestAnimationFrame);
			assert(
				a.closest(".is-active"),
				"returning to view lost keyboard highlight",
			);
			b.click();
			pressKey(a, "@", { code: "Digit2", shiftKey: true });
			pressKey(a, "Backspace", { shiftKey: true });
			await checkFocus();
		},
		isolatedNotes,
	);

	await checkGraph(
		"returning from a closing popout releases its temporary highlight",
		async ({ host, graph }) => {
			const frame = document.body.appendChild(
				document.createElement("iframe"),
			);
			frame.style.cssText = "width:1000px;height:680px";
			const parent = host.parentElement;
			try {
				frame.contentDocument.body.append(host);
				graph.resize();
				graph.captureCreationReveal()({
					kind: "file",
					path: "Folder/N0.md",
				});
				assert(
					host.querySelector(".gg-note.is-active"),
					"missing reveal",
				);
				parent.append(host);
				graph.resize();
				assert(
					!host.querySelector(".gg-note.is-active"),
					"popout left its reveal on the board",
				);
			} finally {
				parent.append(host);
				frame.remove();
			}
		},
		isolatedNotes,
	);

	await checkGraph(
		"a root deletion restores the original camera when the layout beats the confirmation",
		async ({ host, graph }) => {
			const camera = () =>
				host.querySelector(".gg-stage").getAttribute("transform");
			for (const id of ["A", "Empty"]) {
				host.querySelector(
					`[data-folder="${id}"] .gg-folder-pin`,
				).click();
			}
			host.querySelector(".gg-fit-pins").click();
			const before = camera();
			const reveal = graph.capturePanReveal();
			await graph.setSnapshot(
				normalizeGraphData({
					folders: ["Empty"],
					notes: [],
					links: [],
				}),
				undefined,
				[{ target: { kind: "folder", path: "A" } }],
			);
			assert(camera() !== before, "the remaining pin was not refitted");
			reveal([{ kind: "folder", path: "/" }]);
			assert(camera() === before, "late confirmation kept the pin refit");
		},
	);

	await checkGraph(
		"oversized groups show their destination or the first visible success in the root",
		async ({ host, graph }) => {
			host.style.cssText = "width:450px;height:340px";
			graph.resize();
			const svg = host.querySelector(".gg-canvas");
			for (let i = 0; i < 24; i++) {
				pressKey(svg, "+");
			}
			const stage = host.querySelector(".gg-stage");
			const scale = stage.getScreenCTM().a;
			const files = Array.from({ length: 15 }, (_, i) =>
				note(i + ".png"),
			);
			const group = [
				{ kind: "folder", path: "A" },
				{ kind: "file", path: "Z.png" },
			];
			const checkHeading = (path) => {
				const heading = host
					.querySelector(`[data-folder="${path}"] .gg-folder-label`)
					.getBoundingClientRect();
				const viewport = svg.getBoundingClientRect();
				assert(
					stage.getScreenCTM().a === scale &&
						host.querySelector(
							`[data-folder-frame="${path}"].is-pin-highlighted`,
						) &&
						heading.left >= viewport.left &&
						heading.left < viewport.right &&
						heading.top >= viewport.top &&
						heading.bottom <= viewport.bottom,
					"missing heading at the original zoom: " + path,
				);
			};
			await graph.setData({
				folders: ["A", "B"],
				notes: [...files, note("Z.png"), note("A/one.md")],
				links: [],
			});
			graph.capturePanReveal()(
				[{ kind: "file", path: "missing.bin" }, ...group],
				"/",
			);
			checkHeading("A");
			await graph.setData({
				folders: ["B/A"],
				notes: [
					...files.map(({ id }) => note("B/" + id)),
					note("B/Z.png"),
					note("B/A/one.md"),
				],
				links: [],
			});
			graph.capturePanReveal()(
				group.map((item) => ({ ...item, path: "B/" + item.path })),
				"B",
			);
			checkHeading("B");
		},
	);

	await checkGraph(
		"deleting a fitted branch pans to its now empty parent at the original zoom",
		async ({ host, graph }) => {
			host.querySelector(
				'[data-folder="A/history"] .gg-folder-pin',
			).click();
			host.querySelector('[data-folder="D"] .gg-folder-pin').click();
			host.querySelector(".gg-fit-pins").click();
			const stage = host.querySelector(".gg-stage");
			const scale = stage.getScreenCTM().a;
			const removed = { kind: "folder", path: "A/history" };
			const reveal = graph.capturePanReveal(() => {
				void graph.setSnapshot(
					normalizeGraphData({
						folders: ["A", "B", "C", "D"],
						notes: repackingScene.notes.filter(
							({ folder }) => folder !== removed.path,
						),
						links: [],
					}),
					undefined,
					[{ target: removed }],
				);
			});
			reveal([{ kind: "folder", path: "A" }]);
			await settle(host);
			const frame = host.querySelector('[data-folder-frame="A"]');
			const centerPoint = center(frame);
			const viewport = host
				.querySelector(".gg-canvas")
				.getBoundingClientRect();
			assert(
				stage.getScreenCTM().a === scale &&
					frame.classList.contains("is-pin-highlighted") &&
					Math.abs(
						centerPoint.x - viewport.left - viewport.width / 2,
					) <
						viewport.width / 8 &&
					Math.abs(
						centerPoint.y - viewport.top - viewport.height / 2,
					) <
						viewport.height / 8 &&
					host.querySelector('[data-folder="D"] .gg-folder-pin')
						.checked,
				"deleting a branch refitted pins or lost the empty parent",
			);
		},
		repackingScene,
	);

	await checkGraph(
		"deleting a root item keeps the camera in place without highlighting another folder",
		async ({ host, graph }) => {
			const stage = host.querySelector(".gg-stage");
			host.querySelector('[data-folder="B"] .gg-folder-pin').click();
			host.querySelector('[data-folder="D"] .gg-folder-pin').click();
			host.querySelector(".gg-fit-pins").click();
			const before = stage.getAttribute("transform");
			const reveal = graph.capturePanReveal(() => {
				void graph.setSnapshot(
					normalizeGraphData({
						folders: repackingScene.folders.filter(
							(path) => path !== "B",
						),
						notes: repackingScene.notes.filter(
							({ folder }) => folder !== "B",
						),
						links: [],
					}),
					undefined,
					[{ target: { kind: "folder", path: "B" } }],
				);
			});
			reveal([{ kind: "folder", path: "/" }]);
			await settle(host);
			assert(
				stage.getAttribute("transform") === before &&
					!host.querySelector(
						'[data-folder-frame="A"].is-pin-highlighted',
					),
				"root deletion moved the camera to an unrelated folder",
			);
		},
		repackingScene,
	);

	await checkGraph(
		"a moved branch stays in view at its final path after repacking",
		async ({ host, graph }) => {
			const origin = { kind: "folder", path: "A" };
			const path = "D/A 1";
			const stage = host.querySelector(".gg-stage");
			const before = stage.getAttribute("transform");
			const scale = stage.getScreenCTM().a;
			const reveal = graph.capturePanReveal(() => {
				void graph.setSnapshot(
					normalizeGraphData({
						folders: [path + "/history", "B", "C", "D/A"],
						notes: repackingScene.notes.map(({ id }) =>
							note(id.replace(/^A\//, path + "/")),
						),
						links: [],
					}),
					undefined,
					[{ target: origin, newPath: path }],
				);
			}, origin);
			reveal([{ kind: "folder", path }]);
			await settle(host);
			const frame = host.querySelector('[data-folder-frame="D/A 1"]');
			const bounds = frame.getBoundingClientRect();
			const viewport = host
				.querySelector(".gg-canvas")
				.getBoundingClientRect();
			assert(
				stage.getAttribute("transform") !== before &&
					stage.getScreenCTM().a === scale &&
					bounds.left >= viewport.left &&
					bounds.right <= viewport.right &&
					bounds.top >= viewport.top &&
					bounds.bottom <= viewport.bottom &&
					frame.classList.contains("is-pin-highlighted") &&
					!host
						.querySelector('[data-folder-frame="D/A"]')
						.classList.contains("is-pin-highlighted"),
				"camera lost the moved branch or highlighted its namesake",
			);
		},
		repackingScene,
	);

	await checkGraph(
		"a single drop fits the whole imported group and respects later manual navigation",
		async ({ host, graph }) => {
			const targets = [
				{ kind: "folder", path: "B" },
				{ kind: "file", path: "D/5.md" },
			];
			const svg = host.querySelector(".gg-canvas");
			const stage = host.querySelector(".gg-stage");
			host.querySelector('[aria-label="Уменьшить"]').click();
			const scale = stage.getScreenCTM().a;
			graph.capturePanReveal()(targets);
			assert(
				stage.getScreenCTM().a === scale,
				"group import changed zoom",
			);
			const viewport = svg.getBoundingClientRect();
			for (const selector of [
				'[data-folder-frame="B"].is-pin-highlighted',
				'[data-note="D/5.md"].is-active',
			]) {
				const box = host
					.querySelector(selector)
					.getBoundingClientRect();
				assert(
					box.left >= viewport.left &&
						box.right <= viewport.right &&
						box.top >= viewport.top &&
						box.bottom <= viewport.bottom,
					"only part of the drop was visible",
				);
			}
			const late = graph.capturePanReveal();
			pressKey(svg, "ArrowRight");
			const manual = stage.getAttribute("transform");
			late([{ kind: "folder", path: "C" }]);
			assert(
				stage.getAttribute("transform") === manual,
				"a late drop reversed a pan",
			);
		},
		repackingScene,
	);

	await checkGraph(
		"a drop inside fitted pins keeps the original zoom and exposes an oversized folder heading",
		async ({ host, graph }) => {
			host.querySelector('[data-folder="B"] .gg-folder-pin').click();
			host.querySelector(".gg-fit-pins").click();
			const stage = host.querySelector(".gg-stage");
			const scale = stage.getScreenCTM().a;
			const target = { kind: "folder", path: "B/C" };
			const reveal = graph.capturePanReveal(() => {
				void graph.setSnapshot(
					normalizeGraphData({
						folders: ["B/C"],
						notes: repackingScene.notes
							.filter(
								({ folder }) =>
									folder === "B" || folder === "C",
							)
							.map(({ id }) => note(id.replace(/^C\//, "B/C/"))),
						links: [],
					}),
					undefined,
					[
						{
							target: { kind: "folder", path: "C" },
							newPath: target.path,
						},
					],
				);
			});
			reveal([target]);
			await settle(host);
			const title = host
				.querySelector('[data-folder="B/C"] .gg-folder-label')
				.getBoundingClientRect();
			const viewport = host
				.querySelector(".gg-canvas")
				.getBoundingClientRect();
			const toolbar = host
				.querySelector(".gg-search-panel")
				.getBoundingClientRect();
			assert(
				stage.getScreenCTM().a === scale &&
					title.top >= toolbar.bottom &&
					title.bottom <= viewport.bottom &&
					title.left >= viewport.left &&
					title.right <= viewport.right &&
					host.querySelector('[data-folder="B"] .gg-folder-pin')
						.checked,
				"pin refit changed the drop zoom or obscured the moved folder heading",
			);
		},
		repackingScene,
	);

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
		"Fit frames the split file's immediate folder until there are explicit pins",
		async ({ host, graph }) => {
			const fit = host.querySelector(".gg-fit-pins");
			const clear = host.querySelector(".gg-clear-pins");
			const stage = host.querySelector(".gg-stage");
			const camera = () => stage.getAttribute("transform");
			const pin = (id) =>
				host.querySelector(`[data-folder="${id}"] .gg-folder-pin`);
			const whole = camera();
			graph.setSplitFile("A/history/2.md");
			assert(
				!fit.hidden && camera() === whole,
				"opening a file should offer Fit without moving the camera",
			);
			const folderLabel = fit.getAttribute("aria-label");
			fit.click();
			const folderCamera = camera();
			assert(
				folderCamera !== whole &&
					clear.getAttribute("aria-disabled") === "true" &&
					!host.querySelector(".is-pinned"),
				"fitting the open folder must not create pins",
			);
			pin("A/history").click();
			assert(
				fit.getAttribute("aria-label") !== folderLabel,
				"the button still describes the open folder",
			);
			fit.click();
			assert(
				camera() === folderCamera,
				"the split file fit missed its immediate folder frame",
			);
			clear.click();
			const far = host.querySelector('[data-note="C/0.md"] .gg-note-pin');
			far.click();
			fit.click();
			const pinCamera = camera();
			graph.setSplitFile();
			fit.click();
			assert(
				pinCamera !== folderCamera && camera() === pinCamera,
				"the split folder changed the pin bounds",
			);
			graph.setSplitFile("A/history/2.md");
			clear.click();
			assert(
				!fit.hidden &&
					fit.getAttribute("aria-label") === folderLabel &&
					camera() === pinCamera,
				"clearing pins should restore the folder action without an automatic fit",
			);
			const canvas = host.querySelector(".gg-canvas");
			canvas.focus();
			assert(
				pressKey(canvas, "@", { shiftKey: true, code: "Digit2" }) &&
					camera() === folderCamera,
				"Shift+2 and the folder button fitted different targets",
			);
			far.click();
			const fold = (path) =>
				host
					.querySelector(
						`[data-folder="${path}"] [data-display-mode="folded"]`,
					)
					.click();
			fold("C");
			await settle(host);
			assert(
				fit.hidden && clear.getAttribute("aria-disabled") === "false",
				"a hidden pin incorrectly allowed fitting the split folder",
			);
			clear.click();
			assert(
				!fit.hidden,
				"clearing a hidden pin should restore the folder action",
			);
			fold("A");
			await settle(host);
			assert(fit.hidden, "a hidden split card should not offer Fit");
			host.querySelector(
				'[data-folder="A"] [data-display-mode="full"]',
			).click();
			await settle(host);
			assert(!fit.hidden, "revealing the split card did not restore Fit");
			fit.focus();
			graph.setSplitFile();
			assert(
				fit.hidden &&
					document.activeElement === fit.previousElementSibling,
				"closing the last visible file should hide Fit and recover focus",
			);
		},
		repackingScene,
	);

	await checkGraph(
		"Fit waits for the current layout and uses the split file itself at the vault root",
		async ({ host, graph }) => {
			const fit = host.querySelector(".gg-fit-pins");
			const stage = host.querySelector(".gg-stage");
			const camera = () => stage.getAttribute("transform");
			graph.setSplitFile("Root.md");
			const pending = graph.setLayoutBalance(-100);
			fit.click();
			await pending;
			const fitted = camera();
			assert(
				!fit.hidden && stage.getScreenCTM().a <= 1,
				"a root file has no folder frame",
			);
			host.querySelector('[data-note="Root.md"] .gg-note-pin').click();
			fit.click();
			assert(
				camera() === fitted,
				"the root file fit did not use the updated card bounds",
			);
			host.querySelector(".gg-clear-pins").click();
			graph.setSplitFile("A/history/2.md");
			const update = graph.setData(repackingScene);
			fit.click();
			graph.setSplitFile("B/1.md");
			await update;
			assert(
				camera() === fitted,
				"a queued fit survived a change of folder",
			);
			fit.click();
			assert(
				camera() !== fitted,
				"the new folder could not be fitted after the tab switch",
			);
		},
		{
			...repackingScene,
			notes: [...repackingScene.notes, note("Root.md")],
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
		"layout actions on a fitted folder and its descendants reuse Fit pins",
		async ({ host }) => {
			const folder = host.querySelector('[data-folder="A"]');
			const child = host.querySelector('[data-folder="A/history"]');
			const pin = folder.querySelector(".gg-folder-pin");
			const toggle = child.querySelector(".gg-folder-grid-toggle");
			const density = child.querySelector(
				'[data-display-mode="compact"]',
			);
			const stage = host.querySelector(".gg-stage");
			const transform = () => stage.getAttribute("transform");
			pin.click();
			const originalScale = stage.getScreenCTM().a;
			toggle.click();
			await settle(host);
			assert(
				stage.getScreenCTM().a === originalScale,
				"a pin without Fit pins changed the zoom",
			);
			host.querySelector(".gg-fit-pins").click();
			for (const control of [toggle, density]) {
				const previous = transform();
				control.click();
				await settle(host);
				expectPinRefit(
					host,
					previous,
					"a descendant action did not refit the pinned parent",
				);
			}
			const fitted = transform();
			toggle.click();
			pressKey(host.querySelector(".gg-canvas"), "ArrowRight");
			const manual = transform();
			await settle(host);
			assert(
				manual !== fitted && transform() === manual,
				"a late fit overrode manual panning",
			);
			const manualScale = stage.getScreenCTM().a;
			child.querySelector('[data-display-mode="full"]').click();
			await settle(host);
			assert(
				stage.getScreenCTM().a === manualScale,
				"manual panning did not end repeat fitting",
			);
		},
		repackingScene,
	);

	await checkGraph(
		"creating inside a fitted folder refits the pins instead of zooming into the new file",
		async ({ host, graph }) => {
			host.querySelector('[data-folder="A"] .gg-folder-pin').click();
			host.querySelector(".gg-fit-pins").click();
			const stage = host.querySelector(".gg-stage");
			const previous = stage.getAttribute("transform");
			const target = { kind: "file", path: "A/history/new.md" };
			const reveal = graph.captureCreationReveal(undefined, {
				kind: "folder",
				path: "A/history",
			});
			const layout = graph.setData({
				...repackingScene,
				notes: [...repackingScene.notes, note(target.path)],
			});
			reveal(target);
			await layout;
			expectPinRefit(
				host,
				previous,
				"the camera fitted only the new note",
			);
			assert(
				host
					.querySelector('[data-note="A/history/new.md"]')
					.classList.contains("is-active"),
				"creation lost its temporary highlight",
			);
		},
		repackingScene,
	);

	await checkGraph(
		"duplicating a fitted folder reveals the sibling copy without pinning it",
		async ({ host, graph }) => {
			const pin = host.querySelector('[data-folder="A"] .gg-folder-pin');
			pin.click();
			host.querySelector(".gg-fit-pins").click();
			const reveal = graph.captureCreationReveal(undefined, {
				kind: "folder",
				path: "A",
			});
			const layout = graph.setData({
				folders: ["A", "A 1"],
				notes: [note("A/a.md"), note("A 1/a.md")],
				links: [],
			});
			reveal({ kind: "folder", path: "A 1" });
			await layout;
			const viewport = host
				.querySelector(".gg-canvas")
				.getBoundingClientRect();
			for (const path of ["A", "A 1"]) {
				const frame = host
					.querySelector(`[data-folder-frame="${path}"]`)
					.getBoundingClientRect();
				assert(
					frame.left >= viewport.left &&
						frame.right <= viewport.right &&
						frame.top >= viewport.top &&
						frame.bottom <= viewport.bottom,
					`${path} was outside the viewport after duplication`,
				);
			}
			const copy = host.querySelector('[data-folder="A 1"]');
			assert(
				copy.classList.contains("is-pin-highlighted") &&
					!copy.querySelector(".gg-folder-pin").checked &&
					pin.checked,
				"revealing the copy lost its highlight or changed explicit pins",
			);
		},
		{ folders: ["A"], notes: [note("A/a.md")], links: [] },
	);

	await checkGraph(
		"vault moves keep folder and file pins and deletion refits the remaining pins",
		async ({ host, graph }) => {
			const pinFolder = (path) =>
				host.querySelector(`[data-folder="${path}"] .gg-folder-pin`);
			const pinFile = (path) =>
				host.querySelector(`[data-note="${path}"] .gg-note-pin`);
			const stage = host.querySelector(".gg-stage");
			pinFolder("A").click();
			pinFile("A/history/0.md").click();
			pinFolder("B").click();
			host.querySelector(".gg-fit-pins").click();
			const previous = stage.getAttribute("transform");
			const movedPath = "D/Moved";
			const move = (path) =>
				path.startsWith("A/") ? movedPath + path.slice(1) : path;
			const moved = {
				folders: repackingScene.folders.map(move),
				notes: repackingScene.notes.map(({ id }) => note(move(id))),
				links: [],
			};
			await graph.setSnapshot(normalizeGraphData(moved), new Map(), [
				{ target: { kind: "folder", path: "A" }, newPath: movedPath },
			]);
			assert(
				!pinFolder("A") &&
					pinFolder(movedPath).checked &&
					pinFile(`${movedPath}/history/0.md`).checked &&
					pinFolder("B").checked,
				"moving a pinned folder lost its pin or a pinned descendant",
			);
			expectPinRefit(
				host,
				previous,
				"the vault move did not refit the pins",
			);
			const beforeDeletion = stage.getAttribute("transform");
			const remaining = {
				...moved,
				folders: moved.folders.filter(
					(path) => !path.startsWith(`${movedPath}/`),
				),
				notes: moved.notes.filter(
					({ id }) => !id.startsWith(`${movedPath}/`),
				),
			};
			await graph.setSnapshot(normalizeGraphData(remaining), new Map(), [
				{ target: { kind: "folder", path: movedPath } },
			]);
			assert(
				!pinFolder(movedPath) && pinFolder("B").checked,
				"deleting a folder lost another pin",
			);
			expectPinRefit(
				host,
				beforeDeletion,
				"deleting a fitted branch did not refit remaining pins",
			);
			const rename = (path) => path.replace(/^B(?=\/|$)/u, "Renamed");
			const saving = graph.setSnapshot(
				normalizeGraphData({
					...remaining,
					folders: remaining.folders.map(rename),
					notes: remaining.notes.map(({ id }) => note(rename(id))),
				}),
				new Map(),
				[{ target: { kind: "folder", path: "B" }, newPath: "Renamed" }],
			);
			host.querySelector(".gg-clear-pins").click();
			await saving;
			assert(
				!pinFolder("Renamed").checked &&
					host.querySelector(".gg-fit-pins").hidden,
				"a rename restored pins that were cleared while layout was running",
			);
		},
		repackingScene,
	);

	await checkGraph(
		"camera and pin shortcuts follow the buttons and wait for pending layout",
		async ({ host, graph }) => {
			const canvas = host.querySelector(".gg-canvas");
			const stage = host.querySelector(".gg-stage");
			const fit = host.querySelector(
				'[aria-label="Вписать граф в окно"]',
			);
			const fitPins = host.querySelector(".gg-fit-pins");
			const transform = () => stage.getAttribute("transform");
			const fitAll = { shiftKey: true, code: "Digit1" };
			const fitSelection = { shiftKey: true, code: "Digit2" };
			const clear = { shiftKey: true };
			canvas.focus();
			const whole = transform();
			for (const [key, modifiers] of [
				["!", fitAll],
				["0", { code: "Digit0" }],
			]) {
				pressKey(canvas, "+");
				assert(
					transform() !== whole,
					"the fixture needs a changed zoom",
				);
				assert(
					pressKey(canvas, key, modifiers) && transform() === whole,
					"the fit shortcut did not restore the full view",
				);
			}
			assert(
				!pressKey(canvas, "@", fitSelection) &&
					!pressKey(canvas, "Backspace", clear),
				"pin shortcuts consumed keys without available pins",
			);

			host.querySelector('[data-folder="A"] .gg-folder-pin').click();
			fit.focus();
			const pending = graph.setLayoutBalance(-100);
			assert(
				canvas.getAttribute("aria-busy") === "true",
				"the fixture needs a pending layout",
			);
			// A shifted Digit2 can produce a different character on another layout.
			assert(
				pressKey(fit, '"', fitSelection),
				"the focused toolbar did not accept Fit pins",
			);
			await pending;
			const fitted = transform();
			fitPins.click();
			assert(
				fitted !== whole && transform() === fitted,
				"the shortcut fitted an obsolete layout",
			);

			const note = host.querySelector(
				'[data-note="A/history/0.md"] .gg-note-link',
			);
			note.focus();
			assert(
				pressKey(note, "Backspace", clear) && fitPins.hidden,
				"the clear shortcut did not remove the pins from a focused card",
			);
			host.querySelector('[data-folder="A"] .gg-folder-pin').click();
			fitPins.focus();
			const beforeClear = transform();
			assert(
				pressKey(fitPins, "Backspace", clear) &&
					fitPins.hidden &&
					document.activeElement === fit &&
					transform() === beforeClear,
				"clearing pins moved the camera or lost focus when Fit pins disappeared",
			);
		},
		repackingScene,
	);

	await checkGraph(
		"graph shortcuts leave search, sliders and popover menus in control",
		async ({ host }) => {
			const search = host.querySelector(".gg-search");
			const stage = host.querySelector(".gg-stage");
			host.querySelector(".gg-folder-pin").click();
			const before = stage.getAttribute("transform");
			const fitAll = { shiftKey: true, code: "Digit1" };
			const fitSelection = { shiftKey: true, code: "Digit2" };
			const clear = { shiftKey: true };
			search.focus();
			search.value = "draft";
			assert(
				!pressKey(search, "!", fitAll) &&
					!pressKey(search, "Backspace", clear),
				"a graph shortcut intercepted the search field",
			);
			host.querySelector(".gg-settings-toggle").click();
			const slider = host.querySelector(".gg-layout-balance");
			slider.closest("details").open = true;
			slider.focus();
			assert(
				!pressKey(slider, "@", fitSelection) &&
					!pressKey(slider, "Backspace", clear),
				"a graph shortcut intercepted a settings slider",
			);
			const sort = host.querySelector(".gg-file-sort-toggle");
			sort.click();
			assert(
				host
					.querySelector(".gg-file-sort-menu")
					.matches(":popover-open") &&
					!pressKey(document.activeElement, "Backspace", clear) &&
					!pressKey(sort, "@", fitSelection),
				"a graph shortcut intercepted the open sort menu",
			);
			assert(
				search.value === "draft" &&
					!host.querySelector(".gg-fit-pins").hidden &&
					stage.getAttribute("transform") === before,
				"ignored shortcuts changed the query, pins or camera",
			);
		},
	);

	await checkGraph(
		"Fit pins dismisses settings and uses the canvas in a narrow tall pane",
		({ host }) => {
			host.style.cssText = "width:300px;height:1400px";
			host.querySelector(".gg-note-pin").click();
			const fit = host.querySelector(".gg-fit-pins");
			const panel = host.querySelector(".gg-settings-panel");
			const stage = host.querySelector(".gg-stage");
			fit.click();
			const expected = stage.getAttribute("transform");
			host.querySelector(".gg-settings-toggle").click();
			fit.click();
			assert(
				panel.hidden,
				"the outside Fit pins click left settings open",
			);
			assert(
				stage.getAttribute("transform") === expected,
				"the fit was calculated while the settings panel took up space",
			);
		},
		{ folders: [], notes: [note("A.md")], links: [] },
	);

	await checkGraph(
		"folder grid and list keep the same button under the pointer across repacking",
		async ({ host }) => {
			const folder = host.querySelector('[data-folder="A/history"]');
			const button = folder.querySelector(".gg-folder-grid-toggle");
			const stage = host.querySelector(".gg-stage");
			const world = folder.getAttribute("transform");
			const zoom = stage.getScreenCTM().a;
			const original = center(button);
			for (const grid of [true, false]) {
				button.click();
				await settle(host);
				assert(
					button.getAttribute("aria-pressed") === String(grid) &&
						(folder.getAttribute("transform") !== world) === grid,
					"the fixture must repack when switching to and from grid",
				);
				assert(
					samePosition(center(button), original) &&
						stage.getScreenCTM().a === zoom,
					"switching views moved the initiating control",
				);
			}
		},
		repackingScene,
	);

	await checkGraph(
		"a folded grid folder wraps its longer title without moving the first line",
		async ({ host }) => {
			const folder = host.querySelector(`[data-folder="${longFolder}"]`);
			const view = folder.querySelector(".gg-folder-grid-toggle");
			const properties = folder.querySelector(
				".gg-folder-properties-toggle",
			);
			const group = folder.querySelector(".gg-folder-display");
			const label = folder.querySelector(".gg-folder-label");
			const stage = host.querySelector(".gg-stage");
			const full = group.querySelector('[data-display-mode="full"]');
			const hide = group.querySelector('[data-display-mode="folded"]');
			view.click();
			await settle(host);

			const zoom = stage.getScreenCTM().a;
			const alignedControls = () => {
				const button = view.getBoundingClientRect();
				const panel = group.getBoundingClientRect();
				return (
					Math.abs(button.top - panel.top) < 0.1 &&
					Math.abs(button.bottom - panel.bottom) < 0.1 &&
					button.width <= button.height * 1.05
				);
			};
			const position = () => {
				const range = document.createRange();
				range.setStart(label.firstChild, 0);
				range.setEnd(label.firstChild, 1);
				const { left, top } = range.getBoundingClientRect();
				return { x: left, y: top };
			};
			const title = position();
			const width = label.getBoundingClientRect().width;
			assert(
				group.children.length === 3 &&
					group.getAttribute("role") === "group" &&
					alignedControls() &&
					getComputedStyle(group).backgroundColor ===
						getComputedStyle(view).backgroundColor &&
					getComputedStyle(group).boxShadow !== "none" &&
					Math.abs(
						(properties.getBoundingClientRect().left -
							view.getBoundingClientRect().right) /
							zoom -
							3,
					) < 0.1 &&
					Math.abs(
						(group.getBoundingClientRect().left -
							properties.getBoundingClientRect().right) /
							zoom -
							3,
					) < 0.1,
				"the three states must share a distinct surface next to the view switch",
			);
			hide.click();
			await settle(host);
			assert(
				hide.getAttribute("aria-pressed") === "true" &&
					alignedControls() &&
					width > label.getBoundingClientRect().width &&
					!label.querySelector("svg") &&
					samePosition(position(), title) &&
					stage.getScreenCTM().a === zoom,
				"the folded title shifted, gained an icon, or changed zoom",
			);
			assert(
				label.clientHeight ===
					2 * parseFloat(getComputedStyle(label).lineHeight) &&
					label.scrollHeight > label.clientHeight &&
					label.title === longFolder &&
					Math.abs(
						(properties.getBoundingClientRect().top -
							label.getBoundingClientRect().bottom) /
							zoom -
							9,
					) < 0.1 &&
					Math.abs(
						(properties.getBoundingClientRect().top -
							host
								.querySelector(
									'[data-folder-frame="' + longFolder + '"]',
								)
								.getBoundingClientRect().top) /
							zoom -
							53,
					) < 0.1,
				"the title should use two lines and keep the full path in its tooltip",
			);

			full.click();
			await settle(host);
			assert(
				full.getAttribute("aria-pressed") === "true" &&
					samePosition(position(), title) &&
					stage.getScreenCTM().a === zoom,
				"reopening moved the folder title or changed zoom",
			);
		},
		{
			...repackingScene,
			folders: repackingScene.folders.map((path) =>
				path.replace("A/history", longFolder),
			),
			notes: repackingScene.notes.map(({ id }) =>
				note(id.replace("A/history", longFolder)),
			),
		},
	);

	let folderMenuAnchor;
	await checkGraph(
		"a keyboard-activated folder button remains visible when its header outgrows the pane",
		async ({ host }) => {
			host.style.cssText = "width:300px;height:340px";
			host.scrollIntoView({ block: "center" });
			const folder = host.querySelector('[data-folder="A/history"]');
			const button = folder.querySelector(".gg-folder-grid-toggle");
			const heading = button.closest(".gg-folder-header");
			const stage = host.querySelector(".gg-stage");
			const canvas = host.querySelector(".gg-canvas");
			canvas.dispatchEvent(
				new WheelEvent("wheel", { deltaY: -2000, cancelable: true }),
			);
			const zoom = stage.getScreenCTM().a;
			const controls = heading.querySelectorAll("button");
			assert(
				controls.length === 5,
				"expected grid, properties and three folder display options",
			);
			for (const control of controls) {
				control.focus({ preventScroll: true, focusVisible: true });
				const rect = control.getBoundingClientRect();
				const bounds = canvas.getBoundingClientRect();
				const point = center(control);
				assert(
					document.activeElement === control &&
						rect.left >= bounds.left &&
						rect.right <= bounds.right &&
						rect.top >= bounds.top &&
						rect.bottom <= bounds.bottom &&
						control.contains(
							document.elementFromPoint(point.x, point.y),
						),
					"focused control was hidden before activation: " +
						control.title,
				);
				assert(
					pressKey(control, "F10", { shiftKey: true }) &&
						stage.getScreenCTM().a === zoom &&
						samePosition(folderMenuAnchor, point),
					"context menu missed the focused folder control",
				);
			}
			button.focus({ preventScroll: true, focusVisible: true });
			assert(
				button.matches(":focus-visible"),
				"the fixture needs visible keyboard focus",
			);
			button.click();
			await settle(host);
			const view = canvas.getBoundingClientRect();
			const box = button.getBoundingClientRect();
			const point = center(button);
			assert(
				heading.getBoundingClientRect().width > view.width &&
					button.getAttribute("aria-pressed") === "true",
				"the grid heading must span more than the viewport",
			);
			assert(
				box.left >= view.left &&
					box.right <= view.right &&
					box.top >= view.top &&
					box.bottom <= view.bottom &&
					button.contains(
						document.elementFromPoint(point.x, point.y),
					),
				"the initiating button was clipped or covered",
			);
			assert(
				document.activeElement === button &&
					stage.getScreenCTM().a === zoom,
				"switching views changed keyboard focus or scale",
			);
		},
		repackingScene,
		{
			contextMenu: (_target, anchor) => {
				folderMenuAnchor = anchor;
			},
		},
	);

	await checkGraph(
		"global layout controls follow the card that had keyboard focus",
		async ({ host }) => {
			const target = host.querySelector('[data-note="A/history/3.md"]');
			const link = target.querySelector(".gg-note-link");
			const card = target.querySelector(".gg-note-card");
			const grid = host.querySelector(".gg-grid-toggle");
			const density = host.querySelector(
				'.gg-density-panel [data-display-mode="compact"]',
			);
			const sort = host.querySelector(".gg-file-sort-toggle");
			const stage = host.querySelector(".gg-stage");
			link.focus();
			assert(
				link.matches(":focus-visible"),
				"the fixture needs visible keyboard focus",
			);
			const original = center(card);
			const zoom = stage.getScreenCTM().a;
			for (const control of [grid, density, sort]) {
				const world = target.getAttribute("transform");
				control.focus();
				control.click();
				if (control === sort) {
					host.querySelectorAll(".gg-file-sort-item")[1].click();
				}
				await settle(host);
				assert(
					target.getAttribute("transform") !== world,
					"the command must move the card in graph coordinates",
				);
				assert(
					samePosition(center(card), original),
					"the panel lost the card",
				);
				assert(
					stage.getScreenCTM().a === zoom &&
						document.activeElement === control,
					"anchoring the card changed zoom or moved focus away from the toolbar",
				);
			}
			host.querySelector(".gg-settings-toggle").click();
			const slider = host.querySelector(".gg-layout-balance");
			slider.closest("details").open = true;
			slider.value = "-100";
			slider.dispatchEvent(new Event("input"));
			slider.dispatchEvent(new Event("change"));
			await settle(host);
			const fitted = stage.getAttribute("transform");
			host.querySelector('[aria-label="Вписать граф в окно"]').click();
			assert(
				stage.getAttribute("transform") === fitted &&
					!samePosition(center(card), original),
				"the slider must fit the whole graph after a keyboard handoff",
			);
		},
		repackingScene,
	);

	await checkGraph(
		"display changes keep the focused card visible beside the open settings panel",
		async ({ host }) => {
			const note = host.querySelector('[data-note="A/2.md"]');
			const card = note.querySelector(".gg-note-card");
			note.querySelector(".gg-note-link").focus();
			const original = center(card);
			host.querySelector(".gg-settings-toggle").click();
			const panel = host.querySelector(".gg-settings-panel");
			for (const selector of displaySwitches) {
				const toggle = panel.querySelector(selector);
				toggle.closest("details").open = true;
				toggle.focus();
				for (const enabled of [false, true]) {
					const world = note.getAttribute("transform");
					toggle.click();
					await settle(host);
					assert(
						toggle.getAttribute("aria-checked") ===
							String(enabled) &&
							note.getAttribute("transform") !== world,
						"a display switch must move the card in graph coordinates",
					);
					const point = center(card);
					assert(
						samePosition(point, original) &&
							note.contains(
								document.elementFromPoint(point.x, point.y),
							) &&
							!panel.hidden &&
							document.activeElement === toggle,
						"the display change moved or covered the card, or dismissed the settings panel",
					);
				}
			}
		},
		displaySettingsScene,
	);

	await checkGraph(
		"display switches refit pins without requiring keyboard focus on a graph entity",
		async ({ host }) => {
			const stage = host.querySelector(".gg-stage");
			const canvas = host.querySelector(".gg-canvas");
			const folder = host.querySelector('[data-folder="A"]');
			const pin = folder.querySelector(".gg-folder-pin");
			const pinBox = pin.closest("foreignObject");
			const frame = host.querySelector('[data-folder-frame="A"]');
			const fit = host.querySelector(".gg-fit-pins");
			pin.click();
			fit.focus();
			fit.click();
			host.querySelector(".gg-settings-toggle").click();
			const panel = host.querySelector(".gg-settings-panel");
			for (const selector of displaySwitches) {
				const toggle = panel.querySelector(selector);
				toggle.closest("details").open = true;
				toggle.focus();
				for (const enabled of [false, true]) {
					const previous = stage.getAttribute("transform");
					toggle.click();
					await settle(host);
					const box = frame.getBoundingClientRect();
					const pinBounds = pinBox.getBoundingClientRect();
					const view = canvas.getBoundingClientRect();
					const left = Math.min(box.left, pinBounds.left);
					const top = Math.min(box.top, pinBounds.top);
					const safeTop = host
						.querySelector(".gg-search-panel")
						.getBoundingClientRect().bottom;
					const right = panel.getBoundingClientRect().left;
					assert(
						toggle.getAttribute("aria-checked") ===
							String(enabled) &&
							stage.getAttribute("transform") !== previous &&
							Math.abs(left + box.right - view.left - right) <
								1 &&
							Math.abs(top + box.bottom - safeTop - view.bottom) <
								1,
						"the display switch did not refit the pinned folder beside the panel",
					);
					assert(
						!panel.hidden && document.activeElement === toggle,
						"refitting pins moved focus or closed the settings panel",
					);
				}
			}
			panel.querySelector(displaySwitches[0]).click();
			pressKey(canvas, "ArrowRight");
			const manual = stage.getAttribute("transform");
			await settle(host);
			assert(
				stage.getAttribute("transform") === manual,
				"a late display change overrode manual panning",
			);
		},
		displaySettingsScene,
	);

	await checkGraph(
		"late property recovery refits pins until the user moves the camera",
		async ({ host, graph }) => {
			const path = "A/Plan.md";
			const cards = (hasNoteProperties) =>
				normalizeGraphData({
					folders: ["A"],
					notes: [{ ...note(path), hasNoteProperties }],
					links: [],
				});
			const toggle = host.querySelector(".gg-properties-button");
			const camera = () =>
				host.querySelector(".gg-stage").getAttribute("transform");
			const recover = () =>
				graph.setSnapshot(
					cards(true),
					new Map([[path, { deadline: "2027-01-02", tags: [] }]]),
					[],
					true,
				);
			toggle.click();
			await graph.setSnapshot(cards(false));
			host.querySelector('[data-folder="A"] .gg-folder-pin').click();
			host.querySelector(".gg-fit-pins").click();
			toggle.click();
			await settle(host);
			const before = camera();
			await recover();
			expectPinRefit(
				host,
				before,
				"the folder was fitted before its deadline loaded",
			);
			toggle.click();
			await settle(host);
			await graph.setSnapshot(cards(false));
			toggle.click();
			await settle(host);
			const fitted = camera();
			pressKey(host.querySelector(".gg-canvas"), "ArrowRight");
			const manual = camera();
			await recover();
			assert(
				manual !== fitted && camera() === manual,
				"the recovered deadline overrode manual panning",
			);
		},
		null,
	);

	await checkGraph(
		"display changes keep pin fitting active after a keyboard handoff from an unpinned card",
		async ({ host }) => {
			const stage = host.querySelector(".gg-stage");
			const transform = () => stage.getAttribute("transform");
			host.querySelector('[data-folder="A"] .gg-folder-pin').click();
			host.querySelector('[data-note="Z.md"] .gg-note-pin').click();
			const fit = host.querySelector(".gg-fit-pins");
			fit.focus();
			fit.click();
			const previous = transform();
			const link = host.querySelector(
				'[data-note="Root.md"] .gg-note-link',
			);
			link.focus();
			assert(
				link.matches(":focus-visible") && transform() === previous,
				"the unpinned card needs keyboard focus without moving the fitted camera",
			);
			const settings = host.querySelector(".gg-settings-toggle");
			settings.focus();
			settings.click();
			const toggle = host.querySelector(displaySwitches[0]);
			toggle.closest("details").open = true;
			toggle.focus();
			toggle.click();
			await settle(host);
			const automatic = transform();
			assert(
				automatic !== previous &&
					pressKey(toggle, "@", { shiftKey: true, code: "Digit2" }) &&
					transform() === automatic,
				"the focused card overrode the pin fit",
			);
			assert(
				document.activeElement === toggle &&
					!host.querySelector(".gg-settings-panel").hidden,
				"refitting pins moved focus or closed the settings panel",
			);
		},
		{
			...displaySettingsScene,
			notes: [
				...displaySettingsScene.notes,
				note("Root.md"),
				note("Z.md"),
			],
		},
	);

	let persistGrid;
	let pendingSave;
	await checkGraph(
		"a saved global change anchors only the graph that requested it",
		async ({ host, graph }) => {
			await withGraph(async ({ host: peer, graph: otherGraph }) => {
				const settings = { layoutBalance: 0, blockSpacing: 112 };
				const stage = peer.querySelector(".gg-stage");
				const peerCamera = stage.getAttribute("transform");
				const card = host.querySelector('[data-note="A/history/3.md"]');
				const frame = card.querySelector(".gg-note-card");
				card.querySelector(".gg-note-link").focus();
				const original = center(frame);
				const grid = host.querySelector(".gg-grid-toggle");
				grid.focus();
				const save = Promise.withResolvers();
				persistGrid = async (enabled) => {
					await save.promise;
					const options = {
						grid: { enabled, rootCollapsed: false, exceptions: [] },
					};
					await Promise.all(
						[graph, otherGraph].map((view) =>
							view.applyLayoutState(
								settings,
								settings,
								"idle",
								options,
							),
						),
					);
				};
				grid.click();
				assert(
					pendingSave &&
						grid.getAttribute("aria-pressed") === "false",
					"unsaved grid mode was shown",
				);
				save.resolve();
				await pendingSave;
				assert(
					samePosition(center(frame), original) &&
						peer
							.querySelector(".gg-grid-toggle")
							.getAttribute("aria-pressed") === "true" &&
						stage.getAttribute("transform") === peerCamera,
					"the saved layout failed to anchor locally or moved the peer camera",
				);
			}, repackingScene);
		},
		repackingScene,
		{ setGridMode: (enabled) => (pendingSave = persistGrid(enabled)) },
	);

	await checkGraph(
		"a global layout change without a keyboard handoff leaves the camera in place",
		async ({ host }) => {
			const folder = host.querySelector('[data-folder="A/history"]');
			const stage = host.querySelector(".gg-stage");
			const grid = host.querySelector(".gg-grid-toggle");
			const camera = stage.getAttribute("transform");
			const world = folder.getAttribute("transform");
			const pointer = center(folder.querySelector(".gg-folder-label"));
			folder.querySelector(".gg-folder-label").dispatchEvent(
				new PointerEvent("pointerover", {
					bubbles: true,
					clientX: pointer.x,
					clientY: pointer.y,
				}),
			);
			grid.focus();
			grid.click();
			await settle(host);
			assert(
				folder.getAttribute("transform") !== world,
				"the global toggle must repack",
			);
			assert(
				stage.getAttribute("transform") === camera,
				"a hover was used as the camera target",
			);
		},
		repackingScene,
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
			const compact = folder.querySelector(
				'[data-display-mode="compact"]',
			);
			const full = folder.querySelector('[data-display-mode="full"]');
			const stage = host.querySelector(".gg-stage");
			const canvas = host.querySelector(".gg-canvas");
			canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "+" }));
			const position = () => compact.getBoundingClientRect();
			const original = position();
			const world = folder.getAttribute("transform");
			const zoom = stage.getScreenCTM().a;
			for (const button of [compact, full]) {
				const expanded = button === full;
				button.click();
				await settle(host);
				assert(
					button.getAttribute("aria-pressed") === "true",
					"folder mode was not selected",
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
			compact.click();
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
			full.click();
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
			compact.click();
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
			host.style.cssText = "width:220px;height:48px";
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
