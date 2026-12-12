import type { InspectionQuery, InspectionSort } from '#lib/api/contract.js';

/**
 * Inspect's list state as it lives in the address bar (decision 12, INS-23):
 * filters, sort, view and the selected image. Back restores all of it. Return
 * reasons and other drafts never go in the URL.
 */
export interface InspectFilters {
	search: string;
	workflow: string;
	/** Configured workflow status, as the server spells it (`completed`). */
	status: string;
	/** Class ID, matched within the selected workflow. */
	className: string;
	actor: string;
	action: string;
	/** UTC calendar day, inclusive. */
	from: string;
	/** UTC calendar day, inclusive in the UI; sent as the next day's start. */
	until: string;
	sort: InspectionSort;
	descending: boolean;
}

export type InspectView = 'grid' | 'table';

/** A configured workflow with its classes, when the account may read the configuration. */
export interface WorkflowOption {
	id: string;
	name: string;
	classes: readonly { id: string; name: string }[];
}

export interface InspectLocation {
	filters: InspectFilters;
	view: InspectView;
	image: string | undefined;
}

export const statusValues = [
	'pending',
	'in_progress',
	'submitted',
	'needs_correction',
	'completed'
] as const;
export type StatusValue = (typeof statusValues)[number];

export const sortValues: readonly InspectionSort[] = ['path', 'lastChange', 'status'];

export const emptyFilters: InspectFilters = {
	search: '',
	workflow: '',
	status: '',
	className: '',
	actor: '',
	action: '',
	from: '',
	until: '',
	sort: 'lastChange',
	descending: true
};

const params = {
	search: 'q',
	workflow: 'workflow',
	status: 'status',
	className: 'class',
	actor: 'actor',
	action: 'action',
	from: 'from',
	until: 'until'
} as const satisfies Partial<Record<keyof InspectFilters, string>>;

const day = /^\d{4}-\d{2}-\d{2}$/;

function validDay(value: string | null): string {
	if (!value || !day.test(value)) return '';
	return Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ? '' : value;
}

export function readInspectUrl(url: URL): InspectLocation {
	const query = url.searchParams;
	const text = (key: string) => (query.get(key) ?? '').trim();
	const sort = text('sort') as InspectionSort;
	return {
		filters: {
			search: text(params.search),
			workflow: text(params.workflow),
			status: (statusValues as readonly string[]).includes(text(params.status))
				? text(params.status)
				: '',
			className: text(params.className),
			actor: text(params.actor),
			action: text(params.action),
			from: validDay(query.get(params.from)),
			until: validDay(query.get(params.until)),
			sort: sortValues.includes(sort) ? sort : emptyFilters.sort,
			descending:
				query.has('order') || sortValues.includes(sort) ? query.get('order') === 'desc' : true
		},
		view: query.get('view') === 'table' ? 'table' : 'grid',
		image: text('image') || undefined
	};
}

/** `url` with `location` applied. Other query state (overlays, scenario) is kept. */
export function writeInspectUrl(url: URL, location: InspectLocation): URL {
	const next = new URL(url.href);
	const query = next.searchParams;
	for (const [key, param] of Object.entries(params)) {
		const value = location.filters[key as keyof typeof params];
		if (value) query.set(param, value);
		else query.delete(param);
	}
	if (location.filters.sort !== emptyFilters.sort || !location.filters.descending)
		query.set('sort', location.filters.sort);
	else query.delete('sort');
	if (location.filters.descending && location.filters.sort !== emptyFilters.sort)
		query.set('order', 'desc');
	else query.delete('order');
	if (location.view === 'table') query.set('view', 'table');
	else query.delete('view');
	if (location.image) query.set('image', location.image);
	else query.delete('image');
	return next;
}

function nextDay(value: string): string {
	const date = new Date(`${value}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() + 1);
	return date.toISOString().slice(0, 10);
}

/** The server query for `filters`. Days become UTC instants; `until` is exclusive there. */
export function toQuery(filters: InspectFilters, limit: number): InspectionQuery {
	return {
		search: filters.search,
		workflow: filters.workflow || null,
		status: filters.status || null,
		class: filters.className || null,
		actor: filters.actor || null,
		action: filters.action || null,
		from: filters.from ? `${filters.from}T00:00:00Z` : null,
		until: filters.until ? `${nextDay(filters.until)}T00:00:00Z` : null,
		sort: filters.sort,
		descending: filters.descending,
		limit
	};
}

/** A stable identity for a filter set: a new one starts the list from the top. */
export function filterKey(filters: InspectFilters): string {
	return JSON.stringify(Object.entries(filters).sort(([a], [b]) => a.localeCompare(b)));
}

/** How many filters beyond search are active, for the More filters badge. */
export function extraFilterCount(filters: InspectFilters): number {
	return [filters.className, filters.actor, filters.action, filters.from, filters.until].filter(
		Boolean
	).length;
}

/** The 100-workflow cap of a return (decision 12, D13): the client enforces it too. */
export const returnWorkflowLimit = 100;
/** Return reasons are at most 2000 UTF-8 bytes. */
export const returnReasonBytes = 2000;
