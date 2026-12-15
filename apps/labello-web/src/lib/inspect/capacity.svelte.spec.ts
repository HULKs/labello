import { expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import InspectResults from '#lib/components/inspect/InspectResults.svelte';
import { ThumbnailLoader } from './thumbnails.svelte.js';
import { InspectWindow } from './window.svelte.js';

// A local thumbnail isolates DOM, image decode and frame scheduling from transport.
async function localThumbnail(): Promise<Blob> {
	const canvas = document.createElement('canvas');
	canvas.width = 160;
	canvas.height = 120;
	const context = canvas.getContext('2d')!;
	context.fillStyle = '#aaa';
	context.fillRect(0, 0, canvas.width, canvas.height);
	return new Promise((done) => canvas.toBlob((blob) => done(blob!), 'image/png'));
}

const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));

it('retains the viewport pages after crossing a 100,000-image catalog in Chromium', async () => {
	expect(navigator.userAgent).toContain('Chrome/');
	const total = 100_000;
	const aspectRatios = Array.from({ length: total }, (_, i) => [0.75, 1, 2, 1][i % 4]!);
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
				navigator: offset ? undefined : { seek: 'initial', groups: [], aspectRatios },
				items,
				nextCursor: offset + 50 < total ? String(offset + 50) : null
			}
		});
	});
	const thumbnail = await localThumbnail();
	const thumbnails = new ThumbnailLoader({
		fetch: () => Promise.resolve(new Response(thumbnail, { status: 200 }))
	});
	thumbnails.setScope('user', 'capacity');
	const started = performance.now();
	win.reset();
	const { container } = await render(InspectResults, {
		railWidth: 24,
		thumbnails,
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
	const boxes = [...scroller.querySelectorAll('a')]
		.slice(0, 3)
		.map((tile) => tile.getBoundingClientRect());
	for (const [i, box] of boxes.entries()) {
		expect(box.width / box.height).toBeCloseTo(aspectRatios[i]!, 2);
	}
	expect(boxes[0]!.top).toBe(boxes[2]!.top);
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
	expect(requests).toBeLessThanOrEqual(4);
	expect(win.pages.size).toBeLessThanOrEqual(8);
	expect(tiles).toBeLessThanOrEqual(400);
	scroller.scrollTop = 0;
	await vi.waitFor(() => expect(win.tile(0)?.imageId).toBe('0'));
	expect(requests).toBeLessThanOrEqual(5);
	// Only the rendered window's thumbnails stay; the rest were dropped or never asked for.
	expect(thumbnails.cached).toBeLessThanOrEqual(240);
	expect(thumbnails.inFlight).toBeLessThanOrEqual(3);
	thumbnails.dispose();
	expect(thumbnails.cached).toBe(0);
});

it('keeps the schematic fill until a hash or thumbnail supplies color', async () => {
	const win = new InspectWindow(() =>
		Promise.resolve({ ok: false, failure: { kind: 'unreachable' } })
	);
	const thumbnails = new ThumbnailLoader();
	const { container } = await render(InspectResults, {
		railWidth: 24,
		thumbnails,
		win,
		view: 'grid',
		selected: undefined,
		hrefFor: (id) => `?image=${id}`,
		onopen: () => {},
		class: 'h-[600px] w-[800px]'
	});
	const sketch = container.querySelector('[data-testid="inspect-skeleton"] span')!;
	const color = getComputedStyle(sketch).backgroundColor;
	win.pages.set(0, [{ imageId: 'first', fileName: 'first.png' }]);
	win.total = 1;
	await frame();
	const link = container.querySelector('a')!;
	const fill = link.querySelector('span[aria-hidden]')!;
	expect(getComputedStyle(fill).backgroundColor).toBe(color);
	expect(getComputedStyle(link).backgroundColor).toBe('rgba(0, 0, 0, 0)');
});
