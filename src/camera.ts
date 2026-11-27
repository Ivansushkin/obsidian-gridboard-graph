export interface Point {
	x: number;
	y: number;
}

export interface Size {
	width: number;
	height: number;
}

export interface CameraState {
	scale: number;
	offset: Point;
}

/** Center the whole graph, deferring fitting until both sizes are measurable. */
export function fitCamera(
	graph: Size,
	viewport: Size,
): CameraState | undefined {
	if (
		graph.width <= 0 ||
		graph.height <= 0 ||
		viewport.width <= 0 ||
		viewport.height <= 0
	) {
		return undefined;
	}
	const padding = Math.min(40, viewport.width / 4, viewport.height / 4);
	const scale = Math.min(
		1,
		(viewport.width - 2 * padding) / graph.width,
		(viewport.height - 2 * padding) / graph.height,
	);
	return {
		scale,
		offset: {
			x: (viewport.width - graph.width * scale) / 2,
			y: (viewport.height - graph.height * scale) / 2,
		},
	};
}

/** Keep the world point under the cursor stationary while changing scale. */
export function zoomCamera(
	camera: CameraState,
	factor: number,
	point: Point,
	minimum: number,
): CameraState {
	const scale = Math.max(minimum, Math.min(2.5, camera.scale * factor));
	const ratio = scale / camera.scale;
	return {
		scale,
		offset: {
			x: point.x - (point.x - camera.offset.x) * ratio,
			y: point.y - (point.y - camera.offset.y) * ratio,
		},
	};
}

/** Retain significant digits for overview scales smaller than one percent. */
export function formatZoom(scale: number): string {
	const percent = scale * 100;
	return `${percent < 1 ? Number(percent.toPrecision(2)) : Math.round(percent)}%`;
}
