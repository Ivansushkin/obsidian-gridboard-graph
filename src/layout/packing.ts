import {
	BLOCK,
	comparePaths,
	type BlockSpacing,
	type GridBlock,
} from "./model";

type PackingRect = Pick<GridBlock, "x" | "y" | "width" | "height">;
const PACKING_EPSILON = 1e-8;

/** Compare rectangles with tolerance for accumulated fractional grid rows. */
function containsRect(outer: PackingRect, inner: PackingRect): boolean {
	return (
		inner.x >= outer.x - PACKING_EPSILON &&
		inner.y >= outer.y - PACKING_EPSILON &&
		inner.x + inner.width <= outer.x + outer.width + PACKING_EPSILON &&
		inner.y + inner.height <= outer.y + outer.height + PACKING_EPSILON
	);
}

/** Prefer top-left spaces while treating fractional rounding as an equal coordinate. */
function comparePackingRects(a: PackingRect, b: PackingRect): number {
	for (const key of ["y", "x", "height", "width"] as const) {
		const difference = a[key] - b[key];
		if (Math.abs(difference) > PACKING_EPSILON) {
			return difference;
		}
	}
	return 0;
}

/** Split every intersecting free rectangle, retaining maximal available spaces. */
function reserveRect(
	free: PackingRect[],
	used: PackingRect,
	minWidth: number,
	minHeight: number,
): PackingRect[] {
	const next: PackingRect[] = [];
	const maximal: PackingRect[] = [];
	const right = used.x + used.width;
	const bottom = used.y + used.height;
	for (const rect of free) {
		const rectRight = rect.x + rect.width;
		const rectBottom = rect.y + rect.height;
		if (
			used.x >= rectRight - PACKING_EPSILON ||
			right <= rect.x + PACKING_EPSILON ||
			used.y >= rectBottom - PACKING_EPSILON ||
			bottom <= rect.y + PACKING_EPSILON
		) {
			maximal.push(rect);
			continue;
		}
		if (used.x > rect.x + PACKING_EPSILON) {
			next.push({ ...rect, width: used.x - rect.x });
		}
		if (right < rectRight - PACKING_EPSILON) {
			next.push({ ...rect, x: right, width: rectRight - right });
		}
		if (used.y > rect.y + PACKING_EPSILON) {
			next.push({ ...rect, height: used.y - rect.y });
		}
		if (bottom < rectBottom - PACKING_EPSILON) {
			next.push({ ...rect, y: bottom, height: rectBottom - bottom });
		}
	}
	// Untouched maximal rectangles cannot contain one another; only splits need pruning.
	for (const rect of next) {
		if (
			rect.width + PACKING_EPSILON < minWidth ||
			rect.height + PACKING_EPSILON < minHeight
		) {
			continue;
		}
		if (maximal.some((other) => containsRect(other, rect))) {
			continue;
		}
		for (let index = maximal.length - 1; index >= 0; index--) {
			if (containsRect(rect, maximal[index]!)) {
				maximal.splice(index, 1);
			}
		}
		maximal.push(rect);
	}
	return maximal;
}

interface PackingBounds {
	width: number;
	height: number;
	minWidth: number;
	minHeight: number;
}

/** Pack one candidate order in the shared strip and return its occupied height. */
function packBlockOrder(
	blocks: GridBlock[],
	bounds: PackingBounds,
	spacing: BlockSpacing,
): number {
	let free: PackingRect[] = [
		{ x: 0, y: 0, width: bounds.width, height: bounds.height },
	];
	let height = 0;
	for (const block of blocks) {
		const paddedWidth = block.width + spacing.horizontalGap;
		const paddedHeight = block.height + spacing.verticalGap;
		let best: PackingRect | undefined;
		for (const rect of free) {
			if (
				rect.width + PACKING_EPSILON < paddedWidth ||
				rect.height + PACKING_EPSILON < paddedHeight
			) {
				continue;
			}
			if (!best || comparePackingRects(rect, best) < 0) {
				best = rect;
			}
		}
		if (!best) {
			throw new Error("No space for measured graph block");
		}
		block.x = best.x;
		block.y = best.y;
		height = Math.max(height, block.y + block.height);
		free = reserveRect(
			free,
			{
				x: best.x,
				y: best.y,
				width: paddedWidth,
				height: paddedHeight,
			},
			bounds.minWidth,
			bounds.minHeight,
		);
	}
	return height;
}

