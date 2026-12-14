import assert from "node:assert/strict";
import { buildSync } from "esbuild";
import test from "node:test";
import { runInNewContext } from "node:vm";

const { text: bundle } = buildSync({
	entryPoints: ["src/layout.ts"],
	bundle: true,
	write: false,
	format: "cjs",
}).outputFiles[0];
const module = { exports: {} };
runInNewContext(bundle, { module });
const { layoutGraph, normalizeGraphData, GRID, FOLDER } = module.exports;

const data = (ids, pairs, folders = []) => ({
	folders,
	notes: ids.map((id) => ({
		id,
		label: id.split("/").at(-1),
		folder: id.includes("/") ? id.slice(0, id.lastIndexOf("/")) : "",
	})),
	links: pairs.map(([source, target]) => ({ source, target })),
});

test("graph normalization keeps the last note description and only valid directed links", () => {
	const source = data(
		["B/Device.md", "A/Nested/Device.md"],
		[
			["B/Device.md", "A/Nested/Device.md"],
			["A/Nested/Device.md", "B/Device.md"],
			["A/Nested/Device.md", "A/Nested/Device.md"],
			["A/Nested/Device.md", "B/Device.md"],
			["missing.md", "B/Device.md"],
			["B/Device.md", "missing.md"],
		],
		["Empty/Child", "Empty/Child", "/", ""],
	);
	source.notes.unshift({
		id: "A/Nested/Device.md",
		label: "Old title",
		folder: "Outdated",
	});
	const normalized = normalizeGraphData(source);
	assert.deepEqual(
		Array.from(normalized.notes, ({ id, label, folder }) => [
			id,
			label,
			folder,
		]),
		[
			["A/Nested/Device.md", "Device.md", "A/Nested"],
			["B/Device.md", "Device.md", "B"],
		],
	);
	assert.deepEqual(Array.from(normalized.folders), [
		"A",
		"A/Nested",
		"B",
		"Empty",
		"Empty/Child",
	]);
	assert.deepEqual(
		Array.from(normalized.links, ({ source, target }) => [source, target]),
		[
			["A/Nested/Device.md", "B/Device.md"],
			["B/Device.md", "A/Nested/Device.md"],
		],
	);
	const graph = layoutGraph(source);
	assert.deepEqual(graph, layoutGraph(normalized));
	source.notes[1].label = "Renamed";
	source.links[0].target = "missing.md";
	assert.equal(normalized.notes[0].label, "Device.md");
	assert.equal(normalized.links[1].target, "A/Nested/Device.md");
	assert.equal(graph.links[1].target, "A/Nested/Device.md");
});

test("snapshots order paths and directed links lexically without merging Unicode spellings", () => {
	const ids = ["é.md", "a.md", "_a.md", "e\u0301.md", "Z.md", "A.md"];
	const source = data(
		ids,
		[
			["a.md", "é.md"],
			["Z.md", "é.md"],
			["a.md", "e\u0301.md"],
			["Z.md", "A.md"],
		],
		["é", "a", "_a", "e\u0301", "Z", "A"],
	);
	const graph = normalizeGraphData(source);
	assert.deepEqual(
		Array.from(graph.notes, ({ id }) => id),
		["A.md", "Z.md", "_a.md", "a.md", "e\u0301.md", "é.md"],
	);
	assert.deepEqual(Array.from(graph.folders), [
		"A",
		"Z",
		"_a",
		"a",
		"e\u0301",
		"é",
	]);
	assert.deepEqual(
		Array.from(graph.links, ({ source, target }) => [source, target]),
		[
			["Z.md", "A.md"],
			["Z.md", "é.md"],
			["a.md", "e\u0301.md"],
			["a.md", "é.md"],
		],
	);
});

