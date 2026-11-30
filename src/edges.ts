import { isGridCard, type GridNote } from "./layout/model";

export function isVerticalGridLink(from: GridNote, to: GridNote): boolean {
	return from.x === to.x && isGridCard(from.mode) && isGridCard(to.mode);
}

/** Join facing card sides smoothly, separating reciprocal links at their ports. */
export function routeLink(
	from: GridNote,
	to: GridNote,
	reciprocal = false,
): string {
	const y = from.y + from.height / 2;
	const ty = to.y + to.height / 2;
	if (from.x === to.x) {
		const x = from.x + from.width + 2;
		if (isVerticalGridLink(from, to)) {
			const tx = to.x + to.width + 4;
			const lane =
				Math.max(x, to.x + to.width + 2) + (from.y < to.y ? 44 : 54);
			return `M ${x} ${y} C ${lane} ${y}, ${lane} ${ty}, ${tx} ${ty}`;
		}
		const tx = to.x + to.width + 2;
		const lane = Math.max(x, tx) + (from.y < to.y ? 48 : 76);
		return `M ${x} ${y} C ${lane} ${y}, ${lane} ${ty}, ${tx} ${ty}`;
	}
	const forward = from.x < to.x;
	const x = forward ? from.x + from.width + 2 : from.x - 2;
	const tx = forward ? to.x - 4 : to.x + to.width + 4;
	const portOffset = reciprocal ? (forward ? 4 : -4) : 0;
	const curveOffset = reciprocal
		? -Math.sign(ty - y) * Math.min(16, Math.abs(tx - x) / 4)
		: 0;
	const mx = (x + tx) / 2 + curveOffset;
	return `M ${x} ${y + portOffset} C ${mx} ${y + portOffset}, ${mx} ${ty + portOffset}, ${tx} ${ty + portOffset}`;
}
