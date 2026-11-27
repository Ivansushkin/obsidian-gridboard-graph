import { build } from "esbuild";
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";

const port = Number(process.argv[2] ?? 4317);
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
	throw new Error("Use a test port between 1024 and 65535");
}
import { layoutWorkerPlugin } from "../scripts/layout-worker-build.mjs";

const { outputFiles } = await build({
	entryPoints: ["tests/renderer.browser.mjs"],
	bundle: true,
	write: false,
	format: "iife",
	platform: "browser",
	plugins: [layoutWorkerPlugin()],
});
const script = outputFiles[0].text;
const html = `<!doctype html><html lang="en"><meta charset="utf-8">
<title>Grid Board browser checks</title><link rel="stylesheet" href="/styles.css">
<style>body{font:14px sans-serif;background:#171719;color:#dedde3}
#host{width:1000px;height:600px}li{margin:8px}</style>
<h1>Grid Board browser checks</h1><ol id="results"></ol><div id="host"></div>
<script src="/checks.js"></script></html>`;
const routes = new Map([
	["/", ["text/html", html]],
	["/checks.js", ["text/javascript", script]],
	["/styles.css", ["text/css", readFileSync("styles.css", "utf8")]],
]);
const assets = new Map([
	["/index.html", ["text/html", "build/index.html"]],
	["/preview.html", ["text/html", "build/index.html"]],
	["/preview-light.html", ["text/html", "build/index.html"]],
	["/preview.js", ["text/javascript", "build/preview.js"]],
	[
		"/localization-check.html",
		["text/html", "build/localization-check.html"],
	],
	["/localization-api.js", ["text/javascript", "build/localization-api.js"]],
	["/performance.html", ["text/html", "build/performance.html"]],
	["/performance.js", ["text/javascript", "build/performance.js"]],
]);
createServer((request, response) => {
	const pathname = new URL(request.url, "http://127.0.0.1:4317").pathname;
	const asset = assets.get(pathname);
	const route =
		asset && existsSync(asset[1])
			? [asset[0], readFileSync(asset[1], "utf8")]
			: routes.get(pathname);
	response.writeHead(route ? 200 : 404, {
		"Content-Type": route?.[0] ?? "text/plain",
	});
	const body = route?.[1] ?? "Not found";
	response.end(
		pathname === "/preview-light.html"
			? body.replace("<body>", '<body class="theme-light">')
			: body,
	);
}).listen(port, "127.0.0.1", () => {
	console.log(`Browser checks: http://127.0.0.1:${port}/`);
});
