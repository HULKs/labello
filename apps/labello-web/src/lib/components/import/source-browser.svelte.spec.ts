import { it, expect, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { page } from 'vitest/browser';
import { tick } from 'svelte';
import type { BrowsePage } from '#lib/api/contract.js';
import type { ApiResult } from '#lib/api/client.js';
import SourceBrowser from './SourceBrowser.svelte';

const button = (name: string) => page.getByRole('button', { name, exact: true });
function files(
	relativePath: string,
	entries: BrowsePage['entries'],
	nextOffset: number | null = null
): ApiResult<BrowsePage> {
	return { ok: true, value: { relativePath, entries, nextOffset } };
}
const folder = { name: 'images', relativePath: 'images', kind: 'directory', fileId: null } as const;
it('opens at the root, retries a changed page from zero, and selects the returned relative file', async () => {
	const reads: [string, number][] = [];
	const onchoose = vi.fn();
	const refreshed = Promise.withResolvers<ApiResult<BrowsePage>>();
	const read = (path: string, offset: number): Promise<ApiResult<BrowsePage>> => {
		reads.push([path, offset]);
		if (offset) return Promise.resolve({ ok: false, failure: { kind: 'unexpected', status: 409 } });
		if (!path)
			return reads.length > 1 ? refreshed.promise : Promise.resolve(files('', [folder], 200));
		return Promise.resolve(
			files(path, [
				{ name: 'ball.png', relativePath: 'images/ball.png', fileId: 'image-7', kind: 'file' }
			])
		);
	};
	await render(SourceBrowser, {
		read,
		onchoose,
		rootName: 'Granted source',
		label: 'Browse staged images'
	});
	await button('Browse staged images').click();
	await button('Next page').click();
	await expect.element(page.getByText('The source changed. Showing the first page.')).toBeVisible();
	expect(button('images/').query()).toBeNull();
	refreshed.resolve(files('', [folder]));
	await button('images/').click();
	await button('ball.png').click();
	expect(onchoose).toHaveBeenCalledWith('images/ball.png', 'image-7');
	expect(reads).toEqual([
		['', 0],
		['', 200],
		['', 0],
		['images', 0]
	]);
	await expect.element(button('Browse staged images')).toHaveFocus();
});
it('aborts pending reads on close and starts a fresh page on reopening', async () => {
	let finish: (v: ApiResult<BrowsePage>) => void = () => {};
	let pending: AbortSignal | undefined;
	const read = vi.fn(async (_path: string, _offset: number, signal: AbortSignal) => {
		if (pending) return files('', []);
		pending = signal;
		return new Promise<ApiResult<BrowsePage>>((resolve) => {
			finish = resolve;
		});
	});
	await render(SourceBrowser, {
		read,
		onchoose: vi.fn(),
		rootName: 'Granted source',
		label: 'Browse folders',
		folders: true
	});
	const trigger = button('Browse folders');
	await trigger.click();
	await expect.poll(() => !!pending).toBe(true);
	document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	await expect.poll(() => pending?.aborted).toBe(true);
	await trigger.click();
	await expect.element(page.getByText('No matching entries.')).toBeVisible();
	finish(files('', [folder]));
	await tick();
	expect(button('images/').query()).toBeNull();
});

it('uses the returned offset and starts the chosen second-page directory at zero', async () => {
	const read = vi.fn((path: string, offset: number) => {
		if (path) return Promise.resolve(files(path, []));
		return Promise.resolve(offset ? files('', [folder]) : files('', [], 200));
	});
	const onchoose = vi.fn();
	await render(SourceBrowser, {
		read,
		onchoose,
		rootName: 'Granted source',
		label: 'Browse folders',
		folders: true
	});
	await button('Browse folders').click();
	await button('Next page').click();
	await button('Previous page').click();
	await button('Next page').click();
	await button('images/').click();
	await button('Choose this folder').click();
	expect(read.mock.calls.map(([path, offset]) => [path, offset])).toEqual([
		['', 0],
		['', 200],
		['', 0],
		['', 200],
		['images', 0]
	]);
	expect(onchoose).toHaveBeenCalledWith('images', null);
});
