import { build } from "esbuild";
import { Worker as NodeWorker } from "node:worker_threads";
import { Script } from "node:vm";
import { layoutWorkerPlugin } from "../../scripts/layout-worker-build.mjs";

const { outputFiles } = await build({
	entryPoints: ["src/layout-client.ts"],
	bundle: true,
	write: false,
	format: "cjs",
	plugins: [layoutWorkerPlugin()],
});
const clientScript = new Script(outputFiles[0].text);

/** Exercise the bundled browser worker using real Node worker threads. */
export function clientFixture() {
	const instances = [];
	const revoked = [];
	class BrowserWorker {
		constructor(url) {
			this.sent = 0;
			this.messages = [];
			this.closed = false;
			instances.push(this);
			this.ready = fetch(url)
				.then((response) => response.text())
				.then((source) => {
					if (this.closed) {
						return;
					}
					this.thread = new NodeWorker(
						`const {parentPort}=require("node:worker_threads");
						globalThis.self={postMessage:data=>parentPort.postMessage(data)};
						parentPort.on("message",data=>self.onmessage({data}));
						${source}`,
						{ eval: true },
					);
					this.thread.on("message", (data) =>
						this.onmessage?.({ data }),
					);
					this.thread.on("error", () =>
						this.onerror?.({ preventDefault() {} }),
					);
				});
		}
		postMessage(value) {
			this.sent++;
			this.messages.push(value);
			void this.ready.then(() => this.thread?.postMessage(value));
		}
		terminate() {
			this.closed = true;
			void this.thread?.terminate();
		}
	}
	const module = { exports: {} };
	clientScript.runInNewContext({
		module,
		Blob,
		Worker: BrowserWorker,
		URL: {
			createObjectURL: (blob) => URL.createObjectURL(blob),
			revokeObjectURL(url) {
				revoked.push(url);
				URL.revokeObjectURL(url);
			},
		},
	});
	return { ...module.exports, instances, revoked };
}
