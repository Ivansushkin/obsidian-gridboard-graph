import assert from "node:assert/strict";
import test from "node:test";
import { loadModule } from "./fixtures/load-module.mjs";

const { layoutGraph, normalizeGraphData, GRID, FOLDER } =
	loadModule("src/layout.ts");
const grid = { enabled: true, exceptions: [], rootCollapsed: false };
const byId = (items) => new Map(items.map((item) => [item.id, item]));
const ids = (items) => Array.from(items, (item) => item.id);

const data = (ids, pairs = [], folders = []) => ({
	folders,
	notes: ids.map((id) => ({
		id,
		label: id.split("/").at(-1),
		folder: id.includes("/") ? id.slice(0, id.lastIndexOf("/")) : "",
	})),
	links: pairs.map(([source, target]) => ({ source, target })),
});

test("snapshots keep distinct paths, the latest note and unique links between existing files", () => {
	const a = "A/é.md";
	const b = "A/e\u0301.md";
	const source = data(
		[a, b],
		[
			[a, b],
			[b, a],
			[a, a],
			[b, a],
			["missing", a],
			[b, "missing"],
		],
		["Empty/Child", "Empty/Child", "/", ""],
	);
	const original = source.notes[0];
	source.notes.unshift({ ...original, label: "Old title" });
	original.cardSize = { listHeight: 167, squareSize: 180 };
	const snapshot = normalizeGraphData(source);

	original.label = "Renamed";
	original.cardSize.squareSize = 332;
	source.links[0].target = "missing";
	assert.deepEqual(ids(snapshot.notes), [b, a]);
	assert.equal(snapshot.notes[1].label, "é.md");
	assert.equal(snapshot.notes[1].cardSize.squareSize, 180);
	assert.deepEqual([...snapshot.folders], ["A", "Empty", "Empty/Child"]);
	assert.deepEqual(
		Array.from(snapshot.links, ({ source, target }) => [source, target]),
		[
			[b, a],
			[a, b],
		],
	);
});

test("sorting stays local to each folder and preserves geometry and links", () => {
	const names = ["item 10.MD", "Item 2.png", "item 2.md", "item 1.pdf"];
	const folders = ["", "A/Nested"];
	const source = data(
		folders.flatMap((folder) =>
			names.map((name) => (folder ? `${folder}/${name}` : name)),
		),
		[["item 2.md", "A/Nested/Item 2.png"]],
	);
	for (const [index, note] of source.notes.entries()) {
		const siblingIndex = index % names.length;
		Object.assign(note, {
			siblingIndex,
			mtime: [10, 30, 30][siblingIndex],
			ctime: [30, 10, 20][siblingIndex],
		});
	}
	const orders = {
		"name-asc": [3, 1, 2, 0],
		"name-desc": [0, 1, 2, 3],
		"extension-asc": [2, 0, 3, 1],
		"extension-desc": [1, 3, 2, 0],
		"modified-desc": [1, 2, 0, 3],
		"modified-asc": [0, 1, 2, 3],
		"created-desc": [0, 2, 1, 3],
		"created-asc": [1, 2, 0, 3],
	};
	const initial = layoutGraph(source);
	for (const [fileSortOrder, order] of Object.entries(orders)) {
		const graph = layoutGraph(source, { fileSortOrder });
		assert.deepEqual(graph.folders, initial.folders, fileSortOrder);
		assert.deepEqual(graph.links, initial.links, fileSortOrder);
		for (const folder of folders) {
			const files = graph.notes.filter((note) => note.folder === folder);
			assert.deepEqual(
				Array.from(files, (note) => note.label),
				order.map((index) => names[index]),
				fileSortOrder,
			);
		}
	}
});

const epsilon = 1e-8;
const contains = (outer, inner) =>
	inner.x >= outer.x - epsilon &&
	inner.y >= outer.y - epsilon &&
	inner.x + inner.width <= outer.x + outer.width + epsilon &&
	inner.y + inner.height <= outer.y + outer.height + epsilon;

