import { expect, it } from 'vitest';
import { timeline } from './timeline.js';

it('keeps the first image of a status group out of the preceding partial row across a reflow', () => {
	for (const columns of [2, 7, 10]) {
		const layout = timeline(
			[
				{ start: 0, label: 'completed' },
				{ start: 51, label: 'pending' }
			],
			100000,
			columns,
			125,
			44
		);
		const second = 44 + Math.ceil(51 / columns) * 125;
		expect(layout.at(second)).toBe(51);
		expect(layout.position(51)).toEqual({ top: second + 44, column: 0 });
		expect(layout.at(layout.height)).toBe(99999);
		expect(layout.group(50).label).toBe('completed');
	}
});
