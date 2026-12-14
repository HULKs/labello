import { describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { createLabelloApi, type ApiResult } from '#lib/api/client.js';
import {
	recordedCapabilities,
	type CapabilityManifest,
	type WorkAvailability,
	type WorkKind
} from '#lib/api/contract.js';
import { decodeDatasetSchema } from '#lib/api/dataset-schema.js';
import { workspace } from '#lib/strings/en.js';
import DataHarness from '#lib/test/DataHarness.svelte';
import { MemoryDrafts } from '#lib/test/memory-drafts.js';
import { WorkCoordinator } from '#lib/work/coordinator.svelte.js';
import WorkWorkspace from './WorkWorkspace.svelte';

const schema = decodeDatasetSchema({
	datasetId: 'season#1?%41',
	name: 'Pitch frames',
	labelClasses: [{ classId: 'ball', name: 'Ball', color: '#7ccbff', description: null }],
	tasks: [
		{
			taskId: 'ball-boxes',
			name: 'Ball boxes',
			annotationType: 'bounding_box',
			classIds: ['ball'],
			review: { workflow: 'approval' },
			skeleton: null,
			enabled: true
		}
	]
});

const raw: WorkAvailability = {
	passes: [
		{
			taskId: 'ball-boxes',
			pass: 'objects',
			available: false,
			reason: 'noObjects',
			history: false
		},
		{ taskId: 'ball-boxes', pass: 'overview', available: true, history: false }
	]
};
const open: WorkAvailability = {
	passes: [
		{ taskId: 'ball-boxes', pass: 'objects', available: true, history: false },
		{ taskId: 'ball-boxes', pass: 'overview', available: true, history: false }
	]
};

/** Mount the picker with availability answered per account by `answer`. */
async function mount(
	answer: (user: string, kind: WorkKind) => Promise<ApiResult<WorkAvailability>>,
	kind: WorkKind = 'annotation'
) {
	const api = createLabelloApi();
	const calls = { claims: 0, reads: [] as string[] };
	let user = 'first';
	api.datasetSchema = () => Promise.resolve({ ok: true, value: schema });
	api.capabilities = () =>
		Promise.resolve({ ok: true, value: recordedCapabilities as unknown as CapabilityManifest });
	api.workAvailability = (_dataset, role) => {
		calls.reads.push(user);
		return answer(user, role);
	};
	const refuse = () => {
		calls.claims += 1;
		return Promise.resolve({ ok: false as const, failure: { kind: 'unreachable' as const } });
	};
	api.openWorkspace = refuse;
	api.acquireWork = refuse;
	const work = new WorkCoordinator(api, {
		drafts: () => new MemoryDrafts(),
		channel: () => undefined
	});
	await page.viewport(1440, 900);
	const inner = { work, kind, datasetId: schema.datasetId, selection: undefined };
	const mounted = await render(DataHarness<typeof inner>, {
		component: WorkWorkspace,
		api,
		inner,
		userId: user,
		catalog: []
	});
	const switchAccount = async (next: string) => {
		user = next;
		await mounted.rerender({ userId: next });
	};
	return { calls, switchAccount };
}

const pass = (name: string) => page.getByRole('link', { name: `Ball boxes, ${name}` });

describe('workflow availability in the picker', () => {
	it('keeps every pass open until the server answers, then closes Objects on a raw image', async () => {
		let resolve!: (value: ApiResult<WorkAvailability>) => void;
		const { calls } = await mount(() => new Promise((done) => (resolve = done)));
		await expect.element(pass('Objects')).toHaveAttribute('href');
		await expect.element(pass('Objects')).not.toHaveAttribute('aria-disabled');
		resolve({ ok: true, value: raw });
		await expect.element(pass('Objects')).toHaveAttribute('aria-disabled', 'true');
		await expect.element(pass('Objects')).not.toHaveAttribute('href');
		await expect
			.element(pass('Objects'))
			.toHaveAccessibleDescription(workspace.passClosed.noObjects);
		await expect.element(page.getByText(/no objects to confirm/i).first()).not.toBeVisible();
		await expect
			.element(pass('Overview'))
			.toHaveAttribute(
				'href',
				'/datasets/season%231%3F%2541/annotate?workflow=ball-boxes&pass=overview'
			);
		await pass('Objects').click({ force: true });
		expect(calls.claims).toBe(0);
		expect(location.search).not.toContain('variant');
	});

	it('reopens Objects when a recheck finds new objects', async () => {
		let answer = raw;
		await mount(() => Promise.resolve({ ok: true, value: answer }));
		await expect.element(pass('Objects')).toHaveAttribute('aria-disabled', 'true');
		answer = open;
		await page.getByRole('button', { name: workspace.checkAvailability }).click();
		await expect.element(pass('Objects')).toHaveAttribute('href');
		await expect.element(pass('Objects')).not.toHaveAttribute('aria-disabled');
	});

	it('leaves passes open and offers a recheck when availability fails', async () => {
		let fail = true;
		await mount(() =>
			Promise.resolve(
				fail ? { ok: false, failure: { kind: 'unreachable' } } : { ok: true, value: raw }
			)
		);
		await expect.element(page.getByText(workspace.availabilityFailed)).toBeVisible();
		await expect.element(pass('Objects')).toHaveAttribute('href');
		fail = false;
		await page.getByRole('button', { name: workspace.checkAvailability }).click();
		await expect.element(pass('Objects')).toHaveAttribute('aria-disabled', 'true');
		await expect.element(page.getByText(workspace.availabilityFailed)).not.toBeInTheDocument();
	});

	it('reopens cached closed passes after a failed refresh, then uses a successful recheck', async () => {
		let fail = false;
		await mount(() =>
			Promise.resolve(
				fail ? { ok: false, failure: { kind: 'unreachable' } } : { ok: true, value: raw }
			)
		);
		await expect.element(pass('Objects')).toHaveAttribute('aria-disabled', 'true');
		fail = true;
		await page.getByRole('button', { name: workspace.checkAvailability }).click();
		await expect.element(page.getByText(workspace.availabilityFailed)).toBeVisible();
		await expect.element(pass('Objects')).toHaveAttribute('href');
		await expect.element(pass('Objects')).not.toHaveAttribute('aria-disabled');
		await expect
			.element(pass('Objects'))
			.not.toHaveAccessibleDescription(workspace.passClosed.noObjects);
		fail = false;
		await page.getByRole('button', { name: workspace.checkAvailability }).click();
		await expect.element(pass('Objects')).toHaveAttribute('aria-disabled', 'true');
		await expect.element(pass('Objects')).not.toHaveAttribute('href');
		await expect.element(page.getByText(workspace.availabilityFailed)).not.toBeInTheDocument();
	});

	it('never shows a previous account’s late answer', async () => {
		let late!: (value: ApiResult<WorkAvailability>) => void;
		const { calls, switchAccount } = await mount((user) =>
			user === 'first'
				? new Promise((done) => (late = done))
				: Promise.resolve({ ok: true, value: open })
		);
		await expect.poll(() => calls.reads).toEqual(['first']);
		await switchAccount('second');
		await expect.poll(() => calls.reads).toContain('second');
		late({ ok: true, value: raw });
		await new Promise((done) => setTimeout(done, 50));
		await expect.element(pass('Objects')).toHaveAttribute('href');
		await expect.element(pass('Objects')).not.toHaveAttribute('aria-disabled');
	});

	it('shows a closed pass’s reason on hover and keyboard focus without opening it', async () => {
		const passes = raw.passes.map((entry) => ({
			...entry,
			available: false,
			reason: 'annotationFinished' as const
		}));
		const { calls } = await mount(() => Promise.resolve({ ok: true, value: { passes } }));
		const reason = 'Nothing left to annotate';
		const tooltip = page.getByRole('tooltip');
		await expect.element(tooltip).not.toBeInTheDocument();
		for (const name of ['Objects', 'Overview']) {
			await expect.element(pass(name)).toHaveAccessibleDescription(reason);
			await expect.element(pass(name)).not.toHaveAttribute('href');
		}
		await pass('Objects').hover();
		await expect.element(tooltip).toHaveTextContent(reason);
		await page.getByRole('heading', { name: 'Choose a workflow' }).hover();
		await expect.element(tooltip).not.toBeInTheDocument();
		(pass('Objects').element() as HTMLElement).focus();
		await userEvent.tab();
		await expect.element(pass('Overview')).toHaveFocus();
		await expect.element(tooltip).toHaveTextContent(reason);
		await expect.element(pass('Overview')).toHaveAccessibleDescription(reason);
		await userEvent.keyboard('{Escape}');
		await expect.element(tooltip).not.toBeInTheDocument();
		await expect.element(pass('Overview')).toHaveFocus();
		expect(calls.claims).toBe(0);
	});

	it.each([
		['Overview', 'Objects'],
		['Objects', 'Overview']
	] as const)(
		'replaces the %s hint when hovering %s on compact screens',
		async (focused, hovered) => {
			const passes: WorkAvailability['passes'] = [
				{
					taskId: 'ball-boxes',
					pass: 'objects',
					available: false,
					reason: 'claimedByOthers',
					history: false
				},
				{
					taskId: 'ball-boxes',
					pass: 'overview',
					available: false,
					reason: 'objectsPending',
					history: false
				}
			];
			const { calls } = await mount(
				() => Promise.resolve({ ok: true, value: { passes } }),
				'review'
			);
			await page.viewport(320, 568);
			const reasons = {
				Objects: workspace.passClosed.claimedByOthers,
				Overview: workspace.passClosed.objectsPending
			};
			const check = page.getByRole('button', { name: workspace.checkAvailability });
			await check.hover();
			(check.element() as HTMLElement).focus();
			await userEvent.tab({ shift: true });
			if (focused === 'Objects') await userEvent.tab({ shift: true });
			await expect.element(pass(focused)).toHaveFocus();
			await expect.element(page.getByRole('tooltip', { name: reasons[focused] })).toBeVisible();
			await pass(hovered).hover();
			await expect.element(page.getByRole('tooltip', { name: reasons[hovered] })).toBeVisible();
			await expect
				.element(page.getByRole('tooltip', { name: reasons[focused] }))
				.not.toBeInTheDocument();
			await userEvent.keyboard('{Escape}');
			await expect.element(page.getByRole('tooltip')).not.toBeInTheDocument();
			await expect.element(pass(focused)).toHaveFocus();
			expect(calls.claims).toBe(0);
		}
	);

	it('keeps an exhausted review pass with history open for Previous', async () => {
		const exhausted: WorkAvailability = {
			passes: [
				{
					taskId: 'ball-boxes',
					pass: 'objects',
					available: false,
					reason: 'nothingAwaitingReview',
					history: true
				},
				{
					taskId: 'ball-boxes',
					pass: 'overview',
					available: false,
					reason: 'nothingAwaitingReview',
					history: false
				}
			]
		};
		await mount(() => Promise.resolve({ ok: true, value: exhausted }), 'review');
		await expect.element(pass('Overview')).toHaveAttribute('aria-disabled', 'true');
		await expect
			.element(pass('Objects'))
			.toHaveAttribute('href', '/datasets/season%231%3F%2541/review?workflow=ball-boxes');
		await expect.element(page.getByText(/nothing awaits review/i).first()).not.toBeVisible();
		await expect
			.element(pass('Objects'))
			.toHaveAccessibleDescription(workspace.passHistory('objects'));
	});
});
