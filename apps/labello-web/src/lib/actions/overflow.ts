import type { OverflowPriority } from './catalog.js';

export interface PlaceableAction<Id extends string = string> {
	id: Id;
	/** Measured width of the action's inline button in CSS pixels. */
	width: number;
	overflow: OverflowPriority;
}

export interface Placement<Id extends string = string> {
	inline: Id[];
	overflow: Id[];
}

/**
 * Split a bar's actions between the bar and its More menu. Pinned actions
 * always stay. The rest stay in priority order (lower first) while they fit
 * beside the More trigger; when everything fits there is no More. Inline
 * actions keep their bar order, overflowed ones their priority order.
 */
export function placeActions<Id extends string>(
	actions: readonly PlaceableAction<Id>[],
	available: number,
	moreWidth: number,
	gap = 8
): Placement<Id> {
	const total = (items: readonly PlaceableAction<Id>[]) =>
		items.reduce((sum, item) => sum + item.width, 0) + gap * Math.max(0, items.length - 1);
	if (total(actions) <= available) return { inline: actions.map((a) => a.id), overflow: [] };

	const pinned = actions.filter((action) => action.overflow === 'pinned');
	const ranked = actions
		.filter((action) => action.overflow !== 'pinned')
		.toSorted((a, b) => (a.overflow as number) - (b.overflow as number));
	let used = total(pinned) + moreWidth + (pinned.length ? gap : 0);
	const kept = new Set<Id>(pinned.map((action) => action.id));
	const overflow: Id[] = [];
	for (const action of ranked) {
		if (overflow.length === 0 && used + gap + action.width <= available) {
			used += gap + action.width;
			kept.add(action.id);
		} else {
			overflow.push(action.id);
		}
	}
	return { inline: actions.filter((a) => kept.has(a.id)).map((a) => a.id), overflow };
}
