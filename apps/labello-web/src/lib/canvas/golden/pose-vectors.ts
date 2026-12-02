/**
 * Typed access to the pose golden vectors. The JSON is the source; the
 * reducer, editor and Playwright suites read it through these names.
 */
import type { EditorSlot, EditorTemplate } from '#lib/api/contract.js';
import type { Point, Size } from '../geometry.js';
import type { PointerKind } from '../hit-tolerance.js';
import type { PoseObject } from '../tools/pose/model.js';
import json from './pose-geometry.json';

export type PoseHitExpectation =
	{ kind: 'point'; id: string; index: number } | { kind: 'place' | 'none' };

export interface PoseHitVector {
	name: string;
	selected: string | null;
	point: Point;
	pointer: PointerKind;
	canPlace: boolean;
	expect: PoseHitExpectation;
}

/** One step of slot entry: what a person does, in the order they do it. */
export type PoseStep =
	{ select: number } | { place: Point } | { absent: true } | { occlude: true } | { clear: true };

export interface PoseSequence {
	name: string;
	steps: PoseStep[];
	/** `slots: null`: no pose is created. */
	expect: { slots: EditorSlot[] | null; active: number | null };
}

export interface PoseVectors {
	version: number;
	image: Size;
	container: Size;
	template: EditorTemplate;
	labels: Record<string, string>;
	poses: PoseObject[];
	hits: PoseHitVector[];
	sequences: PoseSequence[];
}

export const poseVectors = json as unknown as PoseVectors;