/** Keep block order stable after moving the vertical padding out of each block. */
function compareBlockAreas(
	a: GridBlock,
	b: GridBlock,
	spacing: BlockSpacing,
): number {
	const verticalPadding = BLOCK.topPadding + BLOCK.bottomPadding;
	return (
		(b.width - spacing.edgePadding) * (b.height + verticalPadding) -
			(a.width - spacing.edgePadding) * (a.height + verticalPadding) ||
		b.height - a.height ||
		b.width - a.width ||
		comparePaths(a.id, b.id)
	);
}

interface PackingCandidate {
	blocks: GridBlock[];
	logRatio: number;
	area: number;
	order: number;
	widthIndex: number;
}

interface PackingBank {
	column: PackingCandidate;
	row: PackingCandidate;
	center: number;
	candidates: PackingCandidate[];
}

/** Prefer a square midpoint when intermediate layouts span it. */
function balanceCenter(
	column: PackingCandidate,
	row: PackingCandidate,
	candidates: readonly PackingCandidate[],
): number {
	const intermediate = candidates.filter(
		({ logRatio }) =>
			logRatio > column.logRatio + PACKING_EPSILON &&
			logRatio < row.logRatio - PACKING_EPSILON,
	);
	const first = intermediate[0];
	const last = intermediate.at(-1);
	const midpoint = (column.logRatio + row.logRatio) / 2;
	if (!first || !last) {
		return midpoint;
	}
	if (first.logRatio <= 0 && last.logRatio >= 0) {
		return 0;
	}
	// A square target near an endpoint can make half the slider select one layout.
	return Math.max(first.logRatio, Math.min(last.logRatio, midpoint));
}

/** Measure the occupied visible region, excluding only the outer arrow reserve. */
function packingCandidate(
	blocks: GridBlock[],
	order: number,
	widthIndex: number,
	spacing: BlockSpacing,
): PackingCandidate {
	let width = 0;
	let height = 0;
	for (const block of blocks) {
		width = Math.max(width, block.x + block.width - spacing.edgePadding);
		height = Math.max(height, block.y + block.height);
	}
	return {
		blocks,
		logRatio: Math.log(width / height),
		area: width * height,
		order,
		widthIndex,
	};
}

/** Place exact endpoint layouts without allowing narrow blocks to share a column. */
function packEndpoint(
	blocks: GridBlock[],
	horizontal: boolean,
	spacing: BlockSpacing,
): PackingCandidate {
	let offset = 0;
	const packed = [...blocks]
		.sort((a, b) => compareBlockAreas(a, b, spacing))
		.map((block) => {
			const placed = {
				...block,
				x: horizontal ? offset : 0,
				y: horizontal ? 0 : offset,
			};
			offset += horizontal
				? block.width + spacing.horizontalGap
				: block.height + spacing.verticalGap;
			return placed;
		});
	return packingCandidate(packed, 0, horizontal ? 1 : 0, spacing);
}

/** Keep tie preferences independent of slider direction and floating point tolerances. */
function compareCandidates(a: PackingCandidate, b: PackingCandidate): number {
	return a.area - b.area || a.order - b.order || a.widthIndex - b.widthIndex;
}

