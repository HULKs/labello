import type { Snippet } from 'svelte';

export interface Column<Row> {
	key: string;
	label: string;
	value: (row: Row) => string | number;
	/** Numbers right-aligned. */
	align?: 'start' | 'end';
	/** IDs and sizes use mono tabular figures; counts keep the sans face. */
	mono?: boolean;
	sortable?: boolean;
	cell?: Snippet<[Row]>;
}

export interface SortState {
	key: string;
	direction: 'ascending' | 'descending';
}
