/** Share one open attempt and release late connections after blocking or disposal. */
export class DatabaseConnection {
	private opening?: Promise<IDBDatabase>;
	private connection?: IDBDatabase;
	private cancel?: () => void;
	private closed = false;

	constructor(
		private readonly name: string,
		private readonly initialize: (db: IDBDatabase) => void,
	) {}

	open(): Promise<IDBDatabase> {
		if (this.closed) {
			return Promise.reject(new Error("Database is closed"));
		}
		if (this.opening) {
			return this.opening;
		}
		const opening = new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open(this.name, 1);
			let cancelled = false;
			const cancel = (reason = "Database is closed") => {
				cancelled = true;
				reject(new Error(reason));
			};
			this.cancel = cancel;
			request.onupgradeneeded = () => {
				if (cancelled) {
					request.transaction?.abort();
					return;
				}
				this.initialize(request.result);
			};
			request.onerror = () => cancel("Cannot open database");
			request.onblocked = () => cancel("Database upgrade is blocked");
			request.onsuccess = () => {
				const db = request.result;
				if (cancelled) {
					db.close();
					return;
				}
				this.cancel = undefined;
				this.connection = db;
				db.onversionchange = db.onclose = () => {
					db.close();
					if (this.connection === db) {
						this.connection = undefined;
						this.opening = undefined;
					}
				};
				resolve(db);
			};
		});
		this.opening = opening.catch((error: unknown) => {
			this.cancel = undefined;
			this.opening = undefined;
			throw error;
		});
		return this.opening;
	}

	dispose(): void {
		this.closed = true;
		this.cancel?.();
		this.connection?.close();
		this.connection = undefined;
		this.opening = undefined;
	}
}
