/**
 * Typed access to the shared golden vectors. The JSON is the source; this
 * module only names its shape for the reducer, renderer and Playwright suites.
 */
import type { Handle, Point, Rect, Size } from '../geometry.js';
import type { PointerKind } from '../hit-tolerance.js';
import type { BoxObject } from '../tools/box/model.js';
import type { View } from '../transform.js';
import json from './box-geometry.json';

export type TransformOp =
	| { zoomAt: { anchor: Point; factor: number } }
	| { pan: { dx: number; dy: number } }
	| { focus: Rect }
	| { resize: Size };

export interface TransformVector {
	name: string;
	container: Size;
	image: Size;
	ops: TransformOp[];
	expect: { zoom: number; scale: number; offsetX: number; offsetY: number };
	points: { screen: Point; image: Point }[];
}

export type ExpectedHit =
	| { kind: 'handle'; id: string; handle: Handle }
	| { kind: 'move' | 'select'; id: string }
	| { kind: 'create' | 'none' };

export interface HitVector {
	name: string;
	selected: string | null;
	point: Point;
	pointer: PointerKind;
	canCreate: boolean;
	readOnly?: boolean;
	expect: ExpectedHit;
}

export interface GestureVector {
	name: string;
	/** False for sub-pixel paths a real pointer cannot produce. */
	replay?: boolean;
	container: Size;
	image: Size;
	view?: View;
	objects: BoxObject[];
	selected: string | null;
	canCreate: boolean;
	path: Point[];
	cancel?: boolean;
	expect: {
		edit: null | { kind: 'add'; rect: Rect } | { kind: 'change'; id: string; rect: Rect };
		selected: string | null;
	};
}

export interface KeyVector {
	name: string;
	rect: Rect;
	key: string;
	shiftKey?: boolean;
	altKey?: boolean;
	expect: Rect;
}

export interface Vectors {
	version: number;
	tolerance: number;
	transform: TransformVector[];
	wheel: { name: string; deltaX: number; deltaY: number; factor: number }[];
	hits: { image: Size; scale: number; objects: BoxObject[]; cases: HitVector[] };
	gestures: GestureVector[];
	keyboard: {
		image: Size;
		cases: KeyVector[];
		create: { name: string; visible: Rect; expect: Rect }[];
	};
	wire: {
		name: string;
		original: Size;
		rect: Rect;
		expect: { x: number; y: number; width: number; height: number } | null;
	}[];
}

export const vectors = json as unknown as Vectors;