test("a mixed tree keeps root and nested notes in their folder columns and frames", () => {
	const source = data(
		[
			"root.md",
			"A/one.md",
			"A/B/isolated.md",
			"A/C/Deep/tail.md",
			"Other/one.md",
		],
		[
			["Other/one.md", "A/C/Deep/tail.md"],
			["A/C/Deep/tail.md", "root.md"],
			["root.md", "Other/one.md"],
		],
		["A/Empty", "Other/Empty"],
	);
	const graph = layoutGraph(source);
	const folders = byId(graph.folders);
	const blocks = byId(graph.blocks);
	assert.deepEqual(Array.from(graph.columns), [1, 2, 1, 1]);
	assert.equal(graph.notes.length, source.notes.length);
	assert.deepEqual(
		graph,
		layoutGraph({
			notes: source.notes.toReversed(),
			links: source.links.toReversed(),
			folders: ["Other/Empty", "A/C", "A/Empty", "A/Empty"],
		}),
	);
	assert.deepEqual(graph.notes, layoutGraph({ ...source, links: [] }).notes);

	for (const note of graph.notes) {
		const own = folders.get(note.folder);
		assert.equal(
			note.level,
			note.folder ? note.folder.split("/").length : 0,
		);
		assert.equal(note.x, own ? own.x + FOLDER.padding : 0);
		for (const folder of graph.folders) {
			const belongs =
				note.folder === folder.id ||
				note.folder.startsWith(folder.id + "/");
			assert.equal(
				contains(folder, note),
				belongs,
				note.id + " in " + folder.id,
			);
		}
	}
	const scene = { x: 0, y: 0, width: graph.width, height: graph.height };
	for (const folder of graph.folders) {
		const parent =
			folder.parentId === null
				? blocks.get(folder.id)
				: folders.get(folder.parentId);
		assert.ok(contains(scene, folder), folder.id);
		assert.ok(contains(parent, folder), folder.id);
	}
	const parent = folders.get("A");
	const narrow = folders.get("A/B");
	const wide = folders.get("A/C");
	assert.ok(narrow.width < wide.width);
	assert.ok(narrow.x === wide.x && narrow.x > parent.x + GRID.width);
	assert.ok(narrow.y + narrow.height < wide.y);
	assert.ok(wide.x + wide.width < parent.x + parent.width);
});

test("empty folder chains keep all ancestors visible and nested", () => {
	const depth = 1000;
	const path = Array(depth).fill("a").join("/");
	const graph = layoutGraph(data([], [], [path]));
	assert.equal(graph.folders.length, depth);
	const folders = byId(graph.folders);
	for (const folder of graph.folders) {
		assert.ok(
			folder.height >= 40 && Number.isFinite(folder.height),
			folder.id,
		);
		if (folder.parentId) {
			assert.ok(
				contains(folders.get(folder.parentId), folder),
				folder.id,
			);
		}
	}
});

test("only direct files lose their previews when a folder or the root is compacted", () => {
	const source = data(
		["root.png", "A/a.png", "A/b.md", "A/B/n.png", "Other/A/a.png"],
		[["A/a.png", "A/B/n.png"]],
	);
	const compact = layoutGraph(source, {
		collapsedFolders: ["A"],
		imagePreviews: true,
	});
	const notes = byId(compact.notes);
	assert.equal(notes.get("A/a.png").height, 24);
	assert.equal(notes.get("A/b.md").y - notes.get("A/a.png").y, 26);
	for (const id of ["root.png", "A/B/n.png", "Other/A/a.png"]) {
		assert.equal(notes.get(id).height, GRID.height + GRID.row, id);
	}

	const rootCompact = layoutGraph(source, {
		grid: { ...grid, enabled: false, rootCollapsed: true },
		imagePreviews: true,
	});
	const restored = byId(rootCompact.notes);
	assert.equal(restored.get("root.png").height, 24);
	assert.equal(restored.get("A/a.png").height, GRID.height + GRID.row);
	assert.equal(restored.get("A/b.md").row, 2);
	assert.deepEqual(structuredClone(compact.links), source.links);
});

test("only folded titles that wrap add a line to the frame and move the next sibling", () => {
	const source = data(["A/B/a.md", "A/C/b.md"]);
	const foldedFolders = ["A/B", "A/C"];
	const first = byId(layoutGraph(source, { foldedFolders }).folders);
	const changed = byId(
		layoutGraph(source, { foldedFolders, wrappedFolders: ["A/B"] }).folders,
	);
	const b = changed.get("A/B"),
		c = changed.get("A/C");
	assert.equal(b.height, 89);
	assert.equal(c.height, 73);
	assert.equal(c.y - first.get("A/C").y, 16);
	assert.equal(c.y - b.y - b.height, 8);
	assert.equal(changed.get("A").height - first.get("A").height, 16);
});