test("the six file orders apply within each column and preserve folder geometry", () => {
	const groups = ["", "A/Nested/"];
	const names = ["item 10.md", "Item 2.png", "item 2.md", "item 1.pdf"];
	const source = data(
		groups.flatMap((prefix) => names.map((name) => prefix + name)),
		[["item 2.md", "A/Nested/Item 2.png"]],
		["A/Empty"],
	);
	for (const [index, note] of source.notes.entries()) {
		const siblingIndex = index % names.length;
		Object.assign(note, {
			siblingIndex,
			mtime: [10, 30, 30, undefined][siblingIndex],
			ctime: [30, 10, 20, undefined][siblingIndex],
		});
	}
	const modes = {
		"name-asc": [3, 1, 2, 0],
		"name-desc": [0, 1, 2, 3],
		"modified-desc": [1, 2, 0, 3],
		"modified-asc": [0, 1, 2, 3],
		"created-desc": [0, 2, 1, 3],
		"created-asc": [1, 2, 0, 3],
	};
	const initial = layoutGraph(source);
	for (const [fileSortOrder, order] of Object.entries(modes)) {
		const graph = layoutGraph(source, { fileSortOrder });
		assert.deepEqual(graph.folders, initial.folders, fileSortOrder);
		assert.deepEqual(graph.blocks, initial.blocks, fileSortOrder);
		assert.deepEqual(
			structuredClone(graph.links),
			source.links,
			fileSortOrder,
		);
		for (const prefix of groups) {
			assert.deepEqual(
				Array.from(graph.notes)
					.filter((note) => note.folder === prefix.slice(0, -1))
					.map((note) => note.id),
				order.map((index) => prefix + names[index]),
				fileSortOrder,
			);
		}
	}
	assert.deepEqual(
		initial.notes,
		layoutGraph(source, { fileSortOrder: "name-asc" }).notes,
	);
});

