import { describe, expect, it } from 'vitest';
import { emptyFilters, filterKey, readInspectUrl, toQuery, writeInspectUrl } from './filters.js';

const base = 'https://labello.test/datasets/ds/inspect';

describe('inspect URL state', () => {
	it('round-trips filters, sort, view and the selected image', () => {
		const location = {
			filters: {
				...emptyFilters,
				search: 'frame_01',
				workflow: 'skeleton:robot',
				status: 'submitted',
				className: 'robot',
				actor: 'lena',
				action: 'task_submitted',
				from: '2026-11-01',
				until: '2026-11-07',
				sort: 'lastChange' as const,
				descending: true
			},
			view: 'table' as const,
			image: 'img-0042'
		};
		const url = writeInspectUrl(new URL(`${base}?stats=ds`), location);
		expect(url.searchParams.get('stats')).toBe('ds');
		expect(readInspectUrl(url)).toEqual(location);
	});

	it('drops unknown statuses, sorts and malformed days instead of sending them', () => {
		const read = readInspectUrl(
			new URL(`${base}?status=bogus&sort=size&from=2026-13-45&until=yesterday&view=list`)
		);
		expect(read.filters).toEqual(emptyFilters);
		expect(read.view).toBe('grid');
		expect(read.image).toBeUndefined();
	});

	it('keeps the defaults out of the address bar', () => {
		const url = writeInspectUrl(new URL(base), {
			filters: emptyFilters,
			view: 'grid',
			image: undefined
		});
		expect(url.search).toBe('');
	});

	it('sends UTC days as instants with an exclusive end', () => {
		const query = toQuery({ ...emptyFilters, from: '2026-11-30', until: '2026-11-30' }, 50);
		expect(query.from).toBe('2026-11-30T00:00:00Z');
		expect(query.until).toBe('2026-12-01T00:00:00Z');
		expect(query.workflow).toBeNull();
		expect(query.limit).toBe(50);
	});

	it('identifies a filter set independently of key order', () => {
		const reordered = Object.fromEntries(
			Object.entries({ ...emptyFilters, search: 'a' }).reverse()
		) as unknown as typeof emptyFilters;
		expect(filterKey({ ...emptyFilters, search: 'a' })).toBe(filterKey(reordered));
		expect(filterKey(emptyFilters)).not.toBe(filterKey({ ...emptyFilters, descending: false }));
	});
});