test("folded folders share a size and omit their descendants and incident links", () => {
	const rootLink = ["root.md", "Visible/note.md"];
	const source = data(
		["root.md", "A/direct.md", "A/Nested/deep.md", "Visible/note.md"],
		[
			rootLink,
			["root.md", "A/direct.md"],
			["A/Nested/deep.md", "Visible/note.md"],
		],
		["B", "A/Empty", "A/Nested/Leaf"],
	);
	const mixed = { ...grid, exceptions: ["B"], rootCollapsed: true };
	const folded = layoutGraph(source, {
		foldedFolders: ["A", "A/Nested", "B"],
		grid: mixed,
	});
	assert.deepEqual(ids(folded.folders), ["A", "B", "Visible"]);
	const [a, b] = folded.folders;
	assert.equal(a.folded, true);
	assert.equal(a.hasDirectFiles, true);
	assert.equal(b.hasDirectFiles, false);
	assert.equal(a.width, b.width);
	assert.equal(a.height, b.height);
	assert.deepEqual(
		Array.from(folded.notes, ({ id, mode }) => [id, mode]),
		[
			["root.md", "compact-grid"],
			["Visible/note.md", "grid"],
		],
	);
	assert.deepEqual(
		Array.from(folded.links, ({ source, target }) => [source, target]),
		[rootLink],
	);

	const reveal = layoutGraph(source, {
		foldedFolders: ["A/Nested", "B"],
		collapsedFolders: ["A"],
		grid: mixed,
	});
	assert.deepEqual(ids(reveal.folders), [
		"A",
		"A/Empty",
		"A/Nested",
		"B",
		"Visible",
	]);
	assert.ok(byId(reveal.folders).get("A/Nested").folded);
	assert.deepEqual(ids(reveal.notes), [
		"root.md",
		"A/direct.md",
		"Visible/note.md",
	]);
	assert.equal(byId(reveal.notes).get("A/direct.md").mode, "compact-grid");
	assert.equal(reveal.links.length, 2);
});

test("measured list cards preserve vertical gaps beside previews and inside folders", () => {
	const heights = {
		"a.md": 80,
		"z.md": 60,
		"A/head.md": 110,
		"A/tail.MD": 532,
		"B/tail.md": 167,
	};
	const source = data([...Object.keys(heights), "b.png", "C/spec.pdf"]);
	for (const note of source.notes) {
		if (heights[note.id]) {
			note.hasNoteProperties = note.id !== "z.md";
			note.cardSize = { listHeight: heights[note.id], squareSize: 180 };
		}
	}
	const graph = layoutGraph(source, {
		collapsedFolders: ["B"],
		imagePreviews: true,
		showNoteProperties: true,
	});
	const notes = byId(graph.notes);
	for (const id of ["a.md", "z.md", "A/head.md", "A/tail.MD"]) {
		const card = notes.get(id);
		assert.equal(card.height, heights[id], id);
		assert.equal(card.width, 260, id);
		assert.ok(card.showsNoteProperties, id);
	}
	assert.equal(notes.get("b.png").height, GRID.height + GRID.row);
	assert.equal(notes.get("b.png").width, 260);
	assert.equal(notes.get("z.md").row, 4);
	for (const [upper, lower] of [
		["a.md", "b.png"],
		["b.png", "z.md"],
		["A/head.md", "A/tail.MD"],
	]) {
		const first = notes.get(upper);
		const gap = notes.get(lower).y - first.y - first.height;
		assert.ok(
			Math.abs(gap - (GRID.row - GRID.height)) < epsilon,
			`${upper} to ${lower}: gap ${gap}`,
		);
	}
	for (const id of ["B/tail.md", "C/spec.pdf"]) {
		assert.equal(notes.get(id).width, GRID.width, id);
		assert.ok(!notes.get(id).showsNoteProperties, id);
	}
	assert.equal(notes.get("B/tail.md").height, 24);
	assert.ok(contains(byId(graph.folders).get("A"), notes.get("A/tail.MD")));
	assert.equal(
		byId(layoutGraph(source).notes).get("a.md").height,
		GRID.height,
	);
});

test("the largest direct Markdown card sizes its grid and releases space when it shrinks", () => {
	const source = data([
		"root.md",
		"A/1.md",
		"A/2.md",
		"A/3.png",
		"A/4.pdf",
		"A/B/one.md",
	]);
	const notes = byId(source.notes);
	const first = notes.get("A/1.md");
	const second = notes.get("A/2.md");
	for (const [note, side] of [
		[notes.get("root.md"), 180],
		[first, 144],
		[second, 332],
		[notes.get("A/B/one.md"), 256],
	]) {
		note.cardSize = { listHeight: 110, squareSize: side };
		note.hasNoteProperties = note !== first;
	}
	const options = {
		grid,
		gridColumns: 3,
		imagePreviews: true,
		showNoteProperties: true,
	};
	const graph = layoutGraph(source, options);
	const folders = byId(graph.folders);
	const parent = folders.get("A");
	const nested = folders.get("A/B");
	const cards = graph.notes.filter(({ folder }) => folder === "A");
	assert.equal(parent.contentWidth, cards[2].x + cards[2].width - cards[0].x);
	assert.equal(nested.contentWidth, 256);
	assert.ok(nested.x > cards[2].x + cards[2].width);
	assert.ok(contains(parent, nested));
	assert.equal(cards[3].y - cards[0].y, cards[0].height + 12);
	assert.ok(
		cards.every(
			(card) =>
				card.width === 332 &&
				card.height === 332 &&
				contains(parent, card),
		),
	);
	assert.deepEqual(
		Array.from(cards, (card) => !!card.showsNoteProperties),
		[true, true, false, false],
	);
	assert.equal(byId(graph.notes).get("root.md").width, 180);
	const side = (overrides = {}) =>
		layoutGraph(source, { ...options, ...overrides }).notes.find(
			({ folder }) => folder === "A",
		).width;
	assert.equal(side({ collapsedFolders: ["A"] }), 63);
	assert.equal(side({ showNoteProperties: false }), 88);
	second.cardSize.squareSize = 140;
	assert.equal(side(), 152);
	first.cardSize.squareSize = 180;
	assert.equal(side(), 180);
	second.hasNoteProperties = false;
	assert.equal(side(), 120);
});

