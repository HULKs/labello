/**
 * Stroke forms for poses (design-system.md, Skeletons and Strokes). Sizes
 * are screen pixels at every zoom. The form carries the state; the class
 * colour never changes, and every mark sits on the always-black halo (A3).
 */
export type PoseForm = 'saved' | 'active' | 'context' | 'suggested' | 'original';

export const poseForms = {
	saved: { edge: 2.5, edgeHalo: 4.5, radius: 5, diamond: 10, dash: undefined },
	active: { edge: 2.5, edgeHalo: 4.5, radius: 5, diamond: 10, dash: undefined },
	context: { edge: 1.5, edgeHalo: 3.5, radius: 3.5, diamond: 8, dash: undefined },
	suggested: { edge: 2.5, edgeHalo: 4.5, radius: 5, diamond: 10, dash: '6 4' },
	original: { edge: 1.5, edgeHalo: 3.5, radius: 3.5, diamond: 8, dash: '0 5' }
} as const satisfies Record<
	PoseForm,
	{ edge: number; edgeHalo: number; radius: number; diamond: number; dash: string | undefined }
>;

export function diamondPath(x: number, y: number, size: number): string {
	const h = size / 2;
	const f = (value: number) => Number(value.toFixed(2));
	return `M${f(x)},${f(y - h)}L${f(x + h)},${f(y)}L${f(x)},${f(y + h)}L${f(x - h)},${f(y)}Z`;
}
