import type { InspectionPage, InspectionQuery } from '#lib/api/contract.js';
import { toQuery, type InspectFilters } from './filters.js';

export type ListPage = (query: InspectionQuery) => Promise<InspectionPage>;

/**
 * Whether one image matches the current filters, for an image opened from a
 * link that the loaded results don't hold. `null` means this client can't tell
 * within the scan budget, so it claims nothing.
 *
 * Search matches more than a tile shows (hashes and every known path), so the
 * image is first narrowed by its own ID under the other filters, then matched
 * against the search by ID or file name, and only then found by paging the
 * actual results.
 */
export async function matchesFilters(
	list: ListPage,
	filters: InspectFilters,
	imageId: string,
	{ pageSize = 100, maxPages = 5 } = {}
): Promise<boolean | null> {
	const own = await list(toQuery({ ...filters, search: imageId }, 5));
	const tile = own.items.find((item) => item.imageId === imageId);
	if (!tile) return false;
	const search = filters.search.trim().toLowerCase();
	if (!search) return true;
	if (`${tile.imageId}\n${tile.fileName}`.toLowerCase().includes(search)) return true;

	let cursor: string | null = null;
	for (let page = 0; page < maxPages; page += 1) {
		const results: InspectionPage = await list({ ...toQuery(filters, pageSize), cursor });
		if (results.items.some((item) => item.imageId === imageId)) return true;
		if (!results.nextCursor) return false;
		cursor = results.nextCursor;
	}
	return null;
}
