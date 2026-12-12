import type { InspectionAnnotations } from '#lib/api/contract.js';
import { clamp, fromWireBox, type Rect, type Size } from '#lib/canvas/geometry.js';
import { slotFromWire } from '#lib/canvas/tools/pose/codec.js';
import { hasPoint, unansweredSlot, type PoseSlot } from '#lib/canvas/tools/pose/model.js';
import type { PoseTemplate } from '#lib/canvas/tools/pose/template.js';
import { imageToScreen, rectToScreen } from '#lib/canvas/transform.js';
import type { ToolFrame } from '#lib/canvas/types.js';

type Mark = InspectionAnnotations['items'][number];
type Pose = { slots: PoseSlot[] } & Pick<PoseTemplate, 'edges'>;
type Item = { mark: Mark; rect: Rect } | { mark: Mark; pose: Pose };

function poseGeometry(mark: Mark, image: Size): Pose | undefined {
	if (mark.geometry.type !== 'skeleton') return;
	const { keypoints } = mark.geometry.geometry;
	const indices = new Map(keypoints.map(({ name }, index) => [name, index]));
	const edges = (mark.edges ?? []).flatMap((edge) => {
		const from = indices.get(edge.from);
		const to = indices.get(edge.to);
		return from !== undefined && to !== undefined ? [[from, to] as const] : [];
	});
	const slots = keypoints.map(({ state, point }) => {
		if (state === 'absent') return { state: 'absent' } as const;
		if (!point) return unansweredSlot;
		return (
			slotFromWire(
				{ state: state === 'hidden' ? 'occluded' : 'positioned', x: point.x, y: point.y },
				image
			) ?? unansweredSlot
		);
	});
	return { slots, edges };
}

/** Convert the committed projection once in original pixels, independent of pan and zoom. */
export function inspectionMarks(marks: Mark[], image: Size): Item[] {
	const boxes: Item[] = [];
	const poses: Item[] = [];
	for (const mark of marks) {
		if (mark.geometry.type === 'bounding_box') {
			const rect = fromWireBox(mark.geometry.geometry, image);
			if (rect) boxes.push({ mark, rect });
		} else {
			const pose = poseGeometry(mark, image);
			if (pose) poses.push({ mark, pose });
		}
	}
	// Boxes go behind keypoints and take priority for a shared label.
	return [...boxes, ...poses];
}

export const tagHeight = 20;

function anchor(item: Item, frame: ToolFrame) {
	const { width, height } = frame.container;
	if ('rect' in item) {
		const rect = rectToScreen(item.rect, frame.transform);
		const right = rect.x + rect.width;
		const bottom = rect.y + rect.height;
		if (right < 0 || rect.x > width || bottom < 0 || rect.y > height) return;
		// Zoomed past every edge: prefer the group's visible keypoint, if any.
		if (rect.x < 0 && right > width && rect.y < 0 && bottom > height) return;
		return { x: rect.x, y: rect.y, bottom, gap: 2 };
	}
	for (const slot of item.pose.slots) {
		if (!hasPoint(slot)) continue;
		const { x, y } = imageToScreen(slot.point, frame.transform);
		if (x >= 0 && x <= width && y >= 0 && y <= height) return { x, y, bottom: y, gap: 9 };
	}
}

export function inspectionLabels(items: Item[], frame: ToolFrame) {
	const used = new Set<string>();
	const { width, height } = frame.container;
	return items.flatMap((item) => {
		const { mark } = item;
		if (mark.objectGroupId && used.has(mark.objectGroupId)) return [];
		const at = anchor(item, frame);
		if (!at || height < tagHeight) return [];
		if (mark.objectGroupId) used.add(mark.objectGroupId);
		let top = at.y - tagHeight - at.gap;
		if (top < 0) top = at.bottom + at.gap;
		if (top + tagHeight > height) top = at.y + at.gap;
		return [
			{
				mark,
				left: clamp(Math.round(at.x), 0, width),
				top: clamp(Math.round(top), 0, height - tagHeight)
			}
		];
	});
}
