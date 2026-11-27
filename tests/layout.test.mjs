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
	assert.equal(typeof normalizeGraphData, "function");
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
	assert.ok(
		normalizeGraphData({
			...source,
			folders: [...source.folders, "Outdated"],
		}).folders.includes("Outdated"),
	);
	assert.deepEqual(layoutGraph(source), layoutGraph(normalized));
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
	const groups = ["", "A/", "A/Nested/", "B/"];
	const names = ["item 10.md", "Item 2.png", "item 2.md", "item 1.pdf"];
	const source = data(
		groups.flatMap((prefix) => names.map((name) => prefix + name)),
		[["A/item 2.md", "A/Nested/Item 2.png"]],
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
	for (const layoutBalance of [-100, 0, 100]) {
		const options = { layoutBalance, imagePreviews: true };
		const initial = layoutGraph(source, options);
		assert.deepEqual(
			Array.from(initial.notes)
				.filter((note) => !note.folder)
				.map((note) => note.id),
			modes["name-asc"].map((index) => names[index]),
		);
		for (const [fileSortOrder, order] of Object.entries(modes)) {
			const graph = layoutGraph(source, { ...options, fileSortOrder });
			assert.deepEqual(graph.folders, initial.folders, fileSortOrder);
			assert.deepEqual(graph.blocks, initial.blocks, fileSortOrder);
			assert.equal(graph.height, initial.height, fileSortOrder);
			assert.deepEqual(graph.links, initial.links, fileSortOrder);
			for (const prefix of groups) {
				const cards = Array.from(graph.notes).filter(
					(note) => note.folder === prefix.slice(0, -1),
				);
				assert.deepEqual(
					cards.map((note) => note.id),
					order.map((index) => prefix + names[index]),
					fileSortOrder,
				);
				assert.deepEqual(
					cards.map((note) => note.row),
					order.map(
						(_, index) =>
							index + Number(order.slice(0, index).includes(1)),
					),
					fileSortOrder,
				);
			}
		}
	}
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

test("editing an input link leaves the previous layout endpoints unchanged", () => {
	const input = data(["A.md", "B.md", "C.md"], [["A.md", "B.md"]]);
	const previous = layoutGraph(input);
	input.links[0].target = "C.md";
	assert.equal(previous.links[0].target, "B.md");
	assert.equal(layoutGraph(input).links[0].target, "C.md");
});

test("root, first-level and nested notes occupy distinct folder levels without links", () => {
	const graph = layoutGraph(
		data(
			["Projects/child", "root", "Projects/Details/leaf", "Other/child"],
			[],
		),
	);
	const levels = new Map(graph.notes.map(({ id, level }) => [id, level]));
	assert.equal(levels.get("root"), 0);
	assert.equal(levels.get("Projects/child"), 1);
	assert.equal(levels.get("Other/child"), 1);
	assert.equal(levels.get("Projects/Details/leaf"), 2);
	assert.equal(graph.notes.length, 4);
});

test("links across and within folders do not determine note levels or duplicate notes", () => {
	const graph = layoutGraph(
		data(
			["root", "Projects/parent", "Projects/shared"],
			[
				["root", "Projects/parent"],
				["Projects/parent", "Projects/shared"],
				["root", "Projects/shared"],
				["Projects/shared", "root"],
			],
		),
	);
	assert.equal(graph.notes.length, 3);
	assert.equal(graph.notes.find(({ id }) => id === "root").level, 0);
	assert.equal(
		graph.notes.find(({ id }) => id === "Projects/parent").level,
		1,
	);
	assert.equal(
		graph.notes.find(({ id }) => id === "Projects/shared").level,
		1,
	);
	assert.equal(graph.links.length, 4);
});

test("missing intermediate folder notes leave empty columns without crashing", () => {
	const graph = layoutGraph(data(["Projects/Details/leaf"], []));
	assert.equal(graph.notes[0].level, 2);
	assert.equal(graph.notes[0].x, graph.blocks[0].x + FOLDER.padding + 280);
	assert.deepEqual(Array.from(graph.columns), [0, 0, 1]);
});

test("self-links are omitted while links between namesakes remain visible", () => {
	const graph = layoutGraph(
		data(
			["Archive/Device.md", "Projects/Device.md", "alone.md"],
			[
				["Archive/Device.md", "Archive/Device.md"],
				["Archive/Device.md", "Projects/Device.md"],
				["Projects/Device.md", "Archive/Device.md"],
				["alone.md", "alone.md"],
			],
		),
	);
	assert.equal(graph.notes.length, 3);
	assert.deepEqual(
		Array.from(graph.links, ({ source, target }) => [source, target]),
		[
			["Archive/Device.md", "Projects/Device.md"],
			["Projects/Device.md", "Archive/Device.md"],
		],
	);
	assert.ok(graph.notes.some(({ id }) => id === "alone.md"));
});

test("cycles and disconnected notes remain finite and unique without self-links", () => {
	const graph = layoutGraph(
		data(
			["root", "a", "b", "leaf", "alone"],
			[
				["root", "a"],
				["a", "b"],
				["b", "a"],
				["b", "leaf"],
				["alone", "alone"],
				["root", "missing"],
				["root", "a"],
			],
		),
	);
	const notes = new Map(graph.notes.map((note) => [note.id, note]));
	assert.equal(notes.get("a").level, 0);
	assert.equal(notes.get("b").level, 0);
	assert.equal(notes.get("leaf").level, 0);
	assert.equal(notes.get("alone").level, 0);
	assert.equal(graph.notes.length, 5);
	assert.ok(
		graph.links.some(
			({ source, target }) => source === "a" && target === "b",
		),
	);
	assert.ok(
		graph.links.some(
			({ source, target }) => source === "b" && target === "a",
		),
	);
	assert.equal(graph.links.length, 4);
});

test("folder grouping keeps a deterministic grid independent of input and link ordering", () => {
	const source = data(
		[
			"root",
			"Parents/z-parent",
			"Parents/a-parent",
			"Parents/Children/a-child",
			"Parents/Children/z-child",
		],
		[
			["root", "Parents/z-parent"],
			["root", "Parents/a-parent"],
			["Parents/z-parent", "Parents/Children/a-child"],
			["Parents/a-parent", "Parents/Children/z-child"],
		],
	);
	const graph = layoutGraph(source);
	const reversed = layoutGraph({
		folders: [],
		notes: [...source.notes].reverse(),
		links: [...source.links].reverse(),
	});
	assert.deepEqual(graph.notes, reversed.notes);
	for (const note of graph.notes) {
		const block = graph.blocks.find((block) => block.id === note.blockId);
		const x = block ? block.x + FOLDER.padding + (note.level - 1) * 280 : 0;
		assert.equal(note.x, x);
	}
	const byId = new Map(graph.notes.map((note) => [note.id, note]));
	assert.ok(
		byId.get("Parents/Children/a-child").row <
			byId.get("Parents/Children/z-child").row,
	);
	assert.deepEqual(graph.notes, layoutGraph({ ...source, links: [] }).notes);
	assert.equal(layoutGraph(data([], [])).notes.length, 0);
});

test("a long note chain does not overflow the JavaScript call stack", () => {
	const ids = Array.from({ length: 12000 }, (_, index) => `note-${index}`);
	const pairs = ids.slice(1).map((id, index) => [ids[index], id]);
	const graph = layoutGraph(data(ids, pairs));
	assert.equal(graph.columns.length, 1);
	assert.equal(graph.notes.find(({ id }) => id === ids.at(-1)).level, 0);
});

test("distinct Unicode-equivalent paths keep their rows when input is reordered", () => {
	const source = data(["é.md", "e\u0301.md"], []);
	const original = layoutGraph(source);
	const reversed = layoutGraph({
		folders: [],
		notes: [...source.notes].reverse(),
		links: [],
	});
	assert.deepEqual(original.notes, reversed.notes);
	assert.equal(original.notes.length, 2);
});

const contains = (outer, inner) =>
	inner.x >= outer.x &&
	inner.y >= outer.y &&
	inner.x + inner.width <= outer.x + outer.width &&
	inner.y + inner.height <= outer.y + outer.height;

test("folder frames contain their direct notes and nested frames, never sibling notes", () => {
	const graph = layoutGraph(
		data(
			[
				"root.md",
				"A/one.md",
				"A/two.md",
				"A/B/one.md",
				"A/B/C/one.md",
				"Other/one.md",
				"Other/B/two.md",
			],
			[],
		),
	);
	const folders = new Map(graph.folders.map((folder) => [folder.id, folder]));
	assert.deepEqual(Array.from(folders.keys()), [
		"A",
		"A/B",
		"A/B/C",
		"Other",
		"Other/B",
	]);
	assert.equal(folders.get("A").parentId, null);
	assert.equal(folders.get("A/B").parentId, "A");
	for (const folder of graph.folders) {
		const ownNotes = graph.notes.filter(
			(note) => note.folder === folder.id,
		);
		const children = graph.folders.filter(
			(child) => child.parentId === folder.id,
		);
		if (ownNotes.length > 0 && children.length === 0) {
			assert.ok(
				Math.abs(
					folder.y +
						folder.height -
						ownNotes.at(-1).y -
						GRID.height -
						17.6,
				) < 1e-8,
				`oversized bottom padding in ${folder.id}`,
			);
		}
		if (folder.parentId) {
			const parent = folders.get(folder.parentId);
			assert.ok(contains(parent, folder));
			assert.ok(folder.x > parent.x && folder.y >= parent.y);
			assert.ok(folder.x + folder.width + 8 <= parent.x + parent.width);
			assert.ok(folder.y + folder.height <= parent.y + parent.height);
		}
		for (const note of graph.notes) {
			const inside = contains(folder, {
				...note,
				width: GRID.width,
				height: GRID.height,
			});
			assert.equal(
				inside,
				note.folder === folder.id ||
					note.folder.startsWith(`${folder.id}/`),
			);
		}
		assert.ok(folder.x >= 0 && folder.y >= 0);
		assert.ok(folder.x + folder.width <= graph.width);
		assert.ok(folder.y + folder.height <= graph.height);
	}
	assert.ok(!contains(folders.get("A"), folders.get("Other")));
});

test("card gaps shrink by one third in root and folder columns", () => {
	const graph = layoutGraph(
		data(
			["a.md", "b.svg", "A/a.md", "A/b.md", "A/B/a.md", "A/B/b.svg"],
			[],
		),
	);
	for (const folder of ["", "A", "A/B"]) {
		const [first, second] = graph.notes.filter(
			(note) => note.folder === folder,
		);
		assert.ok(
			Math.abs(second.y - first.y - GRID.height - (25.6 * 2) / 3) < 1e-8,
		);
		assert.equal(first.row, 0);
		assert.equal(second.row, 1);
	}
});

test("all empty folders and their ancestors occupy distinct visible blocks", () => {
	const graph = layoutGraph(
		data([], [], ["A/B/C", "Other", "A/Empty", "Other", "/", ""]),
	);
	assert.deepEqual(
		Array.from(graph.folders, (folder) => folder.id),
		["A", "A/B", "A/B/C", "A/Empty", "Other"],
	);
	assert.deepEqual(Array.from(graph.columns), [0, 0, 0, 0]);
	assert.equal(graph.notes.length, 0);
	for (const folder of graph.folders) {
		assert.ok(folder.width > GRID.width && folder.height >= 40);
	}
	const byId = new Map(graph.folders.map((folder) => [folder.id, folder]));
	assert.ok(
		byId.get("A/B").y + byId.get("A/B").height + 8 <= byId.get("A/Empty").y,
	);
	assert.equal(layoutGraph(data([], [])).folders.length, 0);
});

test("equivalent folder sets keep geometry despite duplicates, omitted ancestors and Unicode ordering", () => {
	const source = data(
		["A/B/a.md", "A/B/b.md"],
		[],
		["é", "e\u0301", "A/B", "Empty"],
	);
	const original = layoutGraph(source);
	const reordered = layoutGraph({
		...source,
		notes: [...source.notes].reverse(),
		folders: ["Empty", "A", "A/B", "e\u0301", "é", "A/B"],
	});
	assert.deepEqual(original.folders, reordered.folders);
	assert.deepEqual(original.notes, reordered.notes);
	assert.equal(original.folders.length, 5);
});

test("first cards sit 36 pixels below the top of each folder frame", () => {
	const graph = layoutGraph(
		data(
			[
				"root.md",
				"A/one.md",
				"A/B/two.md",
				"A/B/C/three.md",
				"Other/one.md",
			],
			[],
		),
	);
	const firstCards = new Map();
	for (const folder of graph.folders) {
		const firstNote = graph.notes.find((note) => note.folder === folder.id);
		assert.equal(firstNote.y - folder.y, 36, folder.id);
		firstCards.set(folder.id, firstNote.y);
	}
	assert.equal(graph.notes.find(({ id }) => id === "root.md").y, GRID.top);
	assert.equal(firstCards.get("A/B") - firstCards.get("A"), 8);
	assert.equal(firstCards.get("A/B/C") - firstCards.get("A/B"), 8);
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
	assert.equal(notes.get("A/a").y - folders.get("A").y, 36);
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
	assert.ok(
		Math.abs(
			frame.y + frame.height - lastImage.y - lastImage.height - 17.6,
		) < 1e-8,
	);
	assert.ok(preview.height >= notes.get("z.md").y + GRID.height);
	assert.deepEqual(preview.links, plain.links);
	assert.deepEqual(
		layoutGraph(source, { collapsedFolders: ["C"], imagePreviews: false }),
		plain,
	);
});

test("nested folder bands retain small insets on every edge and between siblings", () => {
	const graph = layoutGraph(
		data(
			[
				...Array.from({ length: 12 }, (_, i) => `A/${i}.md`),
				"A/B/one.md",
				"A/C/one.md",
				"A/C/Deep/one.md",
				"A/C/Deep/two.md",
			],
			[],
			["A/B", "A/C/Deep", "A/D", "Other"],
		),
	);
	for (const parent of graph.folders) {
		const children = graph.folders
			.filter((folder) => folder.parentId === parent.id)
			.sort((a, b) => a.y - b.y);
		if (children.length === 0) {
			continue;
		}
		assert.equal(
			children[0].y,
			parent.y + 8,
			`top inset inside ${parent.id}`,
		);
		const last = children.at(-1);
		assert.ok(
			last.y + last.height + 8 <= parent.y + parent.height + 1e-8,
			`bottom gap inside ${parent.id}`,
		);
		const note = graph.notes.find(({ folder }) => folder === parent.id);
		for (const [index, child] of children.entries()) {
			assert.equal(
				child.x - (note.x + GRID.width),
				60,
				`horizontal gap inside ${parent.id}`,
			);
			assert.ok(
				child.x + child.width + 8 <= parent.x + parent.width,
				`right gap inside ${parent.id}`,
			);
			assert.ok(child.height > 0);
			if (index > 0) {
				const gap =
					child.y -
					(children[index - 1].y + children[index - 1].height);
				assert.ok(
					Math.abs(gap - 8) < 1e-8,
					`sibling gap inside ${parent.id}: ${gap}, expected top inset 8`,
				);
			}
		}
	}
	assertSeparateBlocks(graph);
});

test("three empty nested folders share a compact grid band with readable labels", () => {
	const graph = layoutGraph(data([], [], ["A/B/C"]));
	const root = graph.folders.find((folder) => folder.id === "A");
	assert.ok(root.height <= 80, "empty nesting adds unnecessary grid rows");
	for (const folder of graph.folders) {
		assert.ok(
			folder.height >= 40,
			"empty folder label is clipped vertically",
		);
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

/** Assert packing gutters independently of the chosen rectangle placement. */
function assertSeparateBlocks(graph) {
	for (const [index, a] of graph.blocks.entries()) {
		for (const b of graph.blocks.slice(index + 1)) {
			assert.ok(
				a.x + a.width + 32 <= b.x + 1e-8 ||
					b.x + b.width + 32 <= a.x + 1e-8 ||
					a.y + a.height + 32 <= b.y + 1e-8 ||
					b.y + b.height + 32 <= a.y + 1e-8,
				`overlapping blocks or missing gutter: ${a.id}, ${b.id}`,
			);
		}
		assert.ok(a.x + a.width <= graph.width + 1e-8);
		assert.ok(a.y + a.height <= graph.height + 1e-8);
	}
}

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

test("equally compact packing places larger blocks first without reordering result arrays", () => {
	const graph = layoutGraph(
		packingData([
			[1, 1],
			[1, 6],
			[1, 4],
		]),
		{ layoutBalance: 100 },
	);
	assert.deepEqual(
		Array.from(graph.blocks, (block) => block.id),
		["A", "B", "C"],
	);
	const [a, b, c] = graph.blocks;
	assert.equal(b.x, 316);
	assert.equal(c.x, 664);
	assert.equal(a.x, 1012);
	assert.ok(graph.blocks.every((block) => block.y === 0));
	assertSeparateBlocks(graph);
});

test("size priority excludes the transparent arrow reserve from block area", () => {
	const graph = layoutGraph(
		packingData([
			[1, 6],
			[2, 2],
		]),
		{ layoutBalance: 100 },
	);
	const [a, b] = graph.blocks;
	assert.equal(
		b.x,
		316,
		"technical arrow reserve incorrectly made the narrow block larger",
	);
	assert.equal(a.y, 0);
	assert.equal(b.y, 0);
	assertSeparateBlocks(graph);
});

test("a tall root column does not hide differences between outer packing candidates", () => {
	const source = packingData([
		[1, 10],
		[2, 5],
		[3, 6],
		[1, 5],
		[1, 8],
	]);
	const withoutRoot = layoutGraph(source, { layoutBalance: 0 });
	const withRoot = layoutGraph(
		{
			...source,
			notes: [
				...source.notes,
				...data(
					Array.from(
						{ length: 100 },
						(_, index) => `root-${index}.md`,
					),
					[],
				).notes,
			],
		},
		{ layoutBalance: 0 },
	);
	assert.deepEqual(withRoot.blocks, withoutRoot.blocks);
	assert.ok(withRoot.height > withoutRoot.height);
});

test("large single-column candidate orders fit despite accumulated fractional heights", () => {
	const ids = Array.from({ length: 3000 }, (_, index) => {
		const folder = `F${String(index).padStart(5, "0")}`;
		return Array.from(
			{ length: (index % 6) + 1 },
			(_, row) => `${folder}/${row}.md`,
		);
	}).flat();
	const graph = layoutGraph(data(ids, []), { layoutBalance: -100 });
	assert.equal(graph.blocks.length, 3000);
	assert.equal(graph.notes.length, 10500);
	const singleCardBlockHeight = 80 + 48 + 25.6 + 8;
	const betweenCardRows = 48 + (25.6 * 2) / 3;
	const expectedHeight =
		3000 * singleCardBlockHeight + 7500 * betweenCardRows + 2999 * 32;
	assert.ok(Math.abs(graph.height - expectedHeight) < 1e-5);
	assert.ok(
		graph.blocks.every(
			(block) => block.x === 316 && Number.isFinite(block.y),
		),
	);
});

test("top-level blocks keep their own content sizes and separate arrow reserves", () => {
	const source = data(
		[
			"root.md",
			"A/a.md",
			"B/Nested/b.md",
			...Array.from({ length: 9 }, (_, i) => `C/${i}.md`),
		],
		[],
		["D"],
	);
	const graph = layoutGraph(source, { layoutBalance: 0 });
	assert.equal(graph.blocks.length, 4);
	const [a, b, c] = graph.blocks;
	assert.deepEqual(
		Array.from(graph.blocks, (b) => b.id),
		["A", "B", "C", "D"],
	);
	assert.equal(a.width, 316);
	assert.ok(a.width < b.width);
	assert.equal(a.width, c.width);
	assert.ok(a.height < c.height);
	for (const block of graph.blocks) {
		const folder = graph.folders.find((folder) => folder.id === block.id);
		assert.equal(folder.width + 80, block.width);
		assert.ok(
			Math.abs(folder.y + folder.height + 8 - block.y - block.height) <
				1e-8,
		);
	}
	const root = graph.notes.find((n) => n.id === "root.md");
	assert.ok(root.x + GRID.width < a.x);
	assert.equal(root.blockId, null);
	const many = layoutGraph(source, { layoutBalance: 100 });
	assert.equal(many.blocks.length, 4);
	assert.ok(many.blocks.every((b) => b.y === 0));
	assert.ok(Number.isFinite(many.width));
	assertSeparateBlocks(graph);
	assertSeparateBlocks(many);
});

test("narrow nested folders do not stretch to match a deeper sibling", () => {
	const graph = layoutGraph(data(["A/B/one.md", "A/C/Deep/two.md"], []));
	const folders = new Map(graph.folders.map((folder) => [folder.id, folder]));
	const parent = folders.get("A");
	const narrow = folders.get("A/B");
	const wide = folders.get("A/C");
	assert.equal(narrow.width, 236);
	assert.equal(wide.width, 524);
	assert.equal(narrow.x, wide.x);
	assert.ok(narrow.x + narrow.width < parent.x + parent.width - 8);
	assert.equal(wide.x + wide.width + 8, parent.x + parent.width);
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
	assert.equal(a.y, 0);
	assert.equal(b.y, 0);
	assert.equal(b.x, a.x + a.width + 32);
	assert.ok(c.y >= a.height + 32 - 1e-8);
	assert.equal(d.x, b.x);
	assert.ok(Math.abs(d.y - b.height - 32) < 1e-8);
	assert.ok(d.y < c.y, "small block missed the available hole");
	assertSeparateBlocks(graph);
});

test("balance endpoints retain folder sizes and bound every scene", () => {
	const source = data(["A/a.md", "B/b.md", "C/c.md"], []);
	for (const layoutBalance of [-100, -50, 0, 50, 100]) {
		const graph = layoutGraph(source, { layoutBalance });
		assertSeparateBlocks(graph);
		assert.ok(
			Number.isFinite(graph.width) && Number.isFinite(graph.height),
		);
		if (layoutBalance === -100) {
			assert.ok(graph.blocks.every((block) => block.x === 316));
		} else if (layoutBalance === 100) {
			assert.equal(graph.blocks[1].y, 0);
		}
	}
	const deep = layoutGraph(data(["A/B/C/D/one.md", "E/one.md"], []), {
		layoutBalance: -100,
	});
	assert.ok(deep.blocks[0].width > 316);
	assertSeparateBlocks(deep);
});

test("mixed-depth packing keeps every folder and card inside nonoverlapping deterministic blocks", () => {
	const ids = [];
	const folders = [];
	for (let index = 0; index < 12; index++) {
		const root = `Folder-${String(index).padStart(2, "0")}`;
		const folder = root + "/Child".repeat(index % 4);
		folders.push(folder, `${root}/Empty`);
		for (let row = 0; row < 1 + (index % 5); row++) {
			ids.push(`${folder}/${row}.md`);
		}
	}
	const source = data(ids, [], folders);
	for (const layoutBalance of [-100, -50, 0, 50, 100]) {
		const graph = layoutGraph(source, { layoutBalance });
		assertSeparateBlocks(graph);
		assert.equal(graph.notes.length, ids.length);
		assert.deepEqual(
			graph,
			layoutGraph(
				{
					...source,
					folders: [...source.folders].reverse(),
					notes: [...source.notes].reverse(),
				},
				{ layoutBalance },
			),
		);
		const byId = new Map(
			graph.folders.map((folder) => [folder.id, folder]),
		);
		for (const folder of graph.folders) {
			const parent =
				folder.parentId === null
					? graph.blocks.find((block) => block.id === folder.id)
					: byId.get(folder.parentId);
			assert.ok(
				contains(parent, folder),
				`uncontained folder: ${folder.id}`,
			);
		}
		for (const note of graph.notes) {
			assert.ok(
				contains(byId.get(note.folder), {
					...note,
					width: 204,
					height: 48,
				}),
				`uncontained card: ${note.id}`,
			);
		}
	}
});

test("fractional heights do not skip the leftmost equally high packing space", () => {
	const counts = [3, 2, 2, 8, 2, 1, 5];
	const ids = counts.flatMap((count, index) =>
		Array.from(
			{ length: count },
			(_, row) => `${String.fromCharCode(65 + index)}/${row}.md`,
		),
	);
	const graph = layoutGraph(data(ids, []), { layoutBalance: 0 });
	const [, , , , right, left, last] = graph.blocks;
	const below = (block) => block.y + block.height + 32;
	assert.equal(
		last.x,
		left.x,
		"rounding chose the right slot instead of the left one",
	);
	assert.ok(left.x < right.x && Math.abs(below(left) - below(right)) < 1e-8);
	assert.ok(Math.abs(last.y - below(left)) < 1e-8);
	assertSeparateBlocks(graph);
});

test("block internals depend on their subtree rather than other folders' depth", () => {
	const shallow = layoutGraph(data(["A/a.md"], [], ["A"]));
	const mixed = layoutGraph(
		data(["A/a.md"], [], ["A", "Z/Deep/Deeper/Leaf"]),
	);
	const before = shallow.notes.find((n) => n.id === "A/a.md");
	const after = mixed.notes.find((n) => n.id === "A/a.md");
	const beforeBlock = shallow.blocks.find((block) => block.id === "A");
	const afterBlock = mixed.blocks.find((block) => block.id === "A");
	assert.ok(
		Math.abs(before.y - beforeBlock.y - (after.y - afterBlock.y)) < 1e-8,
	);
	assert.equal(before.x - beforeBlock.x, after.x - afterBlock.x);
	assert.equal(beforeBlock.width, afterBlock.width);
	assert.equal(beforeBlock.height, afterBlock.height);
});

test("a normalized snapshot owns note labels after the input changes", () => {
	const source = data(["Folder/Note.md"], []);
	const normalized = normalizeGraphData(source);
	source.notes[0].label = "Replacement";
	assert.equal(normalized.notes[0].label, "Note.md");
});
