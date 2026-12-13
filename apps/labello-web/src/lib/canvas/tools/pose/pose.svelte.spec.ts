import { flushSync } from 'svelte';
import { describe, expect, it } from 'vitest';
import { render } from 'vitest-browser-svelte';
import { createRendererPalette } from '#lib/design/palette.js';
import {
	poseScene,
	olderTemplate,
	comparisonOriginals,
	comparisonReview,
	goldenTemplate
} from '#lib/dev/pose/scenes.js';
import { poseVectors } from '../../golden/pose-vectors.js';
import { fitView, transformOf, visibleImageRect } from '../../transform.js';
import type { ToolFrame } from '../../types.js';
import ComparisonOverlay from '../../compare/ComparisonOverlay.svelte';
import ChangeList from '../../compare/ChangeList.svelte';
import { comparisonScene, type ChangeEntry } from '../../compare/scene.js';
import { PoseEditor } from './editor.svelte.js';
import PoseOverlay from './PoseOverlay.svelte';
import PosePointList from './PosePointList.svelte';
import { templateCatalog } from './template.js';

const palette = createRendererPalette([
	{ id: 'ball', name: 'Ball' },
	{ id: 'robot', name: 'Robot' }
]);
const { image, container } = poseVectors;
const transform = transformOf(fitView(container, image), container, image);
const frame: ToolFrame = {
	image,
	container,
	transform,
	visible: visibleImageRect(transform, container, image)
};

function editor(scene: Parameters<typeof poseScene>[0], canCreate = true) {
	const value = new PoseEditor({
		draft: poseScene(scene),
		classId: 'robot',
		canCreate,
		className: (id) => palette.byId.get(id)?.name
	});
	value.image = image;
	return value;
}

describe('pose renderer', () => {
	it('draws bones only between placed points and marks each state by form', async () => {
		const e = editor('golden');
		const { container: root } = await render(PoseOverlay, { editor: e, frame, palette });
		const b = root.querySelector('[data-pose-id="b"]')!;
		// b: nose visible, neck occluded, left hand absent, right hand unanswered.
		expect(b.querySelectorAll('[data-mark="edge"]')).toHaveLength(1);
		expect(b.querySelector('[data-slot="0"]')?.tagName).toBe('circle');
		expect(b.querySelector('[data-slot="1"]')?.getAttribute('data-state')).toBe('occluded');
		expect(b.querySelector('[data-slot="1"]')?.tagName).toBe('path');
		expect(b.querySelector('[data-slot="2"]')).toBeNull();
		expect(b.querySelector('[data-slot="3"]')).toBeNull();
		// Class colour over the always-black halo (A5).
		const point = b.querySelector('[data-slot="0"]')!;
		expect(point.getAttribute('fill')).toBe(palette.byId.get('robot')!.color);
		expect(point.getAttribute('stroke')).toBe('#000000');
		const edge = b.querySelector('[data-mark="edge"]')!;
		expect(edge.previousElementSibling?.getAttribute('stroke')).toBe('#000000');
		// Screen position through the one transform: image / 2.
		expect(Number(point.getAttribute('cx'))).toBeCloseTo(210, 6);
		// Context poses are drawn thinner, read-only.
		expect(root.querySelector('[data-pose-id="c"]')?.getAttribute('data-form')).toBe('context');
	});

	it('enlarges the active keypoint, names it and tags the skeleton', async () => {
		const e = editor('golden');
		e.select('a', 1);
		const { container: root } = await render(PoseOverlay, { editor: e, frame, palette });
		const active = root.querySelector('[data-active-point="1"] [data-mark="point"]')!;
		expect(active.getAttribute('r')).toBe('7');
		expect(active.getAttribute('fill')).toBe('#ffffff');
		expect(root.querySelector('[data-testid="point-tag"]')?.textContent?.trim()).toBe('Neck');
		expect(root.querySelector('[data-testid="skeleton-tag"]')?.textContent).toContain('Robot 1');
		e.selectSlot(2);
		flushSync();
		expect(root.querySelector('[data-testid="point-tag"]')?.textContent?.trim()).toBe(
			'Placing next: Left hand'
		);
	});

	it('draws suggested poses hollow with dashed bones', async () => {
		const e = editor('suggested');
		const { container: root } = await render(PoseOverlay, { editor: e, frame, palette });
		const b = root.querySelector('[data-pose-id="b"]')!;
		expect(b.getAttribute('data-form')).toBe('suggested');
		expect(b.querySelector('[data-slot="0"]')?.getAttribute('fill')).toBe('none');
		expect(b.querySelector('[data-mark="edge"]')?.getAttribute('stroke-dasharray')).toBe('6 4');
	});

	it('draws each pose with the template revision it pinned', async () => {
		const e = editor('pinned');
		const { container: root } = await render(PoseOverlay, { editor: e, frame, palette });
		const old = root.querySelector('[data-pose-id="old"]')!;
		// The older revision's two bones, including the tail the current one lacks.
		expect(
			[...old.querySelectorAll('[data-mark="edge"]')].map((edge) => edge.getAttribute('data-edge'))
		).toEqual(['0-1', '1-2']);
		expect(e.templateOf(e.draft.objects[0]!)).toBe(olderTemplate);
		const current = root.querySelector('[data-pose-id="new"]')!;
		expect(current.querySelectorAll('[data-mark="edge"]')).toHaveLength(2);
	});
});