test("extension orders reverse the groups and sort each group by name", () => {
	const files = [
		"z 2.MD",
		"z 10.md",
		"b.canvas",
		"b 2.jpg",
		"b 10.JPG",
		"a.preview.png",
		"a.txt",
		".hidden",
		"README",
	];
	const root = files.slice(2).concat(files.slice(0, 2));
	const source = data(
		[...root, ...root.map((file) => `A/Nested.md/${file}`)],
		[["z 2.MD", "A/Nested.md/a.preview.png"]],
	);
	const options = { imagePreviews: true };
	const initial = layoutGraph(source, options);
	const modes = {
		"extension-asc": files,
		"extension-desc": [
			".hidden",
			"README",
			"a.txt",
			"a.preview.png",
			"b 2.jpg",
			"b 10.JPG",
			"b.canvas",
			"z 2.MD",
			"z 10.md",
		],
	};
	for (const [fileSortOrder, expected] of Object.entries(modes)) {
		const grouped = layoutGraph(source, { ...options, fileSortOrder });
		for (const folder of ["", "A/Nested.md"]) {
			assert.deepEqual(
				Array.from(grouped.notes)
					.filter((note) => note.folder === folder)
					.map((note) => note.id),
				expected.map((file) => (folder ? `${folder}/${file}` : file)),
				fileSortOrder,
			);
		}
		assert.deepEqual(grouped.folders, initial.folders);
		assert.deepEqual(grouped.blocks, initial.blocks);
		assert.deepEqual(grouped.links, initial.links);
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
			"é.md",
			"é.md",
		],
		[
			["Other/one.md", "A/C/Deep/tail.md"],
			["A/C/Deep/tail.md", "root.md"],
			["root.md", "Other/one.md"],
		],
		["A/Empty", "Other/Empty"],
	);
	const graph = layoutGraph(source);
	const folders = new Map(graph.folders.map((folder) => [folder.id, folder]));
	const blocks = new Map(graph.blocks.map((block) => [block.id, block]));
	assert.deepEqual(Array.from(graph.columns), [3, 2, 1, 1]);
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
				contains(folder, { ...note, width: GRID.width }),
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

test("empty folders keep a visible, compact band for every ancestor", () => {
	const source = data([], [], ["A/B/C", "Other"]);
	const graph = layoutGraph(source);
	assert.deepEqual(
		Array.from(graph.folders, ({ id }) => id),
		["A", "A/B", "A/B/C", "Other"],
	);
	assert.equal(graph.notes.length, 0);
	const root = graph.folders.find(({ id }) => id === "A");
	assert.ok(root.height <= 80, "empty nesting adds unnecessary grid rows");
	for (const folder of graph.folders) {
		assert.ok(
			folder.height >= 40,
			"empty folder label is clipped vertically",
		);
	}
	const square = layoutGraph(source, {
		grid: { enabled: true, exceptions: [], rootCollapsed: false },
		gridColumns: 9,
	});
	const listById = new Map(
		graph.folders.map((folder) => [folder.id, folder]),
	);
	const squareById = new Map(
		square.folders.map((folder) => [folder.id, folder]),
	);
	assert.equal(squareById.get("A/B/C").contentWidth, 188);
	for (const folder of square.folders) {
		const listFolder = listById.get(folder.id);
		assert.ok(folder.width < listFolder.width, folder.id);
		assert.equal(folder.height, listFolder.height, folder.id);
		if (folder.parentId) {
			const parent = squareById.get(folder.parentId);
			assert.ok(contains(parent, folder), folder.id);
			assert.ok(
				folder.x - parent.x <
					listFolder.x - listById.get(folder.parentId).x,
			);
		}
	}
});

test("deep empty folder chains retain every level and nested frame", () => {
	const path = Array.from({ length: 1000 }, () => "a").join("/");
	const graph = layoutGraph(data([], [], [path]));
	assert.equal(graph.folders.length, 1000);
	assert.equal(graph.columns.length, 1001);
	const byId = new Map(graph.folders.map((folder) => [folder.id, folder]));
	for (const folder of graph.folders) {
		assert.ok(Number.isFinite(folder.height));
		if (folder.parentId) {
			assert.ok(contains(byId.get(folder.parentId), folder));
		}
	}
});

test("collapsing a folder compacts its direct files independently of descendants and namesakes", () => {
	const source = data(
		["root.md", "A/a", "A/b", "A/c", "A/B/n", "Other/A/a"],
		[["A/a", "A/B/n"]],
		["A/Empty"],
	);
	const expanded = layoutGraph(source);
	const compact = layoutGraph(source, { collapsedFolders: ["A", ""] });
	const folders = new Map(compact.folders.map((f) => [f.id, f]));
	const notes = new Map(compact.notes.map((n) => [n.id, n]));
	assert.equal(notes.get("A/b").y - notes.get("A/a").y, 26);
	assert.equal(notes.get("A/a").height, 24);
	for (const id of ["root.md", "A/B/n", "Other/A/a"]) {
		assert.equal(notes.get(id).height, 48, id);
	}
	assert.equal(folders.get("A").collapsed, true);
	assert.equal(folders.get("A/B").collapsed, false);
	assert.equal(folders.get("A").hasDirectFiles, true);
	assert.equal(folders.get("Other").hasDirectFiles, false);
	assert.equal(folders.get("A/Empty").hasDirectFiles, false);
	assert.deepEqual(compact.links, expanded.links);
	assert.ok(
		folders.get("A").height <
			expanded.folders.find((f) => f.id === "A").height,
	);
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
	const grid = { enabled: true, exceptions: ["B"], rootCollapsed: true };
	const folded = layoutGraph(source, {
		foldedFolders: ["A", "A/Nested", "B"],
		grid,
	});
	assert.deepEqual(
		Array.from(folded.folders, ({ id }) => id),
		["A", "B", "Visible"],
	);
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
		grid,
	});
	assert.equal(
		reveal.folders.find(({ id }) => id === "A/Nested").folded,
		true,
	);
	assert.equal(
		reveal.folders.some(({ id }) => id === "A/Nested/Leaf"),
		false,
	);
	assert.equal(
		reveal.notes.find(({ id }) => id === "A/direct.md").mode,
		"compact-grid",
	);
	assert.equal(
		reveal.notes.some(({ id }) => id === "A/Nested/deep.md"),
		false,
	);
	assert.equal(reveal.links.length, 2);
});

test("saved root density compacts list cards and removes their previews", () => {
	const graph = layoutGraph(data(["photo.png", "A/photo.png"], []), {
		grid: { enabled: false, exceptions: [], rootCollapsed: true },
		imagePreviews: true,
	});
	const root = graph.notes.find(({ id }) => id === "photo.png");
	const nested = graph.notes.find(({ id }) => id === "A/photo.png");
	assert.equal(root.mode, "compact-list");
	assert.equal(root.height, 24);
	assert.equal(nested.mode, "list");
	assert.ok(nested.height > GRID.height);
});

