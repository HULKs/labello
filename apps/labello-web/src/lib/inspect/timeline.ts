import type { InspectView } from './filters.js';
import type { InspectionPage } from '#lib/api/contract.js';

type Groups = NonNullable<InspectionPage['navigator']>['groups'];
type Grid = {
	ratios?: readonly number[];
	groups: Groups;
	header: number;
	gap: number;
};
const minimum = 44;

export function hasScrubber(view: InspectView, total: number | undefined) {
	return view === 'grid' && (total ?? 0) > 24;
}

/** Keep the tile center under its old screen position, constrained by the
 * sticky heading and viewport. The scroll container clamps the list ends. */
export function anchoredScroll(
	box: { top: number; height: number },
	center: number,
	inset: number,
	header: number,
	height: number
) {
	const y = Math.max(header, Math.min(center - box.height / 2, height - box.height));
	return Math.max(0, box.top + inset - y);
}

// Last row whose first index (or top edge) is at or before the requested value.
function find(values: Uint32Array | Float64Array, count: number, value: number) {
	let low = 0,
		high = count;
	while (low + 1 < high) {
		const mid = (low + high) >>> 1;
		if (values[mid]! <= value) low = mid;
		else high = mid;
	}
	return low;
}

/** Build only on a change of width or generation. Scrolls and seeks use the
 * same row boundaries, independent of which pages have arrived or been evicted. */
export function timeline(total: number, width: number, target: number, grid?: Grid) {
	const { groups = [], ratios, gap = 0, header = 0 } = grid ?? {};
	const size = grid && width > 0 ? total : 0;
	const starts = new Uint32Array(size);
	const tops = new Float64Array(size);
	const heights = new Float64Array(size);
	const lefts = new Float32Array(size);
	let rows = 0,
		height = 0;
	function ratio(index: number) {
		const r = ratios?.[index];
		return r && r > 0 ? Math.min(width / minimum, Math.max(minimum / target, r)) : 4 / 3;
	}

	function addRow(start: number, limit: number) {
		let end = start,
			sum = 0,
			narrowest = Infinity,
			fit = Infinity;
		// Choose the break closest to the target, allowing the last row to run short.
		while (end < limit) {
			const r = ratio(end);
			narrowest = Math.min(narrowest, r);
			const next = sum + r;
			const candidate = (width - (end - start) * gap) / next;
			const fitsTargets = candidate >= minimum && narrowest * candidate >= minimum;
			if (
				end > start &&
				((end - start + 1) * (minimum + gap) > width + gap ||
					(!fitsTargets && fit <= target * 1.5) ||
					fit - target < target - candidate)
			)
				break;
			sum = next;
			fit = candidate;
			end++;
			if (fit <= target) break;
		}
		const h = Math.max(minimum, end === limit ? Math.min(fit, target) : fit);
		// Reserve a usable touch target for narrow portraits. Contain the image
		// and annotation canvas together whenever that minimum forces padding.
		let space = width - (end - start - 1) * gap;
		let left = 0;
		for (let i = start; i < end; i++) {
			lefts[i] = left;
			const r = ratio(i);
			const available = space - (end - i - 1) * minimum;
			const w = Math.min(available, Math.max(minimum, r * Math.min(h, space / sum)));
			space -= w;
			sum -= r;
			left += w + gap;
		}
		starts[rows] = start;
		tops[rows] = height;
		heights[rows] = h;
		rows++;
		height += h + gap;
		return end;
	}

	const sections = (groups.length ? groups : [{ label: '', start: 0 }]).map(
		({ start, label }, i) => {
			const end = groups[i + 1]?.start ?? total;
			const top = height;
			height += header;
			if (size) {
				for (let index = start; index < end;) index = addRow(index, end);
			} else height += (end - start) * target;
			return { start, label, count: end - start, top, bottom: height };
		}
	);
	function position(index: number) {
		if (!rows) return { top: index * target, height: target, left: 0, width };
		const row = find(starts, rows, index);
		const left = lefts[index]!;
		const h = heights[row]!;
		const next = lefts[index + 1];
		const right = next ? next - gap : Math.min(width, left + Math.max(minimum, h * ratio(index)));
		return { top: tops[row]!, height: h, left, width: right - left };
	}
	function at(y: number, last = false) {
		if (!rows) return Math.max(0, Math.min(total - 1, Math.floor(y / target)));
		let row = find(tops, rows, y);
		// A status heading belongs to the row following it.
		if (header && row + 1 < rows && y >= tops[row]! + (heights[row]! + gap)) row++;
		return last ? (row + 1 < rows ? starts[row + 1]! : total) - 1 : starts[row]!;
	}
	return { height, sections, position, at };
}
