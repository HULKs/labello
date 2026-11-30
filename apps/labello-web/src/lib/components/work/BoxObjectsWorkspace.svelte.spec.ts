import { describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { createLabelloApi, type ApiResult } from '#lib/api/client.js';
import type { AcquireOutcome } from '#lib/api/contract.js';
import { recorded } from '#lib/dev/fixtures.js';
import { scenarioFetch } from '#lib/dev/scenario-fetch.js';
import { scenarioCsrfToken, scenarioSelection, type ScenarioName } from '#lib/dev/scenarios.js';
import { canvas as canvasCopy, start, work as copy } from '#lib/strings/en.js';
import { BoxObjectsWork } from '#lib/work/box-objects.svelte.js';
import WithActions from '#lib/test/WithActions.svelte';
import BoxObjectsWorkspace from './BoxObjectsWorkspace.svelte';

async function mount(
	scenario: ScenarioName,
	options: {
		start?: boolean;
		holdAcquire?: (call: number) => Promise<ApiResult<AcquireOutcome>> | undefined;
	} = {}
) {
	const seen: string[] = [];
	const fetch = scenarioFetch(scenario);
	const api = createLabelloApi({
		fetch: (request) => {
			seen.push(new URL(request.url).pathname);
			return fetch(request);
		},
		csrfToken: () => scenarioCsrfToken
	});
	// Image bytes come from the same scenario, resolved against this origin.
	const imageFetch = (url: string, init: { signal: AbortSignal }) =>
		fetch(new Request(new URL(url, location.origin), init));
	let acquires = 0;
	const work = new BoxObjectsWork({
		...api,
		acquireBoxObject: (body) => options.holdAcquire?.(++acquires) ?? api.acquireBoxObject(body)
	});
	work.follow(scenarioSelection);
	if (options.start ?? true) work.start(scenarioSelection);
	const rendered = await render(WithActions, {
		component: BoxObjectsWorkspace,
		inner: { work, selection: scenarioSelection, imageFetch }
	});
	// The workspace renders inside an action scope, as in the shell.
	const screen = {
		rerender: (props: { work: BoxObjectsWork; selection: typeof scenarioSelection | undefined }) =>
			rendered.rerender({ component: BoxObjectsWorkspace, inner: { ...props, imageFetch } })
	};
	const sent = (path: string) => seen.filter((seenPath) => seenPath.endsWith(path)).length;
	return { work, screen, sent };
}

const confirmButton = () => page.getByRole('button', { name: copy.confirm });

describe('box-object workspace', () => {
	it('names the claimed object and confirms it with the Space shortcut', async () => {
		await mount('claimed');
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

	it('shows the claimed image in the viewport and loads original detail on request', async () => {
		await mount('claimed');
		const canvas = page.getByRole('application', { name: canvasCopy.label });
		await expect.element(canvas).toBeVisible();
		await expect.poll(() => canvas.element().querySelector('img')?.dataset.quality).toBe('preview');
		await page.getByRole('button', { name: 'Load original detail' }).click();
		await expect
			.poll(() => canvas.element().querySelector('img')?.dataset.quality)
			.toBe('original');
		await expect
			.element(page.getByTestId('detail-status'))
			.toHaveTextContent(canvasCopy.detail.loaded);
	});

	it.each([
		['empty', copy.empty.title, 'status'],
		['blocked', copy.blocked.workflowDisabled.title, 'status'],
		['retryLater', copy.retryLater.title, 'status'],
		['errorEnvelope', copy.rejected.forbidden.title, 'alert']
	] as const)('presents the %s outcome as a %s region', async (scenario, title, role) => {
		await mount(scenario);
		const region = page.getByRole(role).filter({ has: page.getByRole('heading', { name: title }) });
		await expect.element(region).toBeVisible();
		await expect.element(confirmButton()).toHaveAttribute('aria-disabled', 'true');
		await expect
			.element(confirmButton())
			.toHaveAccessibleDescription(`${copy.unavailableReason} ${copy.confirmShortcutHint}`);
	});

	it('shows the request reference for a rejected request', async () => {
		await mount('errorEnvelope');
		await expect
			.element(page.getByText(copy.reference(recorded.errorEnvelope.requestId)))
			.toBeVisible();
	});

	it('asks for a reload after a conflict and keeps the primary decision unavailable', async () => {
		await mount('conflict');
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
		await mount('duplicateReceipt');
		await confirmButton().click();
		const alert = page.getByRole('alert').filter({ hasText: copy.confirmUnreachable });
		await expect.element(alert).toBeVisible();
		await alert.getByRole('button', { name: copy.retry }).click();
		await expect.element(page.getByRole('heading', { name: copy.empty.title })).toBeVisible();
	});

	it('reserves nothing on a work URL until Start labeling is pressed', async () => {
		const { sent } = await mount('claimed', { start: false });
		const notice = page
			.getByRole('status')
			.filter({ has: page.getByRole('heading', { name: copy.notStarted.title }) });
		await expect.element(notice).toBeVisible();
		await expect.element(confirmButton()).toHaveAttribute('aria-disabled', 'true');
		await expect
			.element(confirmButton())
			.toHaveAccessibleDescription(`${copy.notStartedReason} ${copy.confirmShortcutHint}`);
		await userEvent.keyboard(' ');
		expect(sent('/acquire')).toBe(0);
		await notice.getByRole('button', { name: start.open }).click();
		await expect
			.element(page.getByRole('heading', { name: copy.source(recorded.claimed.source) }))
			.toBeVisible();
		expect(sent('/acquire')).toBe(1);
	});

	it.each([
		['before the shell reports the new route', false],
		['after the shell reports the new route', true]
	] as const)(
		'cannot confirm the previous object %s without a workflow',
		async (_when, followed) => {
			const { work, screen, sent } = await mount('claimed');
			await expect.element(confirmButton()).toHaveAttribute('aria-disabled', 'false');
			await screen.rerender({ work, selection: undefined });
			if (followed) work.follow(undefined);
			await expect.element(page.getByRole('heading', { name: start.title })).toBeVisible();
			await expect.element(page.getByRole('link', { name: start.choose })).toBeVisible();
			await expect.element(confirmButton()).toHaveAttribute('aria-disabled', 'true');
			await userEvent.keyboard(' ');
			await confirmButton().click({ force: true });
			await new Promise((done) => setTimeout(done, 50));
			expect(sent('/confirm')).toBe(0);
		}
	);

	it.each([
		['goes Back to the same workflow', scenarioSelection],
		['opens a different workflow', { datasetId: scenarioSelection.datasetId, taskId: 'elsewhere' }]
	] as const)(
		'keeps the live region quiet when a held next acquire answers after the visitor %s',
		async (_where, destination) => {
			let answer: (value: ApiResult<AcquireOutcome>) => void = () => {};
			const held = new Promise<ApiResult<AcquireOutcome>>((resolve) => (answer = resolve));
			const { work, screen } = await mount('claimed', {
				holdAcquire: (call) => (call === 2 ? held : undefined)
			});
			const status = page.getByTestId('work-status');
			await confirmButton().click();
			await expect.element(status).toHaveTextContent(copy.confirmedNext);

			// The Labello link leaves the workflow ...
			await screen.rerender({ work, selection: undefined });
			work.follow(undefined);
			// ... and Back, or another workflow's link, shows an idle workspace.
			await screen.rerender({ work, selection: { ...destination } });
			work.follow({ ...destination });
			await expect
				.element(page.getByRole('heading', { name: copy.notStarted.title }))
				.toBeVisible();
			await expect.element(status).toHaveTextContent('');

			answer({ ok: true, value: recorded.empty });
			await new Promise((done) => setTimeout(done, 50));
			await expect.element(status).toHaveTextContent('');
			expect(work.status).toBe('');
			await expect
				.element(page.getByRole('heading', { name: copy.notStarted.title }))
				.toBeVisible();
		}
	);
});
