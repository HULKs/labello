import { expect, it } from 'vitest';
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
