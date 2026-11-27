/** Build a reproducible four-level synthetic graph without reading vault data. */
export function performanceFixture(count) {
	const folders = [
		"Bench",
		"Bench/Two",
		"Bench/Two/Three",
		"Bench/Two/Three/Four",
	];
	const notes = Array.from({ length: count }, (_, index) => {
		const folder = folders[index % folders.length];
		const label = `Note-${String(index).padStart(5, "0")}`;
		return { id: `${folder}/${label}.md`, label, folder };
	});
	const links = [];
	for (let index = 1; index < notes.length; index++) {
		const source = notes[index - 1].id;
		const target = notes[index].id;
		links.push({ source, target });
		if (index % 10 === 0) {
			links.push({ source: target, target: source });
		}
	}
	return { folders, notes, links };
}
