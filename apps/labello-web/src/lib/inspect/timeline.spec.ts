import { expect, it } from 'vitest';
import { timeline } from './timeline.js';

const grid = { groups: [], header: 0, gap: 5 };

it('justifies mixed ratios across page boundaries and leaves the final row at its natural width', () => {
	const ratios = Array.from({ length: 52 }, (_, i) => [0.5, 1, 2][i % 3]!);
	const layout = timeline(ratios.length, 535, 150, { ...grid, ratios });
	for (let i = 0; i < 51; i += 3) {
		const top = (i / 3) * 155;
		expect(layout.position(i)).toEqual({ top, left: 0, width: 75, height: 150 });
		expect(layout.position(i + 1)).toEqual({ top, left: 80, width: 150, height: 150 });
		expect(layout.position(i + 2)).toEqual({ top, left: 235, width: 300, height: 150 });
		expect(layout.at(top)).toBe(i);
		expect(layout.at(top + 149, true)).toBe(i + 2);
	}
	expect(layout.position(51).width).toBe(75);
});

it('keeps status groups separate across reflow and maps the header to its first image', () => {
	for (const width of [258, 720, 1364]) {
		const layout = timeline(100000, width, 125, {
			...grid,
			header: 44,
			groups: [
				{ start: 0, label: 'completed' },
				{ start: 51, label: 'pending' }
			]
		});
		const second = layout.sections[1]!.top;
		expect(layout.at(second)).toBe(51);
		expect(layout.position(51)).toMatchObject({ top: second + 44, left: 0 });
		expect(layout.at(layout.height, true)).toBe(99999);
		expect(layout.sections[0]!.count).toBe(51);
	}
});

it('bounds extreme proportions and keeps all touch targets inside compact rows', () => {
	const ratios = [9 / 16, 4, 0.01, 100, 0.5, 0.2, 0.1, 0.2, 0.1, 0.1, 1, 1.8, 0, 3];
	for (const width of [180, 260, 330, 480]) {
		const layout = timeline(ratios.length, width, 80, { ...grid, ratios });
		for (let i = 0; i < ratios.length; i++) {
			const { top, left, width: w, height } = layout.position(i);
			expect(w).toBeGreaterThanOrEqual(43.999);
			expect(height).toBeGreaterThanOrEqual(43.999);
			expect(left + w).toBeLessThanOrEqual(width + 0.001);
			if (i + 1 < ratios.length && layout.position(i + 1).top !== top) {
				expect(left + w).toBeCloseTo(width, 2);
			}
			expect(layout.at(top)).toBeLessThanOrEqual(i);
			expect(layout.at(top, true)).toBeGreaterThanOrEqual(i);
		}
	}
});
