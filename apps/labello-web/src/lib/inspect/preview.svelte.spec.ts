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

it('keeps the color and black rim over high-frequency details and points above crossing bones', async () => {
	const source = document.createElement('canvas');
	source.width = source.height = 100;
	const background = source.getContext('2d')!;
	for (let y = 0; y < 100; y++) {
		background.fillStyle = y % 2 ? '#ffffff' : '#000000';
		background.fillRect(0, y, 100, 1);
	}
	const image = new Image();
	image.src = source.toDataURL();
	await image.decode();
	const canvas = document.createElement('canvas');
	const palette = createRendererPalette([
		{ id: 'robot', name: 'Robot', color: '#ff9a2e' },
		{ id: 'ball', name: 'Ball', color: '#ffe45c' }
	]);
	rasterize(
		canvas,
		image,
		{
			count: 3,
			marks: [
				{ kind: 'pose', classId: 'ball', points: [[0.5, 0.5, true]], edges: [] },
				{ kind: 'box', classId: 'robot', bounds: [0.1, 0.1, 0.8, 0.8] },
				{
					kind: 'pose',
					classId: 'robot',
					points: [
						[0.2, 0.5, true],
						[0.8, 0.5, true]
					],
					edges: [[0, 1]]
				}
			]
		},
		palette,
		{ width: 100, height: 100 },
		1
	);
	background.drawImage(canvas, 0, 0);
	const rgb = (x: number, y: number) => [...background.getImageData(x, y, 1, 1).data.slice(0, 3)];
	for (const y of [20, 21]) {
		expect(rgb(8, y)).toEqual([0, 0, 0]);
		expect(rgb(9, y)).toEqual([255, 154, 46]);
		expect(rgb(10, y)).toEqual([255, 154, 46]);
		expect(rgb(11, y)).toEqual([0, 0, 0]);
	}
	expect(rgb(50, 50)).toEqual([255, 228, 92]);
});