describe('named point list', () => {
	it('lists every slot with its state and opens the active one', async () => {
		const e = editor('golden');
		e.select('b');
		const screen = await render(PosePointList, { editor: e, image, palette });
		const items = screen.container.querySelectorAll('li[data-slot-index]');
		expect([...items].map((item) => item.getAttribute('data-slot-state'))).toEqual([
			'positioned',
			'occluded',
			'absent',
			'unanswered'
		]);
		expect(items[3]?.getAttribute('aria-current')).toBe('true');
		await expect.element(screen.getByRole('meter')).toHaveAttribute('aria-valuenow', '3');
		await expect
			.element(screen.getByRole('button', { name: /Right hand/ }))
			.toHaveAttribute('aria-expanded', 'true');
		const answer = screen.getByRole('combobox', { name: 'Right hand answer' });
		await expect.element(answer).toHaveValue('unanswered');
		await answer.selectOptions('absent');
		expect(e.selected?.slots[3]).toEqual({ state: 'absent' });
	});

	it('offers Not present only for optional points and clears answers', async () => {
		const e = editor('golden');
		e.select('a', 1);
		const screen = await render(PosePointList, { editor: e, image, palette });
		await expect.element(screen.getByRole('option', { name: 'Not present' })).toBeDisabled();
		await screen.getByRole('button', { name: 'Clear answer' }).click();
		expect(e.selected?.slots[1]).toEqual({ state: 'unanswered' });
	});

	it('keeps recovered absences readable and clearable when new absences are blocked', async () => {
		const e = editor('golden');
		e.select('b', 2);
		e.absenceDisabledReason = 'Upgrade required';
		const screen = await render(PosePointList, { editor: e, image, palette });
		await expect.element(screen.getByRole('combobox')).toHaveValue('absent');
		await expect.element(screen.getByText('Upgrade required')).toBeVisible();
		await screen.getByRole('button', { name: 'Clear answer' }).click();
		expect(e.canMarkNotPresent).toBe(false);
		expect(e.answer(2, { state: 'absent' })).toBe(false);
		expect(e.selected?.slots[2]).toEqual({ state: 'unanswered' });
		e.absenceDisabledReason = undefined;
		await expect.element(screen.getByRole('option', { name: 'Not present' })).toBeEnabled();
		expect(e.markNotPresent()).toBe(true);
	});

	it('starts a new pose from the list: optional first point Not present (D10)', async () => {
		const e = editor('empty');
		const screen = await render(PosePointList, { editor: e, image, palette });
		await expect.element(screen.getByRole('heading', { name: 'New pose' })).toBeVisible();
		await screen.getByRole('combobox').selectOptions('absent');
		expect(e.draft.objects[0]?.slots[0]).toEqual({ state: 'absent' });
		expect(e.activeSlot).toBe(1);
		await screen.getByRole('combobox').selectOptions('positioned');
		expect(e.draft.objects[0]?.slots[1]).toEqual({
			state: 'positioned',
			point: { x: 800, y: 600 }
		});
	});

	it('keeps the existing coordinates when changing visibility and hides edits in read-only mode', async () => {
		const e = editor('golden');
		e.select('b', 0);
		const screen = await render(PosePointList, { editor: e, image, palette });
		const answer = screen.getByRole('combobox', { name: 'Nose answer' });
		await answer.selectOptions('occluded');
		expect(e.selected?.slots[0]).toEqual({ state: 'occluded', point: { x: 420, y: 400 } });
		e.readOnly = true;
		await expect.element(answer).not.toBeInTheDocument();
		await expect
			.element(screen.getByRole('button', { name: 'Clear answer' }))
			.not.toBeInTheDocument();
		await expect.element(screen.getByRole('meter')).toHaveAttribute('aria-valuenow', '3');
	});

	it('shows an explicit link for a pose with provenance', async () => {
		const e = editor('pinned');
		e.select('new');
		const screen = await render(PosePointList, { editor: e, image, palette });
		await expect
			.element(screen.getByTestId('pose-link'))
			.toHaveTextContent('Linked to Robot 1 box in Robot boxes');
	});
});

