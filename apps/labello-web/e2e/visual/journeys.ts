import { expect as playwrightExpect, type Locator, type Page } from '@playwright/test';
import { viewports } from '../viewports.ts';

const expect = playwrightExpect.configure({ timeout: 20_000 });
const [desktop, , phone] = viewports;
export const screens = [desktop, phone];
export type Screen = (typeof screens)[number];

type Step = {
	state: string;
	description: string;
	reach(page: Page, compact: boolean): Promise<void>;
};

type Journey = { scenario: 'dataAdmin' | 'workbench'; steps: Step[] };

async function visible(control: Locator) {
	await expect(control).toBeVisible();
	await expect(control).toBeInViewport();
}

async function startWork(page: Page, workflow: string, decision: string) {
	await page.getByRole('link', { name: workflow }).click();
	const canvas = page.getByRole('application', { name: 'Annotation canvas' });
	await visible(canvas.locator('img'));
	await visible(page.getByRole('button', { name: decision }));
}

export const journeys = {
	inspect: {
		scenario: 'dataAdmin',
		steps: [
			{
				state: 'viewer',
				description: 'Open the third image and show committed annotations',
				async reach(page) {
					await page
						.getByTestId('inspect-results')
						.getByRole('link', { name: 'frame_0003.png' })
						.click();
					const viewer = page.getByTestId('inspect-detail');
					await expect(viewer.getByRole('heading', { name: 'frame_0003.png' })).toBeFocused();
					await visible(viewer.getByRole('group', { name: 'Committed annotations' }));
					await visible(viewer.getByRole('button', { name: 'Close image' }));
				}
			},
			{
				state: 'overlays',
				description: 'Open the overlay controls with Enter',
				async reach(page) {
					const toggle = page.getByRole('button', { name: /^(Show inspector|Overlays)$/ });
					await visible(toggle);
					await toggle.press('Enter');
					const boxes = page.getByRole('checkbox', { name: 'Bounding boxes', exact: true });
					await visible(boxes);
					await expect(boxes).toBeChecked();
				}
			}
		]
	},
	annotate: {
		scenario: 'workbench',
		steps: [
			{
				state: 'pose',
				description: 'Start Robot pose in Objects and show the decision bar',
				async reach(page) {
					await startWork(page, 'Robot pose, Objects', 'Confirm & next');
					await visible(page.getByRole('button', { name: 'Inspector panel' }));
				}
			},
			{
				state: 'point',
				description: 'Select the head in the Inspector and show its answer',
				async reach(page) {
					const toggle = page.getByRole('button', { name: 'Inspector panel' });
					if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
					const list = page.getByTestId('point-list');
					const head = list.getByRole('button', { name: /head/ });
					await head.click();
					await expect(head).toHaveAttribute('aria-expanded', 'true');
					const answer = { name: 'head answer' };
					await visible(
						list.getByRole('combobox', answer).or(list.getByRole('radiogroup', answer))
					);
					await expect(list.locator('[aria-current="true"]')).toHaveAttribute(
						'data-slot-state',
						'positioned'
					);
				}
			},
			{
				state: 'suggestion',
				description: 'Confirm a box and show the suggested switch during labeling',
				async reach(page) {
					await page.goto('/datasets/robots/annotate?scenario=workbench');
					await startWork(page, 'Robot boxes, Objects', 'Confirm & next');
					await page.getByRole('button', { name: 'Confirm & next' }).click();
					await visible(page.getByRole('region', { name: 'Workflow suggestion' }));
				}
			}
		]
	},
	review: {
		scenario: 'workbench',
		steps: [
			{
				state: 'proposal',
				description: 'Open Robot pose in Overview with approval available',
				async reach(page) {
					await startWork(page, 'Robot pose, Overview', 'Approve');
					await expect(page.getByRole('button', { name: 'Approve' })).toHaveAttribute(
						'aria-disabled',
						'false'
					);
				}
			},
			{
				state: 'original',
				description: 'Press O to compare with the original submission',
				async reach(page, compact) {
					await page.getByRole('application', { name: 'Annotation canvas' }).press('o');
					await visible(page.getByRole('application', { name: 'Review comparison' }));
					if (compact) {
						const toggle = page.getByRole('button', { name: 'Show original' });
						await visible(toggle);
						await expect(toggle).toHaveAttribute('aria-pressed', 'true');
					} else {
						const original = page.getByRole('radio', { name: 'Original' });
						await visible(original);
						await expect(original).toBeChecked();
					}
				}
			},
			{
				state: 'suggestion',
				description: 'Approve a box and show the suggested switch at the end of review',
				async reach(page) {
					await page.goto('/datasets/robots/review?scenario=workbench');
					await startWork(page, 'Robot boxes, Overview', 'Approve');
					await page.getByRole('button', { name: 'Approve', exact: true }).click();
					await visible(page.getByRole('region', { name: 'Workflow suggestion' }));
				}
			}
		]
	}
} satisfies Record<string, Journey>;

export type Area = keyof typeof journeys;
