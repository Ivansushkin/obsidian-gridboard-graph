import { LayoutEngine, type GraphData } from "./layout";
import type {
	LayoutWorkerRequest,
	LayoutWorkerResponse,
} from "./layout/protocol";

const engine = new LayoutEngine();
let snapshot: GraphData | undefined;
let revision: number | undefined;

/** Reuse the owned snapshot until the client submits another data revision. */
self.onmessage = (event: MessageEvent<LayoutWorkerRequest>) => {
	const request = event.data;
	let response: LayoutWorkerResponse;
	try {
		if (request.data) {
			snapshot = request.data;
			revision = request.revision;
		}
		if (!snapshot || revision !== request.revision) {
			throw new Error("Missing graph snapshot");
		}
		response = {
			id: request.id,
			layout: engine.layoutSnapshot(
				snapshot,
				request.balance,
				request.blockSpacing,
				request.collapsedFolders,
				request.imagePreviews,
				request.fileSortOrder,
				request.showNoteProperties,
				request.grid,
				request.gridColumns,
				request.foldedFolders,
				request.notePropertyExceptions,
				request.wrappedFolders,
			),
		};
	} catch {
		response = { id: request.id, error: true };
	}
	self.postMessage(response);
};
