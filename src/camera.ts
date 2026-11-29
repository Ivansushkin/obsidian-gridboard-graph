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

export const DEFAULT_MAX_ZOOM = 2.5;

/** Center bounds in the viewport, deferring until both sizes are measurable. */
export function fitCamera(
	graph: Size,
	viewport: Size,
	origin?: Point,
	fillViewport = false,
): CameraState | undefined {
	if (
		graph.width <= 0 ||
		graph.height <= 0 ||
		viewport.width <= 0 ||
		viewport.height <= 0
	) {
		return undefined;
	}
	const marginRatio = fillViewport ? 0.05 : 0.25;
	const padding = Math.min(
		40,
		viewport.width * marginRatio,
		viewport.height * marginRatio,
	);
	const scale = Math.min(
		fillViewport ? Infinity : 1,
		(viewport.width - 2 * padding) / graph.width,
		(viewport.height - 2 * padding) / graph.height,
	);
	return {
		scale,
		offset: {
			x:
				(viewport.width - graph.width * scale) / 2 -
				(origin?.x ?? 0) * scale,
			y:
				(viewport.height - graph.height * scale) / 2 -
				(origin?.y ?? 0) * scale,
		},
	};
}

/** Keep the world point under the cursor stationary while changing scale. */
export function zoomCamera(
	camera: CameraState,
	factor: number,
	point: Point,
	minimum: number,
	maximum = Math.max(DEFAULT_MAX_ZOOM, camera.scale),
): CameraState {
	const scale = Math.max(minimum, Math.min(maximum, camera.scale * factor));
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
