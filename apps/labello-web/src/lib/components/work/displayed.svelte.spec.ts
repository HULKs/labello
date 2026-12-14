import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { createLabelloApi } from '#lib/api/client.js';
import {
	recordedCapabilities,
	type AnnotationCommand,
	type CapabilityManifest,
	type WorkKind,
	type WorkspaceItem
} from '#lib/api/contract.js';
import { decodeDatasetSchema } from '#lib/api/dataset-schema.js';
import { scenarioFetch } from '#lib/dev/scenario-fetch.js';
import { scenarioCsrfToken } from '#lib/dev/scenarios.js';
import { workbenchSchema } from '#lib/dev/workbench.js';
import { actionCopy, canvas as canvasCopy, guide, workspace } from '#lib/strings/en.js';
import { MemoryDrafts } from '#lib/test/memory-drafts.js';
import WithActions from '#lib/test/WithActions.svelte';
import { WorkCoordinator } from '#lib/work/coordinator.svelte.js';
import type { WorkspaceReads } from '#lib/work/workspace-data.svelte.js';
import WorkWorkspace from './WorkWorkspace.svelte';

const reads = {
	schema: { data: decodeDatasetSchema(workbenchSchema), isError: false },
	capabilities: { data: recordedCapabilities as unknown as CapabilityManifest },
	progress: { data: undefined, isError: false }
};

/** The workspace on a workbench workflow. Images in `held` wait for `release`. */
async function mount(
	taskId: string,
	held: string[] = [],
	project?: (item: WorkspaceItem) => WorkspaceItem,
	data: WorkspaceReads = reads,
	variant: WorkspaceItem['variant'] = 'objects',
	kind: WorkKind = 'annotation'
) {
	const fetch = scenarioFetch('workbench');
	const sent: AnnotationCommand[] = [];
	let release!: () => void;
	const gate = new Promise<void>((open) => (release = open));
	let paused = false;
	const api = createLabelloApi({
		fetch: async (request) => {
			if (request.url.endsWith('/work/command'))
				sent.push((await request.clone().json()) as AnnotationCommand);
			if (paused && request.url.endsWith('/work/display')) await gate;
			const response = await fetch(request);
			if (project && request.url.endsWith('/work/display') && response.ok) {
				return Response.json(project((await response.json()) as WorkspaceItem));
			}
			return response;
		},
		csrfToken: () => scenarioCsrfToken
	});
	const imageFetch = async (url: string, init: { signal: AbortSignal }) => {
		if (held.some((id) => url.includes(`/${id}/`))) await gate;
		return fetch(new Request(new URL(url, location.origin), init));
	};
	const drafts = new MemoryDrafts();
	const work = new WorkCoordinator(api, { drafts: () => drafts, channel: () => undefined });
	const selection = { datasetId: 'robots', taskId, variant, kind };
	work.follow(selection, 'annotator');
	work.start(selection);
	await page.viewport(kind === 'review' ? 1024 : 1440, 900);
	await render(WithActions, {
		component: WorkWorkspace,
		inner: { work, kind, datasetId: 'robots', reads: data, selection, imageFetch },
		search: false
	});
	return { work, sent, release, pauseDisplay: () => (paused = true) };
}

const decide = () => page.getByRole('button', { name: actionCopy.confirmAndNext.label });
const picture = () => page.getByRole('application', { name: canvasCopy.label });

async function moveBox() {
	await expect.element(picture()).toHaveAccessibleDescription(/Arrow keys move/);
	(picture().element() as HTMLElement).focus();
	await userEvent.keyboard('{ArrowRight}');
}

beforeEach(() => sessionStorage.clear());

