import { assert, fixture, note, pressKey, settle } from "./fixture.mjs";

function point(element, x = 0.5, y = 0.5) {
	const box = element.getBoundingClientRect();
	return {
		clientX: box.left + box.width * x,
		clientY: box.top + box.height * y,
	};
}

function hit(svg, { clientX, clientY }) {
	const target = document.elementFromPoint(clientX, clientY);
	assert(svg.contains(target), "drop point is outside the graph");
	return target;
}

/** Reproduce the browser's event targets before and after pointer capture. */
function pointer(svg, type, coordinates, shiftKey = true) {
	const target = type === "pointerdown" ? hit(svg, coordinates) : svg;
	target.dispatchEvent(
		new PointerEvent(type, {
			bubbles: true,
			cancelable: true,
			pointerId: 7,
			pointerType: "mouse",
			isPrimary: true,
			buttons: type === "pointerup" ? 0 : 1,
			shiftKey,
			...coordinates,
		}),
	);
}

async function waitFor(condition, message) {
	const deadline = performance.now() + 3000;
	while (!condition()) {
		assert(performance.now() < deadline, message);
		await new Promise(requestAnimationFrame);
	}
}

export async function runFileDrop({ checkGraph }) {
	function checkDrop(name, run) {
		const imported = [];
		const moved = [];
		const transfer = new DataTransfer();
		transfer.items.add(new File(["example"], "new.md"));
		return checkGraph(
			name,
			async ({ host, graph, opened }) => {
				host.scrollIntoView({ block: "center" });
				const svg = host.querySelector(".gg-canvas");
				const drag = (type, coordinates, dataTransfer = transfer) =>
					!hit(svg, coordinates).dispatchEvent(
						new DragEvent(type, {
							bubbles: true,
							cancelable: true,
							dataTransfer,
							...coordinates,
						}),
					);
				await run({
					host,
					graph,
					opened,
					svg,
					drag,
					imported,
					moved,
					label: (path) =>
						host.querySelector(
							`[data-folder="${path}"] .gg-folder-label`,
						),
					card: (path) =>
						host.querySelector(
							`[data-note="${path}"] .gg-note-card`,
						),
				});
			},
			fixture,
			{
				imageResource: () =>
					document.createElement("canvas").toDataURL(),
				importFiles(files, destination) {
					assert(
						files === transfer,
						"drop lost its original file transfer",
					);
					imported.push(destination);
				},
				beginMove({ roots }) {
					return (destination) => {
						for (const { kind, path } of roots) {
							moved.push(`${kind}:${path}>${destination}`);
						}
					};
				},
			},
		);
	}

	await checkDrop(
		"adoption cancels the previous document's file drag",
		({ host, svg, card, drag, graph }) => {
			const frame = document.body.appendChild(
				document.createElement("iframe"),
			);
			const parent = host.parentElement;
			try {
				drag("dragenter", point(card("A/one.md")));
				assert(
					svg.classList.contains("is-transferring"),
					"drag did not start",
				);
				frame.contentDocument.body.append(host);
				graph.resize();
				assert(
					!host.querySelector(".is-hover-held,.is-transferring"),
					"old window kept the drag",
				);
			} finally {
				parent.append(host);
				frame.remove();
			}
		},
	);
	await checkDrop(
		"a cancelled transfer cannot restore its previous pointer coordinates",
		({ host, svg, card, drag, moved }) => {
			const a = point(card("A/one.md")),
				b = point(card("A/B/two.md")),
				blank = point(svg, 0.01, 0.6);
			for (const type of [
				"pointerup",
				"pointermove",
				"pointercancel",
				"lostpointercapture",
			]) {
				pointer(svg, "pointerdown", a);
				pointer(svg, "pointermove", b);
				pointer(svg, type, blank, type !== "pointermove");
				assert(
					!host.querySelector(
						".gg-note.is-active,.is-hover-held,.is-transferring",
					) && !moved.length,
					"stale transfer after " + type,
				);
			}
			drag("dragenter", a);
			pointer(svg, "pointerdown", a, false);
			assert(
				!host.querySelector(".is-hover-held,.is-transferring"),
				"external drag blocked a fresh click",
			);
		},
	);
	await checkDrop(
		"external files target the folder or root through every part of a card",
		async ({ host, svg, drag, imported, label, card, graph, opened }) => {
			const path = "A/B/two.md";
			await graph.setData(
				{
					...fixture,
					notes: [
						note("root.md"),
						{ ...note(path), hasNoteProperties: true },
						note("A/B/picture.png"),
					],
					links: [],
				},
				new Map([[path, { status: "Open", tags: [] }]]),
			);
			pressKey(svg, "0");
			const root = point(svg, 0.004, 0.5);
			const text = new DataTransfer();
			text.setData("text/plain", "new.md");
			assert(!drag("dragover", root, text), "graph claimed a text drag");
			assert(
				drag("dragover", root) &&
					svg.classList.contains("is-drop-root"),
				"free canvas did not accept a file",
			);
			drag("drop", root);
			const frame = host.querySelector('[data-folder-frame="A/B"]');
			const inset = point(frame, 0.99);
			assert(
				hit(svg, inset) === frame,
				"fixture missed the nested frame",
			);
			drag("dragover", inset);
			const icon = host.querySelector(".gg-drop-icon");
			const iconBox = icon.getBoundingClientRect();
			assert(
				iconBox.width > 0 &&
					iconBox.width < 32 &&
					Math.abs(iconBox.left - inset.clientX) < 40 &&
					Math.abs(iconBox.top - inset.clientY) < 48 &&
					!icon
						.closest(".gg-drop-hint")
						.contains(
							document.elementFromPoint(
								iconBox.left + 5,
								iconBox.top + 5,
							),
						),
				"the file icon was missing, far from the pointer or intercepted the drag",
			);
			assert(
				frame.classList.contains("is-drop-target"),
				"nested folder was not highlighted",
			);
			drag("drop", inset);
			assert(
				!icon.getClientRects().length,
				"file icon remained after a drop",
			);
			assert(imported.join() === "/,A/B", "wrong canvas or frame target");
			const dropOnCard = (element, expected = "A/B") => {
				const count = imported.length;
				drag("dragover", point(label("Empty")));
				const target = point(element);
				drag("dragover", target);
				assert(
					expected === "/"
						? svg.classList.contains("is-drop-root")
						: frame.classList.contains("is-drop-target"),
					"card did not highlight its container",
				);
				drag("drop", target);
				assert(
					imported.length === count + 1 &&
						imported.at(-1) === expected,
					"card did not import into its own folder",
				);
			};
			const reject = (element) => {
				const count = imported.length;
				drag("dragover", point(label("Empty")));
				const target = point(element);
				drag("dragover", target);
				assert(
					icon.getClientRects().length &&
						!host.querySelector(".gg-drop-path").textContent,
					"blocked drop lost its icon or advertised a stale path",
				);
				assert(
					!host.querySelector(".is-drop-target, .is-drop-root"),
					"blocked target kept a valid highlight",
				);
				drag("drop", target);
				assert(
					imported.length === count,
					"blocked target imported into a previous folder or root",
				);
			};
			dropOnCard(card("root.md"), "/");
			dropOnCard(
				host.querySelector(
					'[data-note="A/B/two.md"] .gg-property-title',
				),
			);
			dropOnCard(host.querySelector(".gg-note-property-status"));
			dropOnCard(host.querySelector(".gg-image-preview"));
			const pin = host.querySelector(
				'[data-note="A/B/two.md"] .gg-note-pin',
			);
			pin.click();
			dropOnCard(pin);
			const grid = host.querySelector(
				'[data-folder="A/B"] .gg-folder-grid-toggle',
			);
			reject(grid);
			grid.click();
			await settle(host);
			// Grid mode can push the sibling drop target beyond the current viewport.
			pressKey(svg, "0");
			dropOnCard(card(path));
			dropOnCard(host.querySelector(".gg-image-preview"));
			assert(
				opened.path === "" && pin.checked,
				"drop triggered a card action",
			);
			const heading = point(label("Empty"));
			drag("dragover", heading);
			drag("drop", heading);
			assert(
				imported.at(-1) === "Empty",
				"empty folder did not accept the next drop",
			);
		},
	);

	await checkDrop(
		"external drag restores hover at the last card and clears it on leave",
		async ({ host, drag, card }) => {
			const first = point(card("A/one.md"));
			const second = point(card("A/B/two.md"));
			const active = (path) =>
				host.querySelector(`[data-note="${path}"].is-active`);
			drag("dragover", first);
			drag("dragover", second);
			drag("drop", second);
			assert(
				active("A/B/two.md"),
				"drop restored hover at the drag origin",
			);
			drag("dragover", first);
			drag("dragover", second);
			drag("dragleave", second);
			assert(
				!active("A/one.md") && !active("A/B/two.md"),
				"leaving restored a stale hover",
			);
		},
	);

	await checkDrop(
		"the hint follows the painted target under a stationary pointer",
		async ({ host, svg, label, card, moved }) => {
			const at = point(label("Empty"));
			pointer(svg, "pointerdown", point(card("A/one.md")));
			pointer(svg, "pointermove", at);
			assert(
				host.querySelector(
					'[data-folder-frame="Empty"].is-drop-target',
				),
				"missing initial destination",
			);
			for (let i = 0; i < 8; i++) {
				pressKey(svg, "ArrowRight", { shiftKey: true });
			}
			await Promise.resolve();
			assert(
				hit(svg, at) === svg && svg.classList.contains("is-drop-root"),
				"pan left a stale target",
			);
			pointer(svg, "pointerup", at);
			assert(
				moved.join() === "file:A/one.md>/",
				"the refreshed target was rejected",
			);
		},
	);

	await checkDrop(
		"a new layout updates the external destination before the next dragover",
		async ({ host, graph, label, drag, imported }) => {
			const at = point(label("Empty"));
			drag("dragover", at);
			await graph.setData({ ...fixture, folders: ["A/B", "Inbox"] });
			assert(
				host.querySelector(
					'[data-folder-frame="Inbox"].is-drop-target',
				),
				"the updated frame did not receive the highlight",
			);
			drag("drop", at);
			assert(imported.join() === "Inbox", "the drop kept the old folder");
		},
	);

	await checkDrop(
		"a trailing drag click cannot dismiss a panel, even after Escape",
		async ({ host, graph, svg, label, card }) => {
			graph.setReleaseNotes(
				{
					version: "1.6.0",
					language: "en",
					sections: [{ title: "Cards", points: ["Update"] }],
				},
				true,
			);
			const panel = host.querySelector(".gg-release-notes");
			const source = point(card("A/one.md"));
			const at = point(label("A/B"));
			for (const cancel of [true, false]) {
				pointer(svg, "pointerdown", source);
				pointer(svg, "pointermove", at);
				if (cancel) {
					pressKey(svg, "Escape", { shiftKey: true });
				}
				pointer(svg, "pointerup", at);
				svg.dispatchEvent(
					new MouseEvent("click", {
						bubbles: true,
						detail: 1,
						...at,
					}),
				);
				assert(!panel.hidden, "a trailing click closed the panel");
			}
			svg.dispatchEvent(
				new MouseEvent("click", {
					bubbles: true,
					detail: 1,
					...source,
				}),
			);
			assert(panel.hidden, "a normal outside click was swallowed");
		},
	);

	await checkDrop(
		"leaving the graph stops edge panning without importing",
		async ({ host, svg, drag, imported }) => {
			const edge = point(svg, 0.004);
			const camera = () =>
				host.querySelector(".gg-stage").getAttribute("transform");
			const before = camera();
			drag("dragover", edge);
			await waitFor(() => camera() !== before, "edge drag did not pan");
			drag("dragleave", edge);
			await new Promise(requestAnimationFrame);
			const after = camera();
			await new Promise(requestAnimationFrame);
			assert(
				camera() === after &&
					!svg.classList.contains("is-drop-root") &&
					!imported.length,
				"edge pan outlived its drag",
			);
		},
	);

	await checkDrop(
		"Shift moves use the card's folder and reject stale destinations",
		async ({ host, svg, label, card, opened, moved }) => {
			const source = point(card("A/one.md"));
			const destination = point(label("Empty"));
			const stage = host.querySelector(".gg-stage");
			const camera = stage.getAttribute("transform");
			pointer(svg, "pointerdown", source, false);
			pointer(svg, "pointermove", destination);
			pointer(svg, "pointerup", destination);
			pointer(svg, "pointerdown", source);
			const near = { ...source, clientX: source.clientX + 2 };
			pointer(svg, "pointermove", near);
			pointer(svg, "pointerup", near);
			hit(svg, source).dispatchEvent(
				new MouseEvent("click", {
					bubbles: true,
					detail: 1,
					shiftKey: true,
					...source,
				}),
			);
			assert(
				opened.path === "A/one.md" && !moved.length,
				"small movement swallowed a click or initiated a transfer",
			);
			opened.path = "";
			pointer(svg, "pointerdown", source);
			pointer(svg, "pointermove", destination);
			pointer(svg, "pointerup", point(card("A/B/two.md")));
			assert(!moved.length, "release reused a stale destination");
			hit(svg, source).dispatchEvent(
				new MouseEvent("click", {
					bubbles: true,
					detail: 1,
					...source,
				}),
			);
			assert(
				!opened.path,
				"a click following the drag opened its source",
			);
			for (const start of [source, point(label("A/B"))]) {
				pointer(svg, "pointerdown", start);
				pointer(svg, "pointermove", destination);
				pointer(svg, "pointerup", destination);
			}
			const nested = point(card("A/B/two.md"));
			pointer(svg, "pointerdown", source);
			pointer(svg, "pointermove", point(label("A/B")));
			pointer(svg, "pointermove", nested);
			assert(
				host.querySelector('[data-folder-frame="A/B"].is-drop-target'),
				"moving onto a card lost its folder highlight",
			);
			pointer(svg, "pointerup", nested);
			assert(
				moved.join() ===
					"file:A/one.md>Empty,folder:A/B>Empty,file:A/one.md>A/B",
				"wrong move source, destination or count",
			);
			assert(
				opened.path === "" &&
					stage.getAttribute("transform") === camera,
				"a move opened a file or panned the graph",
			);
		},
	);

	await checkDrop(
		"Shift drag gathers explicit pins, including folded cards, only from a pinned source",
		async ({ host, svg, label, card, moved }) => {
			for (const path of ["A/one.md", "A/B/two.md"]) {
				host.querySelector(
					`[data-note="${path}"] .gg-note-pin`,
				).click();
			}
			host.querySelector(
				'[data-folder="A/B"] [data-display-mode="folded"]',
			).click();
			await settle(host);
			pressKey(svg, "0");
			assert(!card("A/B/two.md"), "the second pin should be folded");
			const badge = host.querySelector(".gg-drop-count");
			const move = (from, to, count) => {
				pointer(svg, "pointerdown", point(from));
				pointer(svg, "pointermove", point(to));
				assert(
					count === 1
						? !badge.getClientRects().length
						: badge.textContent === String(count) &&
								badge.getBoundingClientRect().width > 0,
					"wrong drag selection size",
				);
				pointer(svg, "pointerup", point(to));
			};
			move(card("A/one.md"), label("Empty"), 2);
			move(label("Empty"), label("A"), 1);
			assert(
				moved.join() ===
					"file:A/one.md>Empty,file:A/B/two.md>Empty,folder:Empty>A",
				"a hidden pin was missed or an unrelated drag moved pins",
			);
			moved.length = 0;
			host.querySelector('[data-folder="A/B"] .gg-folder-pin').click();
			move(card("A/one.md"), label("A/B"), 3);
			move(label("A/B"), label("A"), 3);
			assert(
				!moved.length,
				"a drop onto a selected folder or shared origin moved the group",
			);
			move(label("A/B"), label("Empty"), 3);
			assert(
				moved.join() === "file:A/one.md>Empty,folder:A/B>Empty",
				"a folder drag lost a pin or extracted a nested file",
			);
		},
	);

	await checkDrop(
		"Shift drag shows move arrows at the origin and reserves the blocked cursor for invalid targets",
		async ({ host, svg, label, card, moved }) => {
			const visible = (selector) =>
				host.querySelector(selector).getBoundingClientRect().width > 0;
			const expectOrigin = () => {
				assert(
					getComputedStyle(svg).cursor === "move" &&
						visible(".gg-drop-move") &&
						!visible(".gg-drop-file") &&
						!visible(".gg-drop-slash") &&
						!host.querySelector(".gg-drop-path").textContent &&
						!host.querySelector(".is-drop-target, .is-drop-root"),
					"the origin looked blocked or advertised a destination",
				);
			};
			const source = point(card("A/one.md"));
			const parent = point(label("A"));
			const nested = point(label("A/B"));
			pointer(svg, "pointerdown", source);
			pointer(svg, "pointermove", {
				...source,
				clientX: source.clientX + 8,
			});
			expectOrigin();
			pointer(svg, "pointermove", nested);
			assert(
				visible(".gg-drop-file") &&
					!visible(".gg-drop-move") &&
					host.querySelector(
						'[data-folder-frame="A/B"].is-drop-target',
					),
				"the origin icon remained over a valid destination",
			);
			pointer(svg, "pointermove", parent);
			expectOrigin();
			pointer(svg, "pointerup", parent);
			pointer(svg, "pointerdown", parent);
			pointer(svg, "pointermove", source);
			expectOrigin();
			pointer(svg, "pointermove", nested);
			assert(
				getComputedStyle(svg).cursor === "not-allowed" &&
					visible(".gg-drop-slash") &&
					!visible(".gg-drop-move"),
				"a descendant looked like an allowed move",
			);
			pointer(svg, "pointerup", nested);
			const root = point(svg, 0.02);
			pointer(svg, "pointerdown", parent);
			pointer(svg, "pointermove", root);
			expectOrigin();
			pointer(svg, "pointerup", root);
			host.querySelector('[data-folder="A"] .gg-folder-pin').click();
			host.querySelector('[data-note="A/one.md"] .gg-note-pin').click();
			host.querySelector('[data-folder="Empty"] .gg-folder-pin').click();
			pointer(svg, "pointerdown", source);
			pointer(svg, "pointermove", parent);
			expectOrigin();
			pointer(svg, "pointerup", parent);
			assert(
				!moved.length,
				"move accepted the original folder, root or descendant",
			);
		},
	);

	await checkDrop(
		"Escape, Shift release and lost capture cancel an active move",
		async ({ host, svg, card, label, moved }) => {
			const destination = point(label("Empty"));
			const highlighted = () =>
				host.querySelector(
					'[data-folder-frame="Empty"].is-drop-target',
				);
			for (const cancel of [
				() => pressKey(svg, "Escape", { shiftKey: true }),
				() =>
					svg.dispatchEvent(
						new KeyboardEvent("keyup", {
							key: "Shift",
							bubbles: true,
						}),
					),
				() => pointer(svg, "lostpointercapture", destination),
			]) {
				pointer(svg, "pointerdown", point(card("A/one.md")));
				pointer(svg, "pointermove", destination);
				assert(highlighted(), "no active move to cancel");
				const icon = host.querySelector(".gg-drop-icon");
				assert(
					icon.getClientRects().length,
					"missing file icon during a Shift move",
				);
				cancel();
				assert(
					!icon.getClientRects().length,
					"file icon remained after cancellation",
				);
				assert(!highlighted(), "cancel left the drop target active");
				pointer(svg, "pointerup", destination);
				assert(!moved.length, "cancelled move still submitted");
			}
		},
	);

	await checkDrop(
		"drop and cancellation fold only drag-revealed folders, retaining a search reveal",
		async ({ host, graph, drag, label, card, imported }) => {
			host.querySelector(
				'.gg-density-panel [data-display-mode="folded"]',
			).click();
			await settle(host);
			const search = host.querySelector(".gg-search");
			search.focus();
			search.value = "one.md";
			search.dispatchEvent(new Event("input"));
			pressKey(search, "Enter");
			await settle(host);
			for (const finish of ["dragleave", "drop"]) {
				assert(
					card("A/one.md") && !card("A/B/two.md"),
					"unexpected initial search reveal",
				);
				drag("dragover", point(label("A/B")));
				await waitFor(
					() => card("A/B/two.md"),
					"hover did not unfold the nested folder",
				);
				await settle(host);
				const heading = point(label("A/B"));
				const stage = host.querySelector(".gg-stage");
				const scale = stage.getScreenCTM().a;
				drag("dragover", heading);
				drag(finish, heading);
				if (finish === "drop") {
					graph.capturePanReveal()([
						{ kind: "file", path: "A/B/new.md" },
					]);
				}
				await waitFor(
					() => !card("A/B/two.md"),
					"drag reveal persisted after " + finish,
				);
				await settle(host);
				assert(
					stage.getScreenCTM().a === scale,
					"restoring a folded folder changed zoom",
				);
				assert(
					host
						.querySelector('[data-folder-frame="A/B"]')
						.classList.contains("is-pin-highlighted") ===
						(finish === "drop"),
					"only a completed drop should highlight the refolded destination",
				);
				assert(
					card("A/one.md") && search.value === "one.md",
					"drag cleanup cleared the search reveal",
				);
			}
			assert(
				imported.join() === "A/B",
				"drop lost the destination during refolding",
			);
		},
	);
}
