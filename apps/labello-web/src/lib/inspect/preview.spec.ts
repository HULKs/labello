import { rgbaToThumbHash } from 'thumbhash';
import { expect, it, vi } from 'vitest';
import { drawPlaceholder, placeholderColor } from './preview.js';

it('paints visible ThumbHashes before overscan, skips departed tiles and reuses decoded pixels', () => {
	const frames: FrameRequestCallback[] = [];
	const paints: string[] = [];
	const canvas = (id: string) =>
		({
			getContext: () => ({ putImageData: () => paints.push(id) })
		}) as unknown as HTMLCanvasElement;
	const hash = [...rgbaToThumbHash(1, 1, [140, 180, 90, 255])];
	vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
	vi.stubGlobal('ImageData', class {});
	try {
		drawPlaceholder(canvas('nearby'), [...hash], false);
		const cancel = drawPlaceholder(canvas('gone'), [...hash], true);
		drawPlaceholder(canvas('visible'), hash, true);
		cancel?.();
		expect(placeholderColor(hash)).toBe('rgb(142 179 92 / 1)');
		expect(paints).toEqual([]);
		while (frames.length) frames.shift()!(0);
		expect(paints).toEqual(['visible', 'nearby']);
		drawPlaceholder(canvas('returning'), hash, true);
		expect(paints).toEqual(['visible', 'nearby', 'returning']);
		expect(frames).toHaveLength(0);
	} finally {
		vi.unstubAllGlobals();
	}
});
