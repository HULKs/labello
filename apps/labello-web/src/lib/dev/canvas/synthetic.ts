/**
 * Synthetic frames and scenes for the canvas harness. No real image or
 * dataset is involved: a drawn pitch stands in for a camera frame, served
 * through the real image loader with the server's preview headers.
 */
import type { Size } from '#lib/canvas/geometry.js';
import type { ImageFetch } from '#lib/canvas/image-source.svelte.js';
import type { BoxDraft, BoxObject, BoxRole } from '#lib/canvas/tools/box/model.js';

export const harnessClasses = [
	{ id: 'ball', name: 'Ball' },
	{ id: 'robot', name: 'Robot' },
	{ id: 'goal-post', name: 'Goal post' },
	{ id: 'penalty-spot', name: 'Penalty spot' }
];

async function drawPitch(size: Size, seed: number): Promise<Blob> {
	const canvas = new OffscreenCanvas(size.width, size.height);
	const context = canvas.getContext('2d')!;
	const sky = context.createLinearGradient(0, 0, 0, size.height);
	sky.addColorStop(0, '#2f6b3a');
	sky.addColorStop(1, '#1f4f2a');
	context.fillStyle = sky;
	context.fillRect(0, 0, size.width, size.height);
	// Mowing stripes and the lines, scaled with the frame so preview and original agree.
	const unit = size.width / 1600;
	for (let stripe = 0; stripe < 12; stripe += 1) {
		context.fillStyle = stripe % 2 ? 'rgb(255 255 255 / 0.035)' : 'rgb(0 0 0 / 0.04)';
		context.fillRect((stripe * size.width) / 12, 0, size.width / 12, size.height);
	}
	context.strokeStyle = '#e9efe6';
	context.lineWidth = 6 * unit;
	context.strokeRect(80 * unit, 120 * unit, size.width - 160 * unit, size.height - 200 * unit);
	context.beginPath();
	context.moveTo(size.width / 2, 120 * unit);
	context.lineTo(size.width / 2, size.height - 80 * unit);
	context.stroke();
	context.beginPath();
	context.arc(size.width / 2, size.height / 2 + 20 * unit, 150 * unit, 0, Math.PI * 2);
	context.stroke();
	// A few robots and a ball, varied by seed so repeated claims are different frames.
	let state = seed * 9301 + 49297;
	const random = () => (state = (state * 9301 + 49297) % 233280) / 233280;
	for (let robot = 0; robot < 5; robot += 1) {
		const x = (160 + random() * 1280) * unit;
		const y = (300 + random() * 700) * unit;
		context.fillStyle = '#d8d8d2';
		context.fillRect(x, y, 70 * unit, 150 * unit);
		context.fillStyle = '#26262a';
		context.fillRect(x + 12 * unit, y + 18 * unit, 46 * unit, 20 * unit);
	}
	context.fillStyle = '#f4f4f0';
	context.beginPath();
	context.arc(
		(400 + random() * 800) * unit,
		(500 + random() * 400) * unit,
		18 * unit,
		0,
		Math.PI * 2
	);
	context.fill();
	return canvas.convertToBlob({ type: 'image/png' });
}

/**
 * Serves the Data Saver preview at `previewScale` of the original and the
 * original detail at full size, with the headers the server sends.
 */
export function syntheticFetch(original: Size, previewScale = 0.5): ImageFetch {
	const cache = new Map<string, Promise<Blob>>();
	const blob = (size: Size, seed: number) => {
		const key = `${size.width}x${size.height}:${seed}`;
		if (!cache.has(key)) cache.set(key, drawPitch(size, seed));
		return cache.get(key)!;
	};
	return async (url) => {
		const seed = Number(/images\/frame-(\d+)/.exec(url)?.[1] ?? 0) % 8;
		const detail = url.endsWith('/detail');
		const preview = {
			width: Math.max(1, Math.round(original.width * previewScale)),
			height: Math.max(1, Math.round(original.height * previewScale))
		};
		const size = detail ? original : preview;
		const body = await blob(size, seed);
		return new Response(body, {
			headers: {
				'content-type': 'image/png',
				'content-length': String(body.size),
				'x-image-width': String(size.width),
				'x-image-height': String(size.height),
				'x-original-width': String(original.width),
				'x-original-height': String(original.height)
			}
		});
	};
}

/** A deterministic scene of `count` boxes spread over the image. */
export function denseScene(count: number, image: Size, seed = 1): BoxDraft {
	let state = seed;
	const random = () => (state = (state * 16807) % 2147483647) / 2147483647;
	const roles: BoxRole[] = ['editable', 'editable', 'editable', 'suggested', 'context'];
	const objects: BoxObject[] = Array.from({ length: count }, (_, index) => {
		const width = 20 + random() * image.width * 0.08;
		const height = 20 + random() * image.height * 0.12;
		return {
			id: `obj-${index}`,
			classId: harnessClasses[index % harnessClasses.length]!.id,
			role: roles[index % roles.length]!,
			version: 1,
			rect: {
				x: random() * (image.width - width),
				y: random() * (image.height - height),
				width,
				height
			}
		};
	});
	return { objects };
}

/** A small, readable scene for manual checks and screenshots. */
export function sampleScene(image: Size): BoxDraft {
	const u = image.width / 1600;
	const v = image.height / 1200;
	const box = (
		id: string,
		classId: string,
		role: BoxRole,
		x: number,
		y: number,
		w: number,
		h: number
	): BoxObject => ({
		id,
		classId,
		role,
		version: role === 'suggested' ? undefined : 1,
		rect: { x: x * u, y: y * v, width: w * u, height: h * v }
	});
	return {
		objects: [
			box('robot-1', 'robot', 'editable', 470, 330, 212, 404),
			box('robot-2', 'robot', 'suggested', 980, 420, 160, 330),
			box('ball-1', 'ball', 'editable', 760, 820, 56, 56),
			box('post-1', 'goal-post', 'context', 1430, 140, 40, 260),
			box('spot-1', 'penalty-spot', 'context', 300, 640, 40, 30)
		]
	};
}
