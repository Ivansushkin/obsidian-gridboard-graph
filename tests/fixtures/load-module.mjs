import { buildSync } from "esbuild";
import { Script } from "node:vm";

/** Compile once so fixtures can run the same code in isolated host contexts. */
export function compileModule(entryPoint, external = []) {
	const { outputFiles } = buildSync({
		entryPoints: [entryPoint],
		external,
		bundle: true,
		write: false,
		format: "cjs",
	});
	return new Script(outputFiles[0].text, {
		filename: entryPoint + ".bundle.js",
	});
}

export function loadModule(entryPoint) {
	const module = { exports: {} };
	compileModule(entryPoint).runInNewContext({ module });
	return module.exports;
}
