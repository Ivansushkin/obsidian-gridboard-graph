import { GRID, type GridNote } from "./layout";

/** Join facing card sides smoothly, separating reciprocal links at their ports. */
export function routeLink(
	from: GridNote,
	to: GridNote,
	reciprocal = false,
): string {
	const y = from.y + from.height / 2;
	const ty = to.y + to.height / 2;
	if (from.x === to.x) {
		const x = from.x + GRID.width + 2;
		const lane = x + (from.y < to.y ? 48 : 76);
		return `M ${x} ${y} C ${lane} ${y}, ${lane} ${ty}, ${x} ${ty}`;
	}
	const forward = from.x < to.x;
	const x = forward ? from.x + GRID.width + 2 : from.x - 2;
	const tx = forward ? to.x - 4 : to.x + GRID.width + 4;
	const portOffset = reciprocal ? (forward ? 4 : -4) : 0;
	const curveOffset = reciprocal
		? -Math.sign(ty - y) * Math.min(16, Math.abs(tx - x) / 4)
		: 0;
	const mx = (x + tx) / 2 + curveOffset;
	return `M ${x} ${y + portOffset} C ${mx} ${y + portOffset}, ${mx} ${ty + portOffset}, ${tx} ${ty + portOffset}`;
}
