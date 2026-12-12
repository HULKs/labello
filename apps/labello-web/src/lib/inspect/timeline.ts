import type { InspectionPage } from '#lib/api/contract.js';

type Groups = NonNullable<InspectionPage['navigator']>['groups'];

/** Both directions use the same section boundaries. Incomplete rows never
 * swallow the next status group's first image, even after the column count changes. */
export function timeline(
	groups: Groups,
	total: number,
	columns: number,
	rowHeight: number,
	header: number
) {
	let height = 0;
	const sections = (groups.length ? groups : [{ label: '', start: 0 }]).map(
		({ start, label }, i) => {
			const count = (groups[i + 1]?.start ?? total) - start;
			const top = height;
			height += header + Math.ceil(count / columns) * rowHeight;
			return { start, label, count, top, images: top + header, bottom: height };
		}
	);
	function find(key: 'top' | 'start', value: number) {
		let low = 0,
			high = sections.length;
		while (high - low > 1) {
			const mid = (low + high) >>> 1;
			if (sections[mid]![key] <= value) low = mid;
			else high = mid;
		}
		return sections[low]!;
	}
	function position(index: number) {
		const group = find('start', index);
		const offset = index - group.start;
		return {
			top: group.images + Math.floor(offset / columns) * rowHeight,
			column: offset % columns
		};
	}
	function at(y: number) {
		const group = find('top', y);
		return Math.max(
			0,
			Math.min(
				group.start + group.count - 1,
				group.start + Math.max(0, Math.floor((y - group.images) / rowHeight)) * columns
			)
		);
	}
	return { height, sections, position, at, group: (index: number) => find('start', index) };
}
