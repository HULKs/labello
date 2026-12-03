import { describe, expect, it } from 'vitest';
import type { InspectionPage, InspectionQuery } from '#lib/api/contract.js';
import { emptyFilters } from './filters.js';
import { matchesFilters } from './membership.js';

interface Image {
	imageId: string;
	fileName: string;
	hash: string;
	status: string;
}

const images: Image[] = Array.from({ length: 12 }, (_, index) => ({
	imageId: `img-${index}`,
	fileName: `frame_${index}.png`,
	hash: `hash${index}`,
	status: index % 2 ? 'completed' : 'pending'
}));

/** A server stand-in whose search matches hashes a tile doesn't carry. */
function server() {
	const calls: InspectionQuery[] = [];
	const list = (query: InspectionQuery): Promise<InspectionPage> => {
		calls.push(query);
		const search = (query.search ?? '').toLowerCase();
		const matching = images.filter(
			(image) =>
				(!search || `${image.imageId} ${image.fileName} ${image.hash}`.includes(search)) &&
				(!query.status || image.status === query.status)
		);
		const start = Number(query.cursor ?? 0);
		const limit = query.limit ?? 50;
		const items = matching
			.slice(start, start + limit)
			.map(({ imageId, fileName }) => ({ imageId, fileName }));
		const next = start + limit < matching.length ? String(start + limit) : null;
		return Promise.resolve({
			generation: 'g',
			workflowNames: {},
			items,
			nextCursor: next,
			total: String(matching.length)
		});
	};
	return { calls, list };
}

describe('matchesFilters', () => {
	it('keeps the user search when it checks one linked image', async () => {
		const { list } = server();
		const filters = { ...emptyFilters, search: 'frame_3' };
		expect(await matchesFilters(list, filters, 'img-5')).toBe(false);
		expect(await matchesFilters(list, filters, 'img-3')).toBe(true);
	});

	it('reports an image that fails the other filters as outside', async () => {
		const { list } = server();
		expect(await matchesFilters(list, { ...emptyFilters, status: 'completed' }, 'img-2')).toBe(
			false
		);
	});

	it('pages the results for a search the tile cannot show, such as a hash', async () => {
		const { list } = server();
		expect(await matchesFilters(list, { ...emptyFilters, search: 'hash7' }, 'img-7')).toBe(true);
	});

	it('claims nothing when the results are longer than the scan budget', async () => {
		const { list, calls } = server();
		const filters = { ...emptyFilters, search: 'hash' };
		expect(await matchesFilters(list, filters, 'img-11', { pageSize: 2, maxPages: 3 })).toBeNull();
		expect(calls).toHaveLength(4);
	});
});
