/**
 * The width of the Inspect image list beside the selected image. The image
 * gets the rest. The preference is this browser's only: a fraction of the
 * space, so it follows the window, and anything unreadable falls back to the
 * default.
 */

export const navigatorKey = 'labello.inspect.navigatorWidth';
/** Leave room for thumbnails, gutters and the position rail. */
export const navigatorMin = 240;
/** The list never takes more than half the space. */
export const navigatorMaxShare = 0.5;
const defaultShare = 0.24;
const defaultMin = 280;
const defaultMax = 416;
export const navigatorStep = 16;
export const navigatorBigStep = 64;

export interface NavigatorBounds {
	min: number;
	max: number;
}

export function navigatorBounds(space: number): NavigatorBounds {
	const max = Math.max(navigatorMin, Math.floor(space * navigatorMaxShare));
	return { min: navigatorMin, max };
}

export function clampNavigator(width: number, space: number): number {
	const { min, max } = navigatorBounds(space);
	return Math.round(Math.min(max, Math.max(min, width)));
}

export function defaultNavigator(space: number): number {
	return clampNavigator(Math.min(defaultMax, Math.max(defaultMin, space * defaultShare)), space);
}

/** The list width for `space`, from a stored share or the default. */
export function navigatorWidth(share: number | undefined, space: number): number {
	return share === undefined ? defaultNavigator(space) : clampNavigator(share * space, space);
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function store(): Store | undefined {
	try {
		return globalThis.localStorage ?? undefined;
	} catch {
		return undefined;
	}
}

export function readNavigatorShare(storage: Store | undefined = store()): number | undefined {
	try {
		const raw = storage?.getItem(navigatorKey);
		if (raw == null) return undefined;
		const share = Number(raw);
		return Number.isFinite(share) && share > 0 && share <= navigatorMaxShare ? share : undefined;
	} catch {
		return undefined;
	}
}

/** Remember a width; `undefined` returns to the default. Storage is a convenience. */
export function writeNavigatorShare(
	share: number | undefined,
	storage: Store | undefined = store()
): void {
	try {
		if (share === undefined) storage?.removeItem(navigatorKey);
		else storage?.setItem(navigatorKey, share.toFixed(4));
	} catch {
		// Denied or full storage keeps the width for this page only.
	}
}
