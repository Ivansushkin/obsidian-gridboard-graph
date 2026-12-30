import { buildSync } from "esbuild";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Load the same pinned model and adapter as the worker for offline evaluation. */
export async function benchmarkEngine(directory, entries) {
	const bundle = buildSync({
		stdin: {
			resolveDir: process.cwd(),
			contents: [
				"ai/encoder",
				"ai/manifest",
				"ai/verify",
				"ai/documents",
				...entries,
			]
				.map((p) => 'export * from "./src/' + p + '"')
				.join(";"),
		},
		platform: "node",
		bundle: true,
		format: "esm",
		write: false,
	});
	const api = await import(
		"data:text/javascript;base64," +
			Buffer.from(bundle.outputFiles[0].contents).toString("base64")
	);
	if (!directory) {
		throw new Error(
			"Provide the directory containing the pinned Blink files.",
		);
	}
	const files = new Map();
	for (const file of api.BLINK.files) {
		const bytes = Uint8Array.from(
			readFileSync(join(directory, file.name)),
		).buffer;
		await api.verify(file, bytes);
		files.set(file.name, new Blob([bytes]));
	}
	const encoder = await api.createEncoder(api.BLINK_ENCODING, files);
	return { api, encoder };
}