test("image previews reserve two rows in the root and expanded folders", () => {
	const source = data(
		["a.PNG", "z.md", "A/a.webp", "A/z.md", "A/B/tail.svg", "C/one.jpg"],
		[["A/a.webp", "A/z.md"]],
	);
	const plain = layoutGraph(source, { collapsedFolders: ["C"] });
	const preview = layoutGraph(source, {
		collapsedFolders: ["C"],
		imagePreviews: true,
	});
	const notes = new Map(preview.notes.map((note) => [note.id, note]));
	const expectedHeight = GRID.height + GRID.row;
	for (const id of ["a.PNG", "A/a.webp", "A/B/tail.svg"]) {
		assert.equal(notes.get(id).height, expectedHeight);
	}
	for (const [image, next] of [
		["a.PNG", "z.md"],
		["A/a.webp", "A/z.md"],
	]) {
		assert.equal(notes.get(next).height, GRID.height);
		assert.equal(notes.get(next).row, 2);
		assert.ok(
			Math.abs(notes.get(next).y - notes.get(image).y - 2 * GRID.row) <
				1e-8,
		);
	}
	assert.equal(notes.get("C/one.jpg").height, 24);
	const frame = preview.folders.find(({ id }) => id === "A/B");
	const lastImage = notes.get("A/B/tail.svg");
	assert.ok(contains(frame, { ...lastImage, width: GRID.width }));
	assert.ok(preview.height >= notes.get("z.md").y + GRID.height);
	assert.deepEqual(preview.links, plain.links);
	assert.equal(
		plain.notes.find(({ id }) => id === "A/a.webp").height,
		GRID.height,
	);
});

test("note properties keep the standard gap between cards in the root and folders", () => {
	const source = data(
		[
			"a.md",
			"b.png",
			"z.md",
			"A/head.md",
			"A/tail.MD",
			"B/tail.md",
			"C/spec.pdf",
		],
		[["A/tail.MD", "a.md"]],
	);
	for (const note of source.notes) {
		note.hasNoteProperties = note.id !== "z.md";
	}
	const options = { collapsedFolders: ["B"], imagePreviews: true };
	const plain = layoutGraph(source, options);
	const expanded = layoutGraph(source, {
		...options,
		showNoteProperties: true,
	});
	const notes = new Map(expanded.notes.map((note) => [note.id, note]));

	for (const id of ["a.md", "A/head.md", "A/tail.MD"]) {
		assert.equal(notes.get(id).height, 92);
		assert.equal(notes.get(id).showsNoteProperties, true);
	}
	assert.equal(notes.get("b.png").height, GRID.height + GRID.row);
	assert.equal(notes.get("b.png").row, 2);
	assert.equal(notes.get("z.md").row, 4);
	const gap = GRID.row - GRID.height;
	for (const [upper, lower] of [
		["a.md", "b.png"],
		["b.png", "z.md"],
		["A/head.md", "A/tail.MD"],
	]) {
		const first = notes.get(upper);
		const second = notes.get(lower);
		const actualGap = second.y - first.y - first.height;
		assert.ok(
			Math.abs(actualGap - gap) < 1e-8,
			`${upper} to ${lower}: expected gap ${gap}, got ${actualGap}`,
		);
	}
	assert.equal(notes.get("B/tail.md").height, 24);
	assert.equal(notes.get("C/spec.pdf").height, GRID.height);
	for (const id of ["b.png", "z.md", "B/tail.md", "C/spec.pdf"]) {
		assert.ok(!notes.get(id).showsNoteProperties);
	}
	assert.equal(
		plain.notes.find(({ id }) => id === "a.md").height,
		GRID.height,
	);
	const frame = expanded.folders.find(({ id }) => id === "A");
	const last = notes.get("A/tail.MD");
	assert.ok(contains(frame, { ...last, width: GRID.width }));
	assert.deepEqual(expanded.links, plain.links);
});

/** Describe small packing examples using folder depths and direct note counts. */
function packingData(specifications) {
	return data(
		specifications.flatMap(([depth, count], index) => {
			const folder =
				String.fromCharCode(65 + index) + "/Child".repeat(depth - 1);
			return Array.from(
				{ length: count },
				(_, row) => `${folder}/${row}.md`,
			);
		}),
		[],
	);
}

