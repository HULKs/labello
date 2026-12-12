import { thumbHashToRGBA } from 'thumbhash';
import type { InspectionTile } from '#lib/api/contract.js';
import { glyphPaths, defaultClassColors, type RendererPalette } from '#lib/design/palette.js';

// Limit placeholder decoding to a small part of each frame. Fast thumbnails
// and offscreen tiles cancel their queued work before it runs.
const pending = new Set<() => void>();
let frame: number | undefined;
function paint() {
	const until = performance.now() + 2;
	for (const draw of pending) {
		pending.delete(draw);
		draw();
		if (performance.now() >= until) break;
	}
	frame = pending.size ? requestAnimationFrame(paint) : undefined;
}

export function drawPlaceholder(canvas: HTMLCanvasElement, hash: number[]) {
	const draw = () => {
		const { w, h, rgba } = thumbHashToRGBA(hash);
		canvas.width = w;
		canvas.height = h;
		canvas.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
	};
	pending.add(draw);
	frame ??= requestAnimationFrame(paint);
	return () => {
		pending.delete(draw);
	};
}

type Preview = NonNullable<InspectionTile['preview']>;
/** Rasterize once at thumbnail resolution. Use the actual decoded aspect ratio
 * and the same contain box as the image, including portrait letterboxing. */
export function rasterize(
	canvas: HTMLCanvasElement,
	image: HTMLImageElement,
	preview: Preview,
	palette: RendererPalette
) {
	const ctx = canvas.getContext('2d');
	if (!ctx || !image.naturalWidth) return;
	const w = (canvas.width = image.naturalWidth),
		h = (canvas.height = image.naturalHeight);
	const unit = Math.max(w, h) / 180;
	ctx.lineJoin = 'round';
	for (const mark of preview.marks) {
		const entry = palette.byId.get(mark.classId);
		const color = entry?.color ?? defaultClassColors[0];
		const outline = new Path2D();
		let anchor: number[] | undefined;
		if (mark.kind === 'box') {
			const [x, y, width, height] = mark.bounds;
			outline.rect(x! * w, y! * h, width! * w, height! * h);
			anchor = [x! * w, y! * h];
		} else {
			for (const [a, b] of mark.edges) {
				const from = mark.points[a!],
					to = mark.points[b!];
				if (!from || !to) continue;
				outline.moveTo(from[0] * w, from[1] * h);
				outline.lineTo(to[0] * w, to[1] * h);
			}
		}
		ctx.strokeStyle = palette.halo;
		ctx.lineWidth = 2.2 * unit;
		ctx.stroke(outline);
		ctx.strokeStyle = color;
		ctx.lineWidth = 1.1 * unit;
		ctx.stroke(outline);
		if (mark.kind === 'pose')
			for (const [x, y, visible] of mark.points) {
				anchor ??= [x * w, y * h - 5 * unit];
				ctx.beginPath();
				ctx.arc(x * w, y * h, 1.65 * unit, 0, Math.PI * 2);
				ctx.fillStyle = visible ? color : palette.halo;
				ctx.fill();
				ctx.strokeStyle = visible ? palette.halo : color;
				ctx.lineWidth = unit;
				ctx.stroke();
			}
		if (anchor) {
			ctx.save();
			ctx.translate(anchor[0]!, anchor[1]!);
			ctx.scale(unit * 0.56, unit * 0.56);
			ctx.translate(-7, -7);
			const glyph = new Path2D(glyphPaths[entry?.glyph ?? 'circle']);
			ctx.strokeStyle = palette.halo;
			ctx.lineWidth = 3;
			ctx.stroke(glyph);
			ctx.fillStyle = color;
			ctx.fill(glyph);
			ctx.restore();
		}
	}
}
