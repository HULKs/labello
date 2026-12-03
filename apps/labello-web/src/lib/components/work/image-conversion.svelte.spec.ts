import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import WithActions from '#lib/test/WithActions.svelte';
import type { ComponentProps } from 'svelte';
import { render } from 'vitest-browser-svelte';
import ImageConversion from './ImageConversion.svelte';

it('keeps discoveries outside the guide total and reports only reviews for the linked box version', async () => {
	const receipt = {
		annotationId: 'box',
		version: 2,
		reviewerUserId: 'current reviewer',
		timestamp: '2026-01-01T10:00:00Z',
		decision: 'approved' as const,
		pass: 'objects' as const
	};
	const { container } = await render(ImageConversion, {
		onselect: () => {},
		image: {
			guides: [],
			overviewConfirmed: true,
			discoveries: [
				{
					annotationId: 'pose',
					version: 4,
					boxAnnotationId: 'box',
					boxVersion: 2,
					derivedFromVersion: 3,
					companion: 'independent'
				},
				{ annotationId: 'other', version: 1, companion: 'missing' }
			],
			companionReviews: [
				receipt,
				{ ...receipt, version: 1, reviewerUserId: 'old reviewer' },
				{ ...receipt, annotationId: 'different', reviewerUserId: 'unrelated reviewer' }
			]
		}
	});
	expect(container.textContent).toContain('0 of 0 guides resolved');
	expect(container.textContent).toContain('2 discoveries');
	expect(container.textContent).toContain('Overview confirmed');
	expect(container.textContent).toContain('Derived from pose version 3');
	expect(container.textContent).toContain('approved by current reviewer');
	expect(container.textContent).not.toContain('old reviewer');
	expect(container.textContent).not.toContain('unrelated reviewer');
});

it('requires a fresh confirmation for a changed independent companion', async () => {
	const decide = vi.fn();
	const seen = {
		selection: { datasetId: 'robots', taskId: 'pose', variant: 'overview' as const },
		assignmentId: 'lease',
		imageId: 'frame',
		baseline: 'displayed'
	};
	const props = {
		onselect: () => {},
		image: { guides: [], overviewConfirmed: false, companionReviews: [], discoveries: [] },
		commands: { work: { decide }, seen, revisit: false, reconcile: true }
	} satisfies ComponentProps<typeof ImageConversion>;
	function displayed(boxId: string, version: number) {
		const discovery = {
			annotationId: 'pose',
			version: 3,
			boxAnnotationId: boxId,
			boxVersion: version,
			companion: 'independent' as const
		};
		return {
			component: ImageConversion,
			inner: { ...props, image: { ...props.image, discoveries: [discovery] } }
		};
	}
	await page.viewport(320, 568);
	const screen = await render(WithActions, displayed('first-box', 4));
	const replace = page.getByRole('button', { name: 'Replace companion box…' });
	const dialog = page.getByRole('dialog', { name: 'Replace the companion box?' });
	await replace.click();
	await expect.element(dialog).toHaveAccessibleDescription(/first-box version 4/);
	await expect.element(dialog.getByRole('button', { name: 'Cancel' })).toHaveFocus();
	await screen.rerender(displayed('second-box', 4));
	await expect.element(dialog).not.toBeInTheDocument();
	await screen.rerender(displayed('first-box', 4));
	await expect.element(dialog).not.toBeInTheDocument();
	expect(decide).not.toHaveBeenCalled();
	const fullId = 'ann_migration_companion_' + 'a'.repeat(64);
	await screen.rerender(displayed(fullId, 5));
	await replace.click();
	await expect.element(dialog).toHaveAccessibleDescription(new RegExp(fullId + ' version 5'));
	expect(dialog.element().scrollWidth).toBeLessThanOrEqual(dialog.element().clientWidth);
	await dialog.getByRole('button', { name: 'Replace box' }).click();
	expect(decide).toHaveBeenCalledExactlyOnceWith(seen, {
		kind: 'reconcileCompanion',
		annotationId: 'pose',
		expectedSkeletonVersion: 3,
		expectedBoxVersion: 5
	});
});
