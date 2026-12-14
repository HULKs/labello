import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { tick, type ComponentProps } from 'svelte';
import { createLabelloApi } from '#lib/api/client.js';
import type { InspectionAnnotations } from '#lib/api/contract.js';
import { createRendererPalette } from '#lib/design/palette.js';
import DataHarness from '#lib/test/DataHarness.svelte';
import InspectionLayers from './InspectionLayers.svelte';

afterEach(() => vi.unstubAllGlobals());

async function activate(control: ReturnType<typeof page.getByRole>) {
	const element = control.element();
	if (!(element instanceof HTMLElement)) throw new Error('Expected an HTML control');
	element.click();
	await tick();
}

it('intersects only present overlay filters and keeps an unknown geometry identifiable', async () => {
	// The controls depend on the committed annotation projection, including when a preview is unavailable.
	vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 503 })));
	const sample = {
		revision: 'r',
		sequence: '2',
		workflowStatus: { boxes: 'completed', poses: 'pending', empty: 'submitted' },
		items: [
			{
				annotationId: 'a',
				classId: 'ball',
				workflowId: 'boxes',
				geometry: { type: 'bounding_box', geometry: { x: 0, y: 0, width: 1, height: 1 } }
			},
			{
				annotationId: 'b',
				classId: 'ball',
				workflowId: 'poses',
				geometry: { type: 'skeleton', geometry: { keypoints: [] } }
			},
			{
				annotationId: 'future-mark',
				classId: 'ball',
				workflowId: 'poses',
				geometry: { type: 'future_shape', geometry: {} }
			}
		]
	} as unknown as InspectionAnnotations;
	await render(DataHarness<ComponentProps<typeof InspectionLayers>>, {
		component: InspectionLayers,
		api: createLabelloApi(),
		catalog: [],
		userId: 'member',
		inner: {
			sample,
			datasetId: 'fixture',
			imageId: 'image',
			palette: createRendererPalette([]),
			workflowName: (id: string) => id,
			compact: true,
			panel: 'layers'
		}
	});
	await expect.element(page.getByText('Image preview unavailable')).toBeVisible();
	expect(page.getByRole('group', { name: 'Committed annotations' }).query()).toBeNull();
	const dialog = page.getByRole('dialog', { name: 'Inspector' });
	await expect
		.element(dialog.getByRole('tab', { name: 'Overlays' }))
		.toHaveAttribute('aria-selected', 'true');
	expect(dialog.getByRole('checkbox', { name: /empty|Awaiting review/ }).query()).toBeNull();
	const classFilter = dialog.getByRole('checkbox', { name: /ball/ });
	await activate(classFilter);
	await expect.element(dialog.getByText('0 of 3 annotations selected for display')).toBeVisible();
	await activate(classFilter);
	await expect.element(dialog.getByText('2 of 3 annotations selected for display')).toBeVisible();
	await expect.element(dialog.getByText(/future-mark.*future_shape \(unsupported\)/)).toBeVisible();
	await activate(dialog.getByRole('checkbox', { name: 'Skeletons' }));
	await activate(dialog.getByRole('checkbox', { name: /^boxes / }));
	await expect.element(dialog.getByText('0 of 3 annotations selected for display')).toBeVisible();
	await activate(dialog.getByRole('checkbox', { name: 'Skeletons' }));
	await activate(dialog.getByRole('checkbox', { name: 'Pending', exact: true }));
	await expect.element(dialog.getByText('0 of 3 annotations selected for display')).toBeVisible();
	await activate(dialog.getByRole('button', { name: 'Close', exact: true }));
	await expect.element(dialog).not.toBeInTheDocument();
});
