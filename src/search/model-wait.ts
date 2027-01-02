import type { ModelKey } from "../ai/manifest";
import type { ModelState, SearchSource } from "./types";

/** Text-only providers have no model lifecycle. */
export function modelState(source: SearchSource, key: ModelKey): ModelState {
	return source.modelState?.(key) ?? "off";
}

/** A slow index may run for hours. Only actual progress extends the idle deadline. */
export class ModelWait {
	private timer?: number;
	private done = -1;

	constructor(
		private readonly expired: () => void,
		private readonly key: ModelKey,
	) {}

	progress(done = 0) {
		if (done > this.done) {
			this.done = done;
			this.start(this.key === "bge" ? 180_000 : 60_000);
		}
	}

	start(ms = this.key === "bge" ? 90_000 : 15_000) {
		window.clearTimeout(this.timer);
		this.timer = window.setTimeout(this.expired, ms);
	}

	stop() {
		window.clearTimeout(this.timer);
		this.timer = undefined;
		this.done = -1;
	}
}