/** Search fixed geometry-derived widths with all three dense packing orders. */
function buildPackingBank(
	blocks: GridBlock[],
	spacing: BlockSpacing,
): PackingBank {
	const column = packEndpoint(blocks, false, spacing);
	const row = packEndpoint(blocks, true, spacing);
	const candidates = [column, row];
	if (blocks.length === 1) {
		return { column, row, center: column.logRatio, candidates: [column] };
	}
	let totalWidth = -spacing.horizontalGap;
	let widest = 0;
	let maxHeight = 0;
	let minWidth = Infinity;
	let minHeight = Infinity;
	let area = 0;
	for (const block of blocks) {
		const paddedWidth = block.width + spacing.horizontalGap;
		const paddedHeight = block.height + spacing.verticalGap;
		totalWidth += paddedWidth;
		widest = Math.max(widest, block.width);
		maxHeight = Math.max(maxHeight, paddedHeight);
		minWidth = Math.min(minWidth, paddedWidth);
		minHeight = Math.min(minHeight, paddedHeight);
		area += paddedWidth * paddedHeight;
	}
	const widths = new Set<number>();
	for (let index = 0; index <= 16; index++) {
		widths.add(
			Math.exp(
				Math.log(widest) +
					((Math.log(totalWidth) - Math.log(widest)) * index) / 16,
			),
		);
	}
	const squareWidth = Math.sqrt(area) - spacing.horizontalGap;
	for (let index = -4; index <= 4; index++) {
		widths.add(
			Math.max(
				widest,
				Math.min(totalWidth, squareWidth * 2 ** (index / 8)),
			),
		);
	}
	const orders = [
		[...blocks].sort((a, b) => compareBlockAreas(a, b, spacing)),
		[...blocks].sort(
			(a, b) => b.height - a.height || compareBlockAreas(a, b, spacing),
		),
		blocks,
	];
	const uniqueOrders = new Set<string>();
	for (const [orderIndex, order] of orders.entries()) {
		const key = JSON.stringify(order.map((block) => block.id));
		if (uniqueOrders.has(key)) {
			continue;
		}
		uniqueOrders.add(key);
		for (const [widthIndex, width] of [...widths]
			.sort((a, b) => a - b)
			.entries()) {
			const candidate = order.map((block) => ({ ...block }));
			packBlockOrder(
				candidate,
				{
					width: width + spacing.horizontalGap,
					height: maxHeight * (blocks.length + 1),
					minWidth,
					minHeight,
				},
				spacing,
			);
			candidates.push(
				packingCandidate(
					candidate,
					orderIndex,
					widthIndex + 2,
					spacing,
				),
			);
		}
	}
	candidates.sort(
		(a, b) => a.logRatio - b.logRatio || compareCandidates(a, b),
	);
	return {
		column,
		row,
		center: balanceCenter(column, row, candidates),
		candidates: candidates.filter(
			(candidate, index) =>
				index === 0 ||
				candidate.logRatio !== candidates[index - 1]!.logRatio,
		),
	};
}

/** Choose the nearest logarithmic aspect; fixed midpoint boundaries ensure monotonicity. */
function selectPacking(bank: PackingBank, balance: number): PackingCandidate {
	if (balance === -100) {
		return bank.column;
	}
	if (balance === 100) {
		return bank.row;
	}
	const { center } = bank;
	const target =
		balance < 0
			? center + ((center - bank.column.logRatio) * balance) / 100
			: center + ((bank.row.logRatio - center) * balance) / 100;
	for (let index = 0; index < bank.candidates.length - 1; index++) {
		const left = bank.candidates[index]!;
		const right = bank.candidates[index + 1]!;
		const boundary = (left.logRatio + right.logRatio) / 2;
		if (
			target < boundary ||
			(target === boundary && compareCandidates(left, right) <= 0)
		) {
			return left;
		}
	}
	return bank.candidates.at(-1)!;
}

/** Retain candidates for the most recent block geometry and spacing. */
export class BlockPacking {
	private geometry = "";
	private bank?: PackingBank;

	/** Place measured blocks directly at either endpoint or select from the dense packing bank. */
	place(blocks: GridBlock[], value: number, spacing: BlockSpacing): void {
		if (blocks.length === 0) {
			return;
		}
		let packing: PackingCandidate;
		if (value === -100 || value === 100) {
			packing = packEndpoint(blocks, value === 100, spacing);
		} else {
			const geometry = JSON.stringify([
				spacing,
				blocks.map(({ id, width, height }) => [id, width, height]),
			]);
			if (!this.bank || this.geometry !== geometry) {
				this.bank = buildPackingBank(blocks, spacing);
				this.geometry = geometry;
			}
			packing = selectPacking(this.bank, value);
		}
		const byId = new Map(packing.blocks.map((block) => [block.id, block]));
		for (const block of blocks) {
			const position = byId.get(block.id)!;
			block.x = position.x;
			block.y = position.y;
		}
	}
}