test("row packing ranks visible folder areas without the arrow reserve", () => {
	const graph = layoutGraph(
		packingData([
			[1, 6],
			[2, 2],
		]),
		{ layoutBalance: 100 },
	);
	const [narrow, wide] = graph.blocks;
	assert.deepEqual(
		Array.from(graph.blocks, ({ id }) => id),
		["A", "B"],
	);
	assert.ok(wide.x < narrow.x);
	for (const block of graph.blocks) {
		const frame = graph.folders.find(({ id }) => id === block.id);
		assert.ok(block.width > frame.width);
	}
});

test("later small blocks fill a hole above an earlier wide block", () => {
	const graph = layoutGraph(
		data(
			[
				...Array.from({ length: 9 }, (_, i) => `A/${i}.md`),
				"B/one.md",
				"C/Nested/one.md",
				"D/one.md",
			],
			[],
		),
		{ layoutBalance: -35 },
	);
	const [a, b, c, d] = graph.blocks;
	assert.equal(a.y, b.y);
	assert.ok(b.x > a.x);
	assert.ok(c.y > a.y + a.height);
	assert.equal(d.x, b.x);
	assert.ok(d.y > b.y + b.height);
	assert.ok(d.y < c.y, "small block missed the available hole");
});

test("fractional heights do not skip the leftmost equally high packing space", () => {
	const counts = [3, 2, 2, 8, 2, 1, 5];
	const graph = layoutGraph(packingData(counts.map((count) => [1, count])), {
		layoutBalance: 0,
		blockSpacing: 112,
	});
	const [, , , , right, left, last] = graph.blocks;
	const below = (block) => block.y + block.height + 112;
	assert.equal(
		last.x,
		left.x,
		"rounding chose the right slot instead of the left one",
	);
	assert.ok(left.x < right.x && Math.abs(below(left) - below(right)) < 1e-8);
	assert.ok(Math.abs(last.y - below(left)) < 1e-8);
});

test("square layouts sort across rows and size expanded and compact cards independently", () => {
	const ids = Array.from({ length: 9 }, (_, index) => `A/${index + 1}.md`);
	const source = data([...ids, "B/1.md", "1.md", "A/Nested/1.md"], [], []);
	const grid = {
		enabled: true,
		exceptions: ["B", "A/Nested"].sort(),
		rootCollapsed: true,
	};
	const graph = layoutGraph(source, { grid, fileSortOrder: "name-desc" });
	const cards = graph.notes.filter(({ folder }) => folder === "A");
	assert.deepEqual(
		Array.from(cards, ({ id }) => id),
		ids.toReversed(),
	);
	assert.deepEqual(
		Array.from(cards, ({ x, y }) => [x - cards[0].x, y - cards[0].y]),
		[
			[0, 0],
			[100, 0],
			[200, 0],
			[0, 100],
			[100, 100],
			[200, 100],
			[0, 200],
			[100, 200],
			[200, 200],
		],
	);
	assert.ok(
		cards.every(
			({ width, height, mode }) =>
				width === 88 && height === 88 && mode === "grid",
		),
	);
	assert.equal(graph.notes.find(({ folder }) => !folder).width, 63);
	assert.equal(graph.notes.find(({ folder }) => folder === "B").width, 204);
	const parent = graph.folders.find(({ id }) => id === "A");
	const child = graph.folders.find(({ id }) => id === "A/Nested");
	assert.equal(child.x - parent.x, 364);
	const compact = layoutGraph(source, {
		grid,
		collapsedFolders: ["A"],
		showNoteProperties: true,
		imagePreviews: true,
	});
	const tiles = compact.notes.filter(({ folder }) => folder === "A");
	assert.ok(
		tiles.every(
			({ width, height, mode }) =>
				width === 63 && height === 63 && mode === "compact-grid",
		),
	);
	assert.deepEqual(
		Array.from(tiles, ({ x, y }) => [x - tiles[0].x, y - tiles[0].y]),
		[
			[0, 0],
			[75, 0],
			[150, 0],
			[0, 75],
			[75, 75],
			[150, 75],
			[0, 150],
			[75, 150],
			[150, 150],
		],
	);
	assert.equal(
		compact.folders.find(({ id }) => id === "A").width,
		parent.width - 75,
	);
});