describe('comparison renderer', () => {
	const scene = comparisonScene(
		{ originals: comparisonOriginals, review: comparisonReview },
		{ original: image, templates: templateCatalog([goldenTemplate]) },
		(id) => palette.byId.get(id)?.name
	);

	it('draws proposed, original and overlay views', async () => {
		const screen = await render(ComparisonOverlay, { scene, mode: 'overlay', frame, palette });
		const root = screen.container;
		const ghosts = [...root.querySelectorAll('[data-ghost="true"]')].map((g) =>
			g.getAttribute('data-compare-id')
		);
		expect(ghosts.sort()).toEqual(['p1', 'r1', 'r3']);
		expect(root.querySelector('[data-layer="proposed"][data-compare-id="r3"]')).toBeNull();
		expect(
			root
				.querySelector('[data-ghost="true"][data-compare-id="r1"] [data-mark="outline"]')
				?.getAttribute('stroke-dasharray')
		).toBe('0.1 5');
		await screen.rerender({ scene, mode: 'original', frame, palette });
		expect(root.querySelectorAll('[data-layer="proposed"]')).toHaveLength(0);
		expect(root.querySelector('[data-compare-id="r2"]')).toBeNull();
		expect(root.querySelector('[data-compare-id="r3"]')).not.toBeNull();
		await screen.rerender({ scene, mode: 'proposed', frame, palette });
		expect(root.querySelectorAll('[data-layer="original"]')).toHaveLength(0);
		expect(root.querySelector('[data-compare-id="r2"]')).not.toBeNull();
	});

	it('draws the original and the proposed pose for a same-ID disposition correction', async () => {
		const pose = (noseX: number) => ({
			kind: 'pose' as const,
			templateRevision: goldenTemplate.revision,
			slots: [
				{ state: 'positioned' as const, x: noseX, y: 0.3 },
				{ state: 'positioned' as const, x: 0.3, y: 0.4 },
				{ state: 'absent' as const },
				{ state: 'unanswered' as const }
			]
		});
		const corrected = comparisonScene(
			{
				originals: [{ annotationId: 's1', classId: 'robot', version: 3, geometry: pose(0.3) }],
				review: {
					changes: [
						{
							kind: 'disposition',
							objectGroupId: 'g1',
							expectedVersion: 1,
							replacement: { kind: 'skeleton', geometry: pose(0.34) }
						}
					],
					proposal: [{ annotationId: 's1', classId: 'robot', geometry: pose(0.34) }],
					dispositions: [{ objectGroupId: 'g1', version: 1, status: { kind: 'pending' } }]
				}
			},
			{ original: image, templates: templateCatalog([goldenTemplate]) },
			(id) => palette.byId.get(id)?.name
		);
		const screen = await render(ComparisonOverlay, {
			scene: corrected,
			mode: 'overlay',
			frame,
			palette
		});
		const root = screen.container;
		expect(root.querySelector('[data-ghost="true"][data-compare-id="s1"]')).not.toBeNull();
		expect(root.querySelector('[data-layer="proposed"][data-compare-id="s1"]')).not.toBeNull();
	});

	it('lists changes with words and named Show buttons', async () => {
		const shown: string[] = [];
		const screen = await render(ChangeList, {
			scene,
			onShow: (change: ChangeEntry) => shown.push(change.objectId ?? '')
		});
		await expect.element(screen.getByRole('heading', { name: /Changes/ })).toBeVisible();
		expect(screen.container.querySelectorAll('li[data-change-kind]')).toHaveLength(4);
		await expect.element(screen.getByText('Height 372 → 404 px')).toBeInTheDocument();
		await screen.getByRole('button', { name: 'Show Robot 3' }).click();
		expect(shown).toEqual(['p1']);
	});
});
