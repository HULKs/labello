import { createRawSnippet, tick, type ComponentProps } from 'svelte';
import { describe, it, expect, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { createLabelloApi } from '#lib/api/client.js';
import { scenarioFetch } from '#lib/dev/scenario-fetch.js';
import DataHarness from '#lib/test/DataHarness.svelte';
import OverlayHost from './OverlayHost.svelte';
import Presence from './Presence.svelte';
import WorkspaceStreak from './WorkspaceStreak.svelte';
import { avatarType, validAvatarId } from './avatar.js';

const catalog = [
	{ datasetId: 'robots', name: 'Robots', roles: ['annotator' as const], totalImages: 4 }
];
const userId = 'scenario-admin';
const client = () => createLabelloApi({ fetch: scenarioFetch('dataAdmin') });
describe('route overlays', () => {
	it('keeps the overlay open until the route commits its dismissal', async () => {
		const onclose = vi.fn();
		const inner: ComponentProps<typeof OverlayHost> = {
			overlay: { kind: 'settings' },
			onclose,
			returnFocus: () => null,
			settings: createRawSnippet(() => ({ render: () => '<span></span>' }))
		};
		const props = { api: client(), userId, catalog, component: OverlayHost, inner };
		const view = await render(DataHarness<ComponentProps<typeof OverlayHost>>, props);
		const dialog = page.getByRole('dialog', { name: 'Settings' });
		const close = dialog.getByRole('button', { name: 'Close' });
		await expect.element(close).toHaveFocus();
		close
			.element()
			.dispatchEvent(
				new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
			);
		await tick();
		expect(onclose).toHaveBeenCalledOnce();
		// During a direct-link replacement, the old URL is still authoritative.
		expect(dialog.element().getAttribute('data-state')).toBe('open');
		await view.rerender({ ...props, inner: { ...inner, overlay: undefined } });
		await expect.element(dialog).not.toBeInTheDocument();
		await view.rerender(props);
		await expect.element(dialog).toBeVisible();
	});
});

describe('workspace header', () => {
	it('summarizes only holders and datasets in the selected grant', async () => {
		const api = client();
		api.presence = () =>
			Promise.resolve({
				ok: true,
				value: {
					users: [
						{
							userId,
							datasets: [
								{ datasetId: 'robots', name: 'Robots' },
								{ datasetId: 'elsewhere', name: 'Other lab' }
							]
						},
						{ userId: 'other-holder', datasets: [{ datasetId: 'elsewhere', name: 'Other lab' }] }
					]
				}
			});
		await render(DataHarness<ComponentProps<typeof Presence>>, {
			api,
			userId,
			catalog,
			component: Presence,
			inner: { userId, datasetId: 'robots' }
		});
		const trigger = page.getByRole('button', { name: 'Presence: 1 active labeler' });
		await expect.element(trigger).toHaveAttribute('title', 'scenario-admin · Robots');
	});
	it('waits for the catalog, hides stale grants on failure and shows holders after recovery', async () => {
		const api = client();
		const read = vi.fn(() =>
			Promise.resolve({
				ok: true as const,
				value: { users: [{ userId, datasets: [{ datasetId: 'robots', name: 'Robots' }] }] }
			})
		);
		api.presence = read;
		const props = { api, userId, component: Presence, inner: { userId }, catalog };
		const view = await render(DataHarness<ComponentProps<typeof Presence>>, {
			...props,
			catalogState: 'pending'
		});
		await expect.poll(() => read.mock.settledResults[0]?.type).toBe('fulfilled');
		const trigger = page.getByRole('button', { name: /^Presence:/ });
		await expect.element(trigger).toHaveAccessibleName('Presence: Checking presence…');
		await view.rerender({ ...props, catalogState: 'error' });
		await expect.element(trigger).toHaveAccessibleName('Presence: Presence unavailable');
		await expect.element(trigger).toHaveAttribute('title', 'Presence unavailable');
		await view.rerender({ ...props, catalogState: 'success' });
		await expect.element(trigger).toHaveAccessibleName('Presence: 1 active labeler');
		await view.rerender({ ...props, catalog: [] });
		await expect.element(trigger).toHaveAccessibleName('Presence: No active labelers');
	});
	it('uses the workspace sample for confirmed counts, even when scoring is unsupported', async () => {
		const api = client();
		api.stats.header = () =>
			Promise.resolve({
				ok: true,
				value: {
					userId,
					datasetId: 'robots',
					sampledAt: '2026-04-04T10:00:00Z',
					serverDay: '2026-04-04',
					window: { start: '2026-04-04T00:00:00Z', end: '2026-04-05T00:00:00Z' },
					counts: { annotationTasksSubmitted: 99, finalTaskReviews: 98 },
					scoringStatus: 'unsupportedScoringVersion',
					confirmedAnnotationItems: 3,
					confirmedReviewItems: 30,
					annotationGoal: 20,
					reviewGoal: 30,
					streakDays: 5
				}
			});
		const open = vi.fn();
		await render(DataHarness<ComponentProps<typeof WorkspaceStreak>>, {
			api,
			userId,
			catalog,
			component: WorkspaceStreak,
			inner: { userId, datasetId: 'robots', name: 'Robots', compact: true, onstatistics: open }
		});
		const badge = page.getByRole('button', {
			name: /5 day streak · 3\/20 annotation items · 30\/30 review items · Flame lit/
		});
		await expect.element(badge).toBeVisible();
		(badge.element() as HTMLButtonElement).click();
		expect(open).toHaveBeenCalledOnce();
	});
	it('fetches the next server UTC day and drops the previous day’s counts', async () => {
		const api = client();
		let reads = 0;
		api.stats.header = () => {
			const first = ++reads === 1;
			const serverDay = first ? '2026-04-04' : '2026-04-05';
			return Promise.resolve({
				ok: true,
				value: {
					userId,
					datasetId: 'robots',
					serverDay,
					sampledAt: serverDay + (first ? 'T23:59:59.999Z' : 'T00:00:01Z'),
					window: { start: serverDay + 'T00:00:00Z', end: serverDay + 'T23:59:59Z' },
					counts: { annotationTasksSubmitted: 0, finalTaskReviews: 0 },
					streakDays: 5,
					confirmedAnnotationItems: first ? 20 : 0,
					confirmedReviewItems: 0,
					annotationGoal: 20,
					reviewGoal: 30
				}
			});
		};
		await render(DataHarness<ComponentProps<typeof WorkspaceStreak>>, {
			api,
			userId,
			catalog,
			component: WorkspaceStreak,
			inner: { userId, datasetId: 'robots', name: 'Robots', compact: true, onstatistics: () => {} }
		});
		await expect
			.element(page.getByRole('button', { name: /Flame lit · 2026-04-04/ }))
			.toBeVisible();
		await expect
			.element(page.getByRole('button', { name: /Flame unlit · 2026-04-05/ }))
			.toBeVisible();
		expect(reads).toBe(2);
	});
	it('bounds avatar identity and decoded dimensions', () => {
		expect(validAvatarId('18446744073709551615')).toBe(true);
		for (const id of ['0', '1/other', '18446744073709551616', '1.2'])
			expect(validAvatarId(id)).toBe(false);
		const png = new Uint8Array(24);
		const view = new DataView(png.buffer);
		for (const [i, n] of [
			[0, 0x89504e47],
			[4, 0x0d0a1a0a],
			[12, 0x49484452],
			[16, 96],
			[20, 96]
		] as const)
			view.setUint32(i, n);
		expect(avatarType(png)).toBe('image/png');
		view.setUint32(16, 257);
		expect(avatarType(png)).toBeUndefined();
	});
});
