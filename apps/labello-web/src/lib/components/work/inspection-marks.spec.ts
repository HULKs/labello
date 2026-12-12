import { expect, it } from 'vitest';
import type { InspectionAnnotations } from '#lib/api/contract.js';
import { inspectionLabels, inspectionMarks, tagHeight } from './inspection-marks.js';

type Mark = InspectionAnnotations['items'][number];
const image = { width: 800, height: 400 };
const frame = {
	image,
	container: { width: 400, height: 240 },
	visible: { x: 0, y: 0, ...image },
	transform: { scale: 0.5, offsetX: 0, offsetY: 20 }
};
const box: Mark = {
	annotationId: 'box',
	objectGroupId: 'robot-1',
	workflowId: 'boxes',
	classId: 'robot',
	geometry: { type: 'bounding_box', geometry: { x: 0.25, y: 0, width: 0.5, height: 0.75 } }
};
const pose: Mark = {
	...box,
	annotationId: 'pose',
	workflowId: 'poses',
	edges: [
		{ from: 'head', to: 'foot' },
		{ from: 'foot', to: 'missing' }
	],
	geometry: {
		type: 'skeleton',
		geometry: {
			keypoints: [
				{ name: 'hand', state: 'absent' },
				{ name: 'foot', state: 'hidden', point: { x: 0.5, y: 0.5 } },
				{ name: 'head', state: 'visible', point: { x: 0.4, y: 0.25 } }
			]
		}
	}
};

it('projects committed named points into the saved pose renderer in original pixels', () => {
	const items = inspectionMarks([pose, box], image);
	expect(items).toEqual([
		{ mark: box, rect: { x: 200, y: 0, width: 400, height: 300 } },
		{
			mark: pose,
			pose: {
				slots: [
					{ state: 'absent' },
					{ state: 'occluded', point: { x: 400, y: 200 } },
					{ state: 'positioned', point: { x: 320, y: 100 } }
				],
				edges: [[2, 1]]
			}
		}
	]);
});

it('flips the shared label below a box at the top and follows its pose when the box is hidden', () => {
	const items = inspectionMarks([pose, box], image);
	const labels = inspectionLabels(items, frame);
	expect(labels).toHaveLength(1);
	expect(labels[0]).toMatchObject({ mark: box, left: 100 });
	expect(labels[0]!.top).toBeGreaterThan(170);
	expect(labels[0]!.top + tagHeight).toBeLessThanOrEqual(frame.container.height);
	const [label] = inspectionLabels(inspectionMarks([pose], image), frame);
	expect(label).toMatchObject({ mark: pose, left: 200 });
	expect(label!.top + tagHeight).toBeLessThan(120);
});

it('anchors to a visible point at high zoom without pinning offscreen labels to the viewport', () => {
	const items = inspectionMarks([pose, box], image);
	const zoomed = { ...frame, transform: { scale: 24, offsetX: -7480, offsetY: -2280 } };
	expect(inspectionLabels(items, zoomed)).toMatchObject([{ mark: pose, left: 200 }]);
	expect(
		inspectionLabels(items, { ...zoomed, transform: { scale: 24, offsetX: 0, offsetY: 0 } })
	).toEqual([]);
});
