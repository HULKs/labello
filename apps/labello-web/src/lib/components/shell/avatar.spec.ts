import { afterEach, it, expect, vi } from 'vitest';
import { avatar } from './avatar.js';

afterEach(() => vi.unstubAllGlobals());

it('requests only the numeric public avatar with credentials and referrers omitted', async () => {
	const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
	vi.stubGlobal('fetch', fetch);
	expect(await avatar('42', new AbortController().signal)).toBeNull();
	expect(fetch).toHaveBeenCalledWith(
		'https://avatars.githubusercontent.com/u/42?s=96',
		expect.objectContaining({
			credentials: 'omit',
			referrerPolicy: 'no-referrer',
			redirect: 'error'
		})
	);
	expect(await avatar('42/other', new AbortController().signal)).toBeNull();
	expect(fetch).toHaveBeenCalledOnce();
});
it('cancels a streamed response at its byte limit before image decoding', async () => {
	const cancel = vi.fn();
	const stream = new ReadableStream({
		start(controller) {
			controller.enqueue(new Uint8Array(256 * 1024 + 1));
		},
		cancel
	});
	vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(stream)));
	expect(await avatar('42', new AbortController().signal)).toBeNull();
	expect(cancel).toHaveBeenCalledOnce();
});