describe('decisions are made on what is displayed', () => {
	it('keeps the previous boxes with their image and blocks edits and decisions until decode', async () => {
		const { work, sent, release } = await mount('robot-boxes', ['frame-2']);
		await expect.element(decide()).toHaveAttribute('aria-disabled', 'false');
		await userEvent.keyboard('i');
		const image = picture().element().querySelector('img');
		const first = image?.src;
		await userEvent.keyboard(' ');
		await vi.waitFor(() =>
			expect(work.view.kind === 'claimed' && work.view.displayed && work.view.item.imageId).toBe(
				'frame-2'
			)
		);
		await vi.waitFor(() => expect(work.draft?.recovery).toBe('done'));
		// frame-1 is still the picture: nothing of frame-2 may be drawn or decided.
		expect(image?.isConnected).toBe(true);
		expect(image?.src).toBe(first);
		await expect.element(page.getByText(canvasCopy.loading)).not.toBeInTheDocument();
		await expect.element(decide()).toHaveAttribute('aria-disabled', 'true');
		await expect
			.element(decide())
			.toHaveAccessibleDescription(new RegExp(workspace.unavailable.opening));
		const item = page.getByTestId('work-item');
		await expect.element(item).toHaveAttribute('data-image', 'frame-1');
		const box = (id: string) => picture().element().querySelector(`[data-object-id="${id}"]`);
		expect(box('robot-1')).not.toBeNull();
		expect(box('robot-2')).not.toBeNull();
		expect(box('prediction-1')).toBeNull();
		await expect.element(page.getByTestId('box-handles')).not.toBeInTheDocument();
		(picture().element() as HTMLElement).focus();
		await userEvent.keyboard('{ArrowRight}');
		expect(work.draft?.local).toEqual(work.draft?.original);
		await expect
			.element(page.getByText('90% confidence', { exact: false }))
			.not.toBeInTheDocument();
		await userEvent.keyboard(' ');
		await userEvent.keyboard('a');
		await userEvent.keyboard('d');
		await userEvent.keyboard('s');
		expect(sent).toHaveLength(1);

		release();
		await expect.element(page.getByText('90% confidence', { exact: false })).toBeVisible();
		await expect.element(decide()).toHaveAttribute('aria-disabled', 'false');
		await expect.element(item).toHaveAttribute('data-image', 'frame-2');
		expect(box('robot-1')).toBeNull();
		expect(box('robot-2')).toBeNull();
		expect(box('prediction-1')).not.toBeNull();
		const next = picture().element().querySelector('img');
		expect(next?.src).not.toBe(first);
		expect(next?.complete).toBe(true);
		expect(next?.naturalWidth).toBeGreaterThan(0);
	});

	it('draws the exact linked pose only after its box is visible and drops it on navigation', async () => {
		const { release } = await mount('robot-boxes', ['frame-1'], (item) => {
			if (!item.editor || item.imageId !== 'frame-1') return item;
			const box = item.editor.annotations.find((entry) => entry.annotationId === 'robot-1')!;
			const linked = {
				boxAnnotationId: box.annotationId,
				boxVersion: box.version,
				skeletonAnnotationId: 'linked-pose',
				skeletonVersion: 3,
				keypoints: [
					{ name: 'nose', slot: { state: 'positioned' as const, x: 0.2, y: 0.3 } },
					{ name: 'tail', slot: { state: 'occluded' as const, x: 0.4, y: 0.5 } }
				],
				edges: [['nose', 'tail']]
			};
			return {
				...item,
				editor: {
					...item.editor,
					companionGuides: [
						{ ...linked, skeletonAnnotationId: 'old-pose', boxVersion: box.version + 1 },
						linked
					]
				}
			};
		});
		const overlay = page.getByTestId('companion-pose');
		await expect.element(decide()).toHaveAttribute('aria-disabled', 'true');
		await expect.element(overlay).not.toBeInTheDocument();
		release();
		await expect.element(overlay).toBeVisible();
		const marks = overlay.element();
		expect(marks.querySelector('[data-pose-id="linked-pose"]')).not.toBeNull();
		expect(marks.querySelector('[data-pose-id="old-pose"]')).toBeNull();
		expect(marks.querySelectorAll('[data-mark="point"]')).toHaveLength(2);
		expect(marks.querySelector('[data-mark="point"][data-state="occluded"]')).not.toBeNull();
		expect(marks.querySelectorAll('[data-mark="edge"]')).toHaveLength(1);
		await userEvent.keyboard('i');
		await expect.element(page.getByText('linked-pose', { exact: true })).toBeVisible();
		await expect.element(decide()).toHaveAttribute('aria-disabled', 'true');
		expect(
			marks.parentElement?.querySelector('[data-object-id="robot-1"][data-active]')
		).toBeNull();
		await moveBox();
		await page.getByRole('button', { name: actionCopy.submitAndNext.label }).click();
		await expect.element(page.getByText('90% confidence', { exact: false })).toBeVisible();
		await expect.element(overlay).not.toBeInTheDocument();
	});

	it('frames a single linked point more closely than the generated box and restores that view with R', async () => {
		await mount('robot-boxes', [], (item) => {
			if (!item.editor || item.imageId !== 'frame-1') return item;
			const box = item.editor.annotations.find((entry) => entry.annotationId === 'robot-1')!;
			return {
				...item,
				editor: {
					...item.editor,
					companionGuides: [
						{
							boxAnnotationId: box.annotationId,
							boxVersion: box.version,
							skeletonAnnotationId: 'linked-pose',
							skeletonVersion: 1,
							keypoints: [{ name: 'base', slot: { state: 'positioned', x: 0.31, y: 0.38 } }],
							edges: []
						}
					]
				}
			};
		});
		const overlay = page.getByTestId('companion-pose');
		await expect.element(overlay).toBeVisible();
		const view = picture().element() as HTMLElement;
		const zoom = Number(view.dataset.zoom);
		expect(zoom).toBeGreaterThan(7);
		const point = overlay.element().querySelector('[data-mark="point"]')!.getBoundingClientRect();
		const frame = view.getBoundingClientRect();
		expect(point.x + point.width / 2).toBeCloseTo(frame.x + frame.width / 2, 0);
		expect(point.y + point.height / 2).toBeCloseTo(frame.y + frame.height / 2, 0);
		view.focus();
		await userEvent.keyboard('0');
		await expect.element(picture()).toHaveAttribute('data-zoom', '1');
		await userEvent.keyboard('r');
		await expect.element(picture()).toHaveAttribute('data-zoom', String(zoom));
	});

	it('saves before focusing another pending guide and submits only the two displayed box IDs', async () => {
		const { sent } = await mount(
			'robot-boxes',
			[],
			(item) => {
				if (!item.editor || item.imageId !== 'frame-3') return item;
				const first = item.editor.annotations[0]!;
				const second = {
					...first,
					annotationId: 'robot-4',
					geometry: { kind: 'box' as const, x: 0.64, y: 0.6, width: 0.12, height: 0.18 }
				};
				const annotations = [first, second];
				return {
					...item,
					editor: {
						...item.editor,
						annotations,
						companionGuides: annotations.map((box, index) => ({
							boxAnnotationId: box.annotationId,
							boxVersion: box.version,
							skeletonAnnotationId: `source-${index}`,
							skeletonVersion: 2,
							keypoints: [
								{
									name: 'head',
									slot: {
										state: 'positioned' as const,
										x: index ? 0.68 : 0.34,
										y: index ? 0.64 : 0.34
									}
								}
							],
							edges: []
						}))
					}
				};
			},
			reads,
			'overview'
		);
		const next = page.getByRole('button', { name: actionCopy.nextCompanionGuide.label });
		await expect.element(next).toHaveAttribute('aria-disabled', 'true');
		await userEvent.keyboard('i');
		await expect.element(page.getByText('source-0', { exact: true })).toBeVisible();
		await moveBox();
		await expect.element(next).toHaveAttribute('aria-disabled', 'false');
		expect(sent.map((c) => c.intent.kind)).toContain('saveDraft');
		expect(sent.map((c) => c.intent.kind)).not.toContain('confirm');
		await next.click();
		await expect
			.element(page.getByRole('option', { name: /Robot 2/ }))
			.toHaveAttribute('aria-selected', 'true');
		await expect.element(next).toHaveAttribute('aria-disabled', 'true');
		await moveBox();
		await page.getByRole('button', { name: actionCopy.submitAndNext.label }).click();
		await vi.waitFor(() =>
			expect(sent.find((c) => c.intent.kind === 'confirm')?.intent).toMatchObject({
				kind: 'confirm',
				changes: [
					{ kind: 'edit', annotationId: 'robot-3', expectedVersion: 1 },
					{ kind: 'edit', annotationId: 'robot-4', expectedVersion: 1 }
				]
			})
		);
	});

	it('marks the boosted workflow without a score paragraph and describes its pass links', async () => {
		const api = createLabelloApi({
			fetch: scenarioFetch('dataAdmin'),
			csrfToken: () => scenarioCsrfToken
		});
		const result = await api.stats.summary('robots');
		if (!result.ok || !result.value.data.datasets.length)
			throw new Error('Missing dataset statistics');
		const summary = result.value;
		const received = Date.now();
		const serverDay = Date.parse('2026-03-02T00:00:00Z');
		summary.sampledAt = new Date(serverDay).toISOString();
		const row = summary.data.datasets.find((entry) => entry.datasetId === 'robots');
		if (!row) throw new Error('Missing workflow dataset');
		row.stats.scoringFocus = {
			taskId: 'robot-boxes',
			boostPercent: 31,
			ruleVersion: 2,
			startsAt: summary.sampledAt,
			endsAt: new Date(serverDay + 60_000).toISOString()
		};
		await mount('robot-boxes', [], undefined, {
			...reads,
			focus: { data: summary, dataUpdatedAt: received, isSuccess: true, refetch: vi.fn() }
		});
		const bonus = '+31% labeling score';
		await expect.element(page.getByRole('img', { name: bonus })).toBeVisible();
		await expect.element(page.getByText(/labeling score until/)).not.toBeInTheDocument();
		for (const pass of ['Objects', 'Overview']) {
			await expect
				.element(page.getByRole('link', { name: `Robot boxes, ${pass}` }))
				.toHaveAccessibleDescription(bonus);
		}
		await expect
			.element(page.getByRole('link', { name: 'Robot pose, Objects' }))
			.not.toHaveAccessibleDescription(bonus);
	});

	it('Reset is one undoable edit, and an untouched prediction stays untouched', async () => {
		const { work, sent } = await mount('robot-boxes');
		await expect.element(decide()).toHaveAttribute('aria-disabled', 'false');
		await userEvent.keyboard('i');
		await userEvent.keyboard(' ');
		await expect.element(page.getByText('90% confidence', { exact: false })).toBeVisible();
		await moveBox();
		expect(work.draft?.local).not.toEqual(work.draft?.original);
		const moved = work.draft?.local;
		await page.getByRole('button', { name: actionCopy.reset.label }).click();
		expect(work.draft?.local).toEqual(work.draft?.original);
		await page.getByRole('button', { name: actionCopy.undo.label }).first().click();
		expect(work.draft?.local).toEqual(moved);
		await userEvent.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
		expect(work.draft?.local).toEqual(work.draft?.original);

		await decide().click();
		await vi.waitFor(() =>
			expect(sent.at(-1)?.intent).toMatchObject({ kind: 'confirmSuggestion', geometry: null })
		);
	});

	it('keeps the review comparison with its image while the next display is pending', async () => {
		const { pauseDisplay, release } = await mount(
			'robot-boxes',
			[],
			undefined,
			reads,
			'overview',
			'review'
		);
		const skip = page.getByRole('button', { name: actionCopy.skip.label }).first();
		await expect.element(skip).toHaveAttribute('aria-disabled', 'false');
		await userEvent.keyboard('o');
		const comparison = page.getByTestId('comparison-overlay');
		await expect.element(comparison).toHaveAttribute('data-mode', 'original');
		const image = page.getByTestId('comparison').element().querySelector('img');
		pauseDisplay();
		await skip.click();
		await expect.element(page.getByTestId('work-item')).toHaveAttribute('aria-busy', 'true');
		await userEvent.keyboard('o');
		await expect.element(comparison).toHaveAttribute('data-mode', 'original');
		expect(comparison.element().querySelector('[data-compare-id="robot-8"]')).not.toBeNull();
		expect(image?.isConnected).toBe(true);
		await expect.element(skip).toHaveAttribute('aria-disabled', 'true');
		release();
		await expect.element(skip).toHaveAttribute('aria-disabled', 'false');
		await expect.element(comparison).not.toBeInTheDocument();
	});

	it('keeps the previous guide until the next guide on the same image is displayed', async () => {
		const { work, pauseDisplay, release } = await mount('robot-pose');
		const next = () => page.getByRole('button', { name: /^Skip/ });
		// The pose comes first, then the unchanged box, then the changed one.
		for (const at of ['frame-7', 'group-1']) {
			await vi.waitFor(() => {
				const view = work.view;
				if (view.kind !== 'claimed') throw new Error('not claimed');
				const { source, imageId } = view.item;
				expect(source?.kind === 'migration' ? source.objectGroupId : imageId).toBe(at);
			});
			await expect.element(page.getByTestId('guide-tag')).not.toBeInTheDocument();
			await expect.element(next().first()).toHaveAttribute('aria-disabled', 'false');
			if (at === 'group-1') {
				await picture().click();
				pauseDisplay();
			}
			await next().first().click();
		}
		await vi.waitFor(() => expect(work.view.kind === 'claimed' && !work.view.displayed).toBe(true));
		const surface = picture().element();
		const image = surface.querySelector('img');
		const sourceBox = (id: number) => surface.querySelector(`[data-object-id="guide:guide-${id}"]`);
		expect(sourceBox(1)).not.toBeNull();
		expect(sourceBox(2)).toBeNull();
		expect(
			surface.querySelector('[data-pose-id="converted-1"] [data-mark="point"]')
		).not.toBeNull();
		await expect.element(next().first()).toHaveAttribute('aria-disabled', 'true');
		release();
		await expect.element(page.getByText(guide.currentTag(2))).toBeVisible();
		expect(surface.querySelector('img')).toBe(image);
		expect(sourceBox(1)).toBeNull();
		expect(sourceBox(2)).not.toBeNull();
		expect(surface.querySelector('[data-pose-id="converted-1"]')).toBeNull();
		await expect.element(page.getByText(guide.frozenTag(1))).toBeVisible();
	});
});
