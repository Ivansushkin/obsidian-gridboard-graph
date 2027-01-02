/** Keep an index alive across requests without sharing tab or DOM state. */
export class WorkerClient<Command, Event = never> {
	private readonly worker: Worker;
	private readonly url: string;
	private readonly pending = new Map<
		number,
		{
			resolve: (value: unknown) => void;
			reject: (reason: Error) => void;
		}
	>();
	private nextId = 0;
	private closed = false;
	protected onEvent?: (event: Event) => void;
	constructor(workerSource: string, onFatal?: () => void) {
		this.url = URL.createObjectURL(
			new Blob([workerSource], { type: "text/javascript" }),
		);
		try {
			this.worker = new Worker(this.url);
		} catch (error) {
			URL.revokeObjectURL(this.url);
			throw error;
		}
		this.worker.onmessage = ({
			data,
		}: MessageEvent<
			| { event: Event }
			| {
					id: number;
					result?: unknown;
					failed?: boolean;
			  }
		>) => {
			if (this.closed) {
				return;
			}
			if ("event" in data) {
				this.onEvent?.(data.event);
				return;
			}
			const request = this.pending.get(data.id);
			if (!request) {
				return;
			}
			this.pending.delete(data.id);
			if (data.failed) {
				request.reject(new Error("Search operation failed"));
			} else {
				request.resolve(data.result);
			}
		};
		this.worker.onmessageerror = this.worker.onerror = () => {
			if (!this.closed) {
				this.dispose();
				onFatal?.();
			}
		};
	}
	protected send<T>(
		command: Command,
		transfer: Transferable[] = [],
	): Promise<T> {
		if (this.closed) {
			return Promise.reject(new Error("Search unavailable"));
		}
		const id = ++this.nextId;
		return new Promise<T>((resolve, reject) => {
			this.pending.set(id, {
				resolve: (result) => resolve(result as T),
				reject,
			});
			try {
				this.worker.postMessage({ id, command }, transfer);
			} catch (error) {
				this.pending.delete(id);
				reject(
					error instanceof Error
						? error
						: new Error("Search request failed"),
				);
			}
		});
	}
	dispose() {
		if (this.closed) {
			return;
		}
		this.closed = true;
		this.onEvent = undefined;
		this.worker.terminate();
		URL.revokeObjectURL(this.url);
		for (const request of this.pending.values()) {
			request.reject(new Error("Search stopped"));
		}
		this.pending.clear();
	}
}
