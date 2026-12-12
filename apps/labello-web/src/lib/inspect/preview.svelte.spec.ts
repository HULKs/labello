import { expect, it } from 'vitest';
import { createRendererPalette } from '#lib/design/palette.js';
import { rasterize } from './preview.js';

it('draws crisp contextual marks in a letterboxed portrait at display density', async () => {
	const source = document.createElement('canvas');
	source.width = 8;
	source.height = 16;
	const image = new Image();
	image.src = source.toDataURL();
	await image.decode();
	const canvas = document.createElement('canvas');
	const palette = createRendererPalette([{ id: 'robot', name: 'Robot' }]);
	for (const dpr of [1, 2, 3]) {
		rasterize(
			canvas,
			image,
			{
				count: 2,
				marks: [
					{
						kind: 'pose',
						classId: 'robot',
						points: [
							[0.25, 0.5, true],
							[0.75, 0.5, false]
						],
						edges: []
					},
					{ kind: 'box', classId: 'robot', bounds: [0.1, 0.1, 0.8, 0.8] }
				]
			},
			palette,
			{ width: 200, height: 200 },
			dpr
		);
		expect(canvas.width).toBe(200 * dpr);
		expect(canvas.height).toBe(200 * dpr);
		const alpha = (x: number, y: number) =>
			canvas.getContext('2d')!.getImageData(x * dpr, y * dpr, 1, 1).data[3]!;
		// 50 px of letterboxing, then a straight corner with no class glyph.
		expect(alpha(60, 20)).toBeGreaterThan(0);
		expect(alpha(57, 17)).toBe(0);
		expect(alpha(75, 100)).toBe(255);
		expect(alpha(81, 100)).toBe(0);
		// The occluded point has a hollow center and four diamond tips.
		// At DPR 1 the black halo is antialiased into the central pixels.
		expect(alpha(125, 100)).toBeLessThan(128);
		expect(alpha(125, 96)).toBeGreaterThan(0);
		expect(alpha(129, 100)).toBeGreaterThan(0);
		expect(alpha(129, 104)).toBe(0);
	}
});
