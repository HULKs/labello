/**
 * The shared renderer palette (design-system.md, Annotation classes and Canvas
 * rendering). Annotate, Review and Inspect draw from one object built per
 * dataset revision, and the chrome's class chips read the same object, so a
 * chip and its mark cannot disagree. The overlay never reads CSS variables at
 * draw time.
 */

/** Default class colours in class order. Each passes the class colour rule. */
export const defaultClassColors = [
	'#ff9a2e',
	'#ff5fd2',
	'#ffe45c',
	'#7ccbff',
	'#ff7a6b',
	'#b49cff',
	'#4fe3e0',
	'#f7a8ff'
] as const;

/** Glyphs in fixed order. A class takes the glyph at its index modulo 8. */
export const glyphShapes = [
	'circle',
	'square',
	'triangle',
	'diamond',
	'invertedTriangle',
	'pentagon',
	'plus',
	'hexagon'
] as const;

export type GlyphShape = (typeof glyphShapes)[number];

export const halo = '#000000';
export const classInk = '#140e1a';

export function glyphFor(index: number): GlyphShape {
	return glyphShapes[((index % 8) + 8) % 8] as GlyphShape;
}

const round = (value: number) => Number(value.toFixed(2));

function polygon(sides: number, radius: number, rotation: number, cx = 7, cy = 7): string {
	const points = Array.from({ length: sides }, (_, index) => {
		const angle = rotation + (index * 2 * Math.PI) / sides;
		return `${round(cx + radius * Math.cos(angle))},${round(cy + radius * Math.sin(angle))}`;
	});
	return `M${points.join(' L')}Z`;
}

/**
 * Glyph outlines on a 14 × 14 grid, matching the prototypes. Draw them with
 * `vector-effect: non-scaling-stroke` so the halo stays in screen pixels.
 */
export const glyphPaths: Record<GlyphShape, string> = {
	circle: 'M2.24,7 a4.76,4.76 0 1,0 9.52,0 a4.76,4.76 0 1,0 -9.52,0Z',
	square: 'M2.91,2.91 h8.19 v8.19 h-8.19Z',
	triangle: 'M7,1.67 L11.62,9.67 L2.38,9.67Z',
	diamond: 'M7,1.76 L12.24,7 L7,12.24 L1.76,7Z',
	invertedTriangle: 'M2.38,4.33 L11.62,4.33 L7,12.33Z',
	pentagon: polygon(5, 5.2, -Math.PI / 2, 7, 7.4),
	plus: 'M5.4,2 h3.2 v3.4 h3.4 v3.2 h-3.4 v3.4 h-3.2 v-3.4 h-3.4 v-3.2 h3.4Z',
	hexagon: polygon(6, 5.2, 0)
};

/** Stroke forms in screen pixels (design-system.md, Strokes). State is form, never hue. */
export const strokeStyles = {
	saved: { stroke: 2, halo: 4, fillOpacity: 0.08, dash: [] },
	active: { stroke: 3, halo: 5, fillOpacity: 0.14, dash: [] },
	context: { stroke: 1.5, halo: 3.5, fillOpacity: 0, dash: [] },
	draft: { stroke: 2, halo: 4, fillOpacity: 0, dash: [8, 6] },
	suggested: { stroke: 2, halo: 4, fillOpacity: 0, dash: [8, 6] },
	guide: { stroke: 1.5, halo: 3.5, fillOpacity: 0, dash: [6, 6], color: '#efeaf3' },
	original: { stroke: 1.5, halo: 3.5, fillOpacity: 0, dash: [0, 5], lineCap: 'round' },
	suppressed: { stroke: 1.5, halo: 3.5, fillOpacity: 0, dash: [10, 3, 2, 3], color: '#a89fb4' }
} as const satisfies Record<
	string,
	{
		stroke: number;
		halo: number;
		fillOpacity: number;
		dash: readonly number[];
		color?: string;
		lineCap?: string;
	}
>;

export type StrokeStyle = keyof typeof strokeStyles;

export interface PaletteClassInput {
	id: string;
	name: string;
	/** `#RRGGBB` from the dataset configuration. Missing colours take the default. */
	color?: string;
}

export interface PaletteClass {
	id: string;
	name: string;
	index: number;
	color: string;
	glyph: GlyphShape;
}

export interface RendererPalette {
	classes: readonly PaletteClass[];
	byId: ReadonlyMap<string, PaletteClass>;
	halo: typeof halo;
	classInk: typeof classInk;
	strokes: typeof strokeStyles;
}

const hexColor = /^#[0-9a-f]{6}$/i;

/** Build once per dataset revision. Colours are lower case, glyphs follow class order. */
export function createRendererPalette(classes: readonly PaletteClassInput[]): RendererPalette {
	const entries = classes.map((input, index): PaletteClass => {
		const color =
			input.color && hexColor.test(input.color)
				? input.color.toLowerCase()
				: (defaultClassColors[index % 8] as string);
		return { id: input.id, name: input.name, index, color, glyph: glyphFor(index) };
	});
	return {
		classes: entries,
		byId: new Map(entries.map((entry) => [entry.id, entry])),
		halo,
		classInk,
		strokes: strokeStyles
	};
}
