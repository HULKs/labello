import { describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { createLabelloApi } from '#lib/api/client.js';
import { recorded } from '#lib/dev/fixtures.js';
import { scenarioFetch } from '#lib/dev/scenario-fetch.js';
import { scenarioCsrfToken, scenarioSelection, type ScenarioName } from '#lib/dev/scenarios.js';
import { work as copy } from '#lib/strings/en.js';
import { BoxObjectsWork } from '#lib/work/box-objects.svelte.js';
import BoxObjectsWorkspace from './BoxObjectsWorkspace.svelte';

function mount(scenario: ScenarioName) {
	const work = new BoxObjectsWork(
		createLabelloApi({ fetch: scenarioFetch(scenario), csrfToken: () => scenarioCsrfToken })
	);
	work.open(scenarioSelection);
	const screen = render(BoxObjectsWorkspace, { work, taskId: scenarioSelection.taskId });
	return { work, screen };
}

const confirmButton = () => page.getByRole('button', { name: copy.confirm });

describe('box-object workspace', () => {
	it('names the claimed object and confirms it with the Space shortcut', async () => {
		mount('claimed');
		await expect
			.element(page.getByRole('heading', { name: copy.source(recorded.claimed.source) }))
			.toBeVisible();
		const button = confirmButton();
		await expect.element(button).toHaveAttribute('aria-disabled', 'false');
		await expect.element(button).toHaveAttribute('aria-keyshortcuts', 'Space');
		await expect.element(button).toHaveAccessibleDescription(copy.confirmShortcutHint);
		await userEvent.keyboard(' ');
		await expect.element(page.getByRole('heading', { name: copy.empty.title })).toBeVisible();
		await expect
			.element(page.getByRole('status').filter({ hasText: copy.confirmed }))
			.toBeInTheDocument();
		await expect.element(confirmButton()).toHaveAttribute('aria-disabled', 'true');
	});

	it.each([
		['empty', copy.empty.title, 'status'],
		['blocked', copy.blocked.imbalanceLimit.title, 'status'],
		['retryLater', copy.retryLater.title, 'status'],
		['errorEnvelope', copy.rejected.forbidden.title, 'alert']
	] as const)('presents the %s outcome as a %s region', async (scenario, title, role) => {
		mount(scenario);
		const region = page.getByRole(role).filter({ has: page.getByRole('heading', { name: title }) });
		await expect.element(region).toBeVisible();
		await expect.element(confirmButton()).toHaveAttribute('aria-disabled', 'true');
		await expect
			.element(confirmButton())
			.toHaveAccessibleDescription(`${copy.unavailableReason} ${copy.confirmShortcutHint}`);
	});

	it('shows the request reference for a rejected request', async () => {
		mount('errorEnvelope');
		await expect
			.element(page.getByText(copy.reference(recorded.errorEnvelope.requestId)))
			.toBeVisible();
	});

	it('asks for a reload after a conflict and keeps the primary decision unavailable', async () => {
		mount('conflict');
		const button = confirmButton();
		await expect.element(button).toHaveAttribute('aria-disabled', 'false');
		await button.click();
		await expect.element(page.getByRole('alert').filter({ hasText: copy.conflict })).toBeVisible();
		await expect.element(button).toHaveAttribute('aria-disabled', 'true');
		await page.getByRole('button', { name: copy.reload }).click();
		await expect.element(button).toHaveAttribute('aria-disabled', 'false');
		await button.click();
		await expect.element(page.getByRole('heading', { name: copy.empty.title })).toBeVisible();
	});

	it('offers a retry that reuses the confirmation after a lost response', async () => {
		mount('duplicateReceipt');
		await confirmButton().click();
		const alert = page.getByRole('alert').filter({ hasText: copy.confirmUnreachable });
		await expect.element(alert).toBeVisible();
		await alert.getByRole('button', { name: copy.retry }).click();
		await expect.element(page.getByRole('heading', { name: copy.empty.title })).toBeVisible();
	});
});
