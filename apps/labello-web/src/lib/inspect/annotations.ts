import type { InspectionAnnotations } from '#lib/api/contract.js';
import type { ApiResult } from '#lib/api/client.js';
import type { RevisionQuery } from '#lib/api/resources.js';
import { rejectedWith, unwrap } from '#lib/api/errors.js';

/** Publish geometry only after the entire image was read at one revision. */
export async function readAnnotations(
	read: (query: RevisionQuery) => Promise<ApiResult<InspectionAnnotations>>,
	signal: AbortSignal
) {
	let query: RevisionQuery = { limit: 100 };
	let items: InspectionAnnotations['items'] = [];
	let first: InspectionAnnotations | undefined;
	let restarted = false;
	const cursors = new Set<string>();
	const ids = new Set<string>();
	for (;;) {
		signal.throwIfAborted();
		const result = await read(query);
		if (
			!result.ok &&
			query.after &&
			!restarted &&
			rejectedWith(result.failure, 'staleInspectionCursor')
		) {
			query = { limit: 100 };
			items = [];
			first = undefined;
			cursors.clear();
			ids.clear();
			restarted = true;
			continue;
		}
		signal.throwIfAborted();
		const page = unwrap(result);
		if (first && (first.revision !== page.revision || first.sequence !== page.sequence))
			throw new Error('Inspection revision changed');
		for (const row of page.items) {
			if (ids.has(row.annotationId)) throw new Error('Repeated inspection annotation');
			ids.add(row.annotationId);
		}
		if (page.nextAfter) {
			if (cursors.has(page.nextAfter)) throw new Error('Repeated inspection cursor');
			cursors.add(page.nextAfter);
		}
		first ??= page;
		items.push(...page.items);
		if (!page.nextAfter) return { ...first, items };
		query = { limit: 100, after: page.nextAfter, revision: page.revision };
	}
}