test("root spacing adds 20 px to the slider value after the last occupied column", () => {
	const folders = ["A/note.md", "B/Nested/other.md"];
	const list = { enabled: false, exceptions: [], rootCollapsed: false };
	const grid = { ...list, enabled: true };
	const fixtures = [
		{ grid: list, count: 1, right: 204 },
		{ grid, count: 1, right: 88 },
		{ grid, count: 4, right: 288 },
		{ grid: { ...grid, rootCollapsed: true }, count: 2, right: 138 },
		{ grid: { ...grid, rootCollapsed: true }, count: 5, right: 213 },
	];
	for (const config of fixtures) {
		const root = Array.from(
			{ length: config.count },
			(_, index) => `root-${index}.md`,
		);
		for (const blockSpacing of [0, 24, 112, 500]) {
			for (const layoutBalance of [-100, 0, 100]) {
				const graph = layoutGraph(data([...root, ...folders], []), {
					grid: config.grid,
					blockSpacing,
					layoutBalance,
				});
				const right = Math.max(
					...graph.notes
						.filter(({ folder }) => !folder)
						.map(({ x, width }) => x + width),
				);
				const left = Math.min(...graph.blocks.map(({ x }) => x));
				assert.equal(right, config.right);
				assert.equal(left - right, 20 + blockSpacing);
			}
		}
	}
	const foldersOnly = layoutGraph(data(folders, []), { grid });
	assert.equal(Math.min(...foldersOnly.blocks.map(({ x }) => x)), 0);
	const rootOnly = layoutGraph(data(["root.md"], []), {
		grid,
		blockSpacing: 112,
	});
	assert.equal(rootOnly.width, 88 + 80);
});

test("sparse grids leave room for two cards and bring nested folders closer in both densities", () => {
	const source = data(["A/one.md", "A/two.md", "A/B/three.md"], []);
	const grid = { enabled: true, exceptions: [], rootCollapsed: false };
	for (const [collapsed, width] of [
		[false, 188],
		[true, 138],
	]) {
		const options = {
			grid,
			collapsedFolders: collapsed ? ["A", "A/B"] : [],
		};
		const graph = layoutGraph(source, { ...options, gridColumns: 9 });
		const parent = graph.folders.find(({ id }) => id === "A");
		const child = graph.folders.find(({ id }) => id === "A/B");
		const own = graph.notes.filter(({ folder }) => folder === "A");
		assert.equal(parent.contentWidth, width);
		assert.equal(child.contentWidth, width);
		assert.equal(own[1].x + own[1].width - own[0].x, width);
		assert.equal(child.x - parent.x, collapsed ? 214 : 264);
		assert.ok(contains(parent, child));
		assert.deepEqual(
			graph,
			layoutGraph(source, { ...options, gridColumns: 3 }),
		);
	}
});

test("the same column limit caps grid width and sets row breaks in both densities", () => {
	const ids = Array.from({ length: 10 }, (_, i) => `A/${i + 1}.md`);
	const source = data([...ids, "B/1.md", "root.md"], []);
	const grid = { enabled: true, exceptions: ["B"], rootCollapsed: false };
	for (const gridColumns of [3, 6, 9]) {
		for (const collapsed of [false, true]) {
			const size = collapsed ? 63 : 88;
			const graph = layoutGraph(source, {
				grid,
				gridColumns,
				collapsedFolders: collapsed ? ["A"] : [],
			});
			const folder = graph.folders.find(({ id }) => id === "A");
			const cards = graph.notes.filter(({ folder }) => folder === "A");
			assert.equal(folder.contentWidth, gridColumns * (size + 12) - 12);
			assert.equal(folder.width, folder.contentWidth + 32);
			assert.deepEqual(
				Array.from(cards, ({ row, x, y }, index) => {
					assert.equal(
						x,
						cards[0].x + (index % gridColumns) * (size + 12),
					);
					assert.equal(
						y,
						cards[0].y +
							Math.floor(index / gridColumns) * (size + 12),
					);
					return row;
				}),
				ids.map((_, index) => Math.floor(index / gridColumns)),
			);
			assert.equal(
				graph.notes.find(({ folder }) => folder === "B").width,
				204,
			);
			assert.equal(
				Math.min(...graph.blocks.map(({ x }) => x)),
				88 + 20 + 112,
			);
		}
	}
	assert.deepEqual(
		layoutGraph(source, { grid, gridColumns: 10 }),
		layoutGraph(source, { grid }),
	);
});
