import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import InspectResults from '#lib/components/inspect/InspectResults.svelte';
import { InspectWindow } from './window.svelte.js';

// A local thumbnail isolates DOM, image decode and frame scheduling from transport.
vi.mock('#lib/data/dataset.svelte.js', () => {
	const canvas = document.createElement('canvas');
	canvas.width = 160;
	canvas.height = 120;
	const context = canvas.getContext('2d')!;
	context.fillStyle = '#aaa';
	context.fillRect(0, 0, canvas.width, canvas.height);
	const thumbnail = canvas.toDataURL('image/png');
	return { imagePreviewUrl: () => thumbnail };
});

const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));

it('retains the viewport pages after crossing a 100,000-image catalog in Chromium', async () => {
	expect(navigator.userAgent).toContain('Chrome/');
	const total = 100_000;
	let requests = 0;
	const win = new InspectWindow((cursor) => {
		requests += 1;
		const offset = Number(cursor);
		const items = Array.from({ length: 50 }, (_, i) => ({
			imageId: String(offset + i),
			fileName: `frame-${offset + i}.png`
		}));
		return Promise.resolve({
			ok: true,
			value: {
				total: String(total),
				generation: '1',
				workflowNames: {},
				items,
				nextCursor: offset + 50 < total ? String(offset + 50) : null
			}
		});
	});
	const started = performance.now();
	const { container } = await render(InspectResults, {
		datasetId: 'capacity',
		win,
		view: 'grid',
		selected: undefined,
		hrefFor: (id) => `?image=${id}`,
		onopen: () => {},
		class: 'h-[600px] w-[800px]'
	});
	const scroller = container.querySelector<HTMLElement>('[data-testid="inspect-results"]')!;
	let image: HTMLImageElement | null;
	do {
		await frame();
		image = scroller.querySelector<HTMLImageElement>('[data-image-id="0"] img');
	} while (!image);
	await image.decode();
	await frame();
	await new Promise((done) => setTimeout(done, 0));
	const firstThumbnailMs = performance.now() - started;
	expect(image.naturalWidth).toBe(160);
	scroller.scrollTop = scroller.scrollHeight;
	await vi.waitFor(() => expect(win.tile(total - 1)?.imageId).toBe(String(total - 1)));
	const tiles = [...win.pages.values()].reduce((sum, items) => sum + items.length, 0);
	await vi.waitFor(() => expect(scroller.querySelector('[data-image-id="99999"]')).toBeTruthy());
	const renderedTiles = scroller.querySelectorAll('[data-image-id]').length;
	console.info(
		JSON.stringify({
			requests,
			retainedPages: win.pages.size,
			retainedTiles: tiles,
			renderedTiles,
			firstThumbnailMs
		})
	);
	expect(renderedTiles).toBeLessThan(tiles);
	expect(requests).toBe(2000);
	expect(win.pages.size).toBe(8);
	expect(tiles).toBe(400);
	scroller.scrollTop = 0;
	await vi.waitFor(() => expect(win.tile(0)?.imageId).toBe('0'));
	expect(requests).toBe(2001);
});
