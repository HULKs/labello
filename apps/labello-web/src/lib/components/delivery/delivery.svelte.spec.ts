import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { createLabelloApi } from '#lib/api/client.js';
import { scenarioFetch } from '#lib/dev/scenario-fetch.js';
import { scenarioCsrfToken } from '#lib/dev/scenarios.js';
import DataHarness from '#lib/test/DataHarness.svelte';
import ExportPanel from './ExportPanel.svelte';
import SnapshotsPanel from './SnapshotsPanel.svelte';

const catalog = [
	{ datasetId: 'robots', name: 'Robot boxes', roles: ['data_admin' as const], totalImages: 96 }
];

function mount<Props extends Record<string, unknown>>(
	component: import('svelte').Component<Props>,
	inner: Props,
	scenario: 'dataAdmin' | 'exportQuota' = 'dataAdmin'
) {
	const api = createLabelloApi({
		fetch: scenarioFetch(scenario),
		csrfToken: () => scenarioCsrfToken
	});
	return render(DataHarness<Props>, {
		component,
		inner,
		api,
		userId: 'scenario-admin',
		catalog
	});
}

describe('exports', () => {
	it('selects every box class, previews them and offers Export', async () => {
		await mount(ExportPanel, { datasetId: 'robots' });
		await expect.element(page.getByRole('checkbox', { name: 'Robot', exact: true })).toBeChecked();
		await expect
			.poll(() => page.getByTestId('export-preview-state').query()?.textContent?.trim())
			.toBe('Matches the options above.');
		await expect
			.poll(() => page.getByTestId('export-summary').query()?.textContent)
			.toMatch(/Images\s*14/);
		await expect
			.element(page.getByRole('button', { name: 'Export', exact: true }))
			.not.toHaveAttribute('aria-disabled', 'true');
	});

	it('keeps Export unavailable while a blocker stands', async () => {
		await mount(ExportPanel, { datasetId: 'robots' }, 'exportQuota');
		await expect
			.element(page.getByRole('button', { name: 'Export', exact: true }))
			.toHaveAccessibleDescription('Resolve what stops the export first.');
	});
});

describe('snapshots', () => {
	it('lists what a snapshot keeps and the existing snapshots', async () => {
		await mount(SnapshotsPanel, { datasetId: 'robots' });
		await expect.element(page.getByText('Event logs')).toBeVisible();
		await expect.element(page.getByText('Authentication state')).toBeVisible();
		await expect
			.element(page.getByRole('link', { name: /Archive of the snapshot from 1 Oct 2026/ }))
			.toBeVisible();
	});
});
