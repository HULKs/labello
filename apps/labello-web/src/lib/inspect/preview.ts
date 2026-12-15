import { diamondPath, poseForms } from '#lib/canvas/tools/pose/pose-forms.js';
import { thumbHashToAverageRGBA, thumbHashToRGBA } from 'thumbhash';
import type { InspectionTile } from '#lib/api/contract.js';
import { defaultClassColors, type RendererPalette } from '#lib/design/palette.js';

// Paint the average color without waiting for a frame or a full decode.
export function placeholderColor(hash: number[] | Uint8Array) {
	const { r, g, b, a } = thumbHashToAverageRGBA(hash);
	return `rgb(${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(b * 255)} / ${a})`;
}

// Spend a bounded part of each frame on visible tiles before overscan. Retain
// decoded pixels only as long as their catalog page owns the hash.
const decoded = new WeakMap<number[] | Uint8Array, ImageData>();
const visible = new Set<() => void>();
const around = new Set<() => void>();
let frame: number | undefined;
function paint() {
	const until = performance.now() + 3;
	for (const pending of [visible, around]) {
		for (const draw of pending) {
			pending.delete(draw);
			draw();
			if (performance.now() >= until) {
				frame = requestAnimationFrame(paint);
				return;
			}
		}
	}
	frame = undefined;
}

export function drawPlaceholder(
	canvas: HTMLCanvasElement,
	hash: number[] | Uint8Array,
	priority: boolean
) {
	const draw = () => {
		let pixels = decoded.get(hash);
		if (!pixels) {
			const { w, h, rgba } = thumbHashToRGBA(hash);
			if (!w || !h) return;
			pixels = new ImageData(new Uint8ClampedArray(rgba), w, h);
			decoded.set(hash, pixels);
		}
		canvas.width = pixels.width;
		canvas.height = pixels.height;
		canvas.getContext('2d')?.putImageData(pixels, 0, 0);
	};
	if (decoded.has(hash)) {
		draw();
		return;
	}
	const pending = priority ? visible : around;
	pending.add(draw);
	frame ??= requestAnimationFrame(paint);
	return () => {
		pending.delete(draw);
	};
}

type Preview = NonNullable<InspectionTile['preview']>;
/** Draw in CSS pixels over the contained image. Each tile has one surface
 * even when a preview uses the full point and edge budget. */
export function rasterize(
	canvas: HTMLCanvasElement,
	image: HTMLImageElement,
	preview: Preview,
	palette: RendererPalette,
	{ width, height }: Pick<DOMRectReadOnly, 'width' | 'height'>,
	dpr: number
) {
	const ctx = canvas.getContext('2d');
	if (!ctx || !image.naturalWidth || !width || !height) return;
	canvas.width = Math.round(width * dpr);
	canvas.height = Math.round(height * dpr);
	ctx.scale(canvas.width / width, canvas.height / height);
	const fit = Math.min(width / image.naturalWidth, height / image.naturalHeight);
	const w = image.naturalWidth * fit;
	const h = image.naturalHeight * fit;
	ctx.translate((width - w) / 2, (height - h) / 2);
	ctx.beginPath();
	ctx.rect(0, 0, w, h);
	ctx.clip();

	const stroke = (path: Path2D, color: string, line: number, halo: number) => {
		ctx.strokeStyle = palette.halo;
		ctx.lineWidth = halo;
		ctx.stroke(path);
		ctx.strokeStyle = color;
		ctx.lineWidth = line;
		ctx.stroke(path);
	};

	// A full two-pixel color stroke over a black rim remains legible even
	// when the background alternates between bright and dark details.
	const outline = palette.strokes.saved;
	const pose = poseForms.context;
	// As in the open image, boxes stay behind keypoints regardless of wire order.
	for (const mark of preview.marks) {
		if (mark.kind !== 'box') continue;
		const [x, y, width, height] = mark.bounds;
		const path = new Path2D();
		path.rect(x! * w, y! * h, width! * w, height! * h);
		stroke(
			path,
			palette.byId.get(mark.classId)?.color ?? defaultClassColors[0],
			outline.stroke,
			outline.halo
		);
	}
	for (const mark of preview.marks) {
		if (mark.kind !== 'pose') continue;
		const color = palette.byId.get(mark.classId)?.color ?? defaultClassColors[0];
		const bones = new Path2D();
		for (const [a, b] of mark.edges) {
			const from = mark.points[a!],
				to = mark.points[b!];
			if (!from || !to) continue;
			bones.moveTo(from[0] * w, from[1] * h);
			bones.lineTo(to[0] * w, to[1] * h);
		}
		stroke(bones, color, outline.stroke, outline.halo);
	}
	// A second pose's bones must not cover an earlier pose's keypoints.
	for (const mark of preview.marks) {
		if (mark.kind !== 'pose') continue;
		const color = palette.byId.get(mark.classId)?.color ?? defaultClassColors[0];
		for (const [x, y, visible] of mark.points) {
			if (!visible) {
				stroke(new Path2D(diamondPath(x * w, y * h, pose.diamond)), color, 2, 4);
				continue;
			}
			ctx.beginPath();
			ctx.arc(x * w, y * h, pose.radius, 0, Math.PI * 2);
			ctx.strokeStyle = palette.halo;
			ctx.lineWidth = 3;
			ctx.stroke();
			ctx.fillStyle = color;
			ctx.fill();
		}
	}
}