test("property overrides size only direct files and survive folding", () => {
	const source = data(["a.md", "A/a.md", "A/B/a.md", "B/a.md", "C/file.pdf"]);
	for (const n of source.notes) {
		n.hasNoteProperties = true;
	}
	for (const enabled of [false, true]) {
		const options = {
			showNoteProperties: enabled,
			notePropertyExceptions: ["A"],
		};
		const graph = layoutGraph(source, options);
		for (const n of graph.notes) {
			const show = enabled !== (n.folder === "A") && n.id.endsWith(".md");
			assert.equal(n.width, show ? 260 : 204, n.id);
			assert.equal(!!n.showsNoteProperties, show);
		}
		const item = byId(graph.folders).get("A");
		assert.equal(byId(graph.notes).get("A/a.md").y - item.y, 73);
		const folded = layoutGraph(source, {
			...options,
			foldedFolders: ["A", "C"],
		});
		const parent = byId(folded.folders).get("A");
		assert.equal(parent.hasDirectMarkdown, true);
		assert.equal(parent.propertiesEnabled, !enabled);
		assert.equal(byId(folded.folders).get("C").hasDirectMarkdown, false);
		assert.equal(parent.height, 73);
		assert.equal(parent.width, 276);
		assert.ok(!folded.notes.some((n) => n.id.startsWith("A/")));
	}
});

test("grids wrap sorted files at the column limit while exceptions stay in list mode", () => {
	const files = Array.from({ length: 10 }, (_, i) => `A/${i + 1}.md`);
	const source = data([...files, "B/1.md"]);
	for (const [gridColumns, collapsedFolders] of [
		[6, []],
		[9, ["A"]],
	]) {
		const graph = layoutGraph(source, {
			grid: { ...grid, exceptions: ["B"] },
			gridColumns,
			collapsedFolders,
			fileSortOrder: "name-desc",
		});
		const cards = graph.notes.filter((note) => note.folder === "A");
		assert.deepEqual(ids(cards), files.toReversed());
		const first = cards[0];
		const lastInRow = cards[gridColumns - 1];
		const next = cards[gridColumns];
		assert.equal(lastInRow.y, first.y);
		assert.equal(next.x, first.x);
		assert.equal(next.y, first.y + first.height + 12);
		assert.equal(
			byId(graph.folders).get("A").contentWidth,
			lastInRow.x + lastInRow.width - first.x,
		);
		assert.equal(byId(graph.notes).get("B/1.md").mode, "list");
	}
});

test("root spacing follows the occupied width even in partially filled grids", () => {
	for (const [mode, count, blockSpacing] of [
		[undefined, 1, 112],
		[grid, 1, 0],
		[grid, 4, 24],
		[{ ...grid, rootCollapsed: true }, 2, 500],
	]) {
		const root = Array.from({ length: count }, (_, i) => `root-${i}.md`);
		const graph = layoutGraph(data([...root, "A/note.md"]), {
			grid: mode,
			blockSpacing,
		});
		const right = Math.max(
			...graph.notes
				.filter((note) => !note.folder)
				.map((note) => note.x + note.width),
		);
		assert.equal(graph.blocks[0].x - right, 20 + blockSpacing);
	}
});

test("sparse grids reserve header space without pushing nested folders farther apart", () => {
	const source = data(["A/one.md", "A/two.md", "A/B/three.md"]);
	for (const collapsedFolders of [[], ["A", "A/B"]]) {
		const options = { grid, collapsedFolders };
		const graph = layoutGraph(source, { ...options, gridColumns: 9 });
		const [parent, child] = graph.folders;
		const [first, second] = graph.notes;
		const span = second.x + second.width - first.x;
		assert.equal(parent.contentWidth, span);
		assert.equal(child.contentWidth, span);
		assert.ok(contains(parent, child));
		assert.deepEqual(
			graph.folders,
			layoutGraph(source, { ...options, gridColumns: 3 }).folders,
		);
	}
});
