import { describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { createLabelloApi, type ApiResult, type LabelloApi } from '#lib/api/client.js';
import type { QueueChoices, WorkspaceOutcome } from '#lib/api/contract.js';
import { recorded } from '#lib/dev/fixtures.js';
import { scenarioFetch } from '#lib/dev/scenario-fetch.js';
import { scenarioCsrfToken, scenarioSelection, type ScenarioName } from '#lib/dev/scenarios.js';
import { recordedCapabilities, type CapabilityManifest } from '#lib/api/contract.js';
import { decodeDatasetSchema } from '#lib/api/dataset-schema.js';
import { canvas as canvasCopy, start, work as copy, workspace } from '#lib/strings/en.js';
import {
	boundaryWait,
	WorkCoordinator,
	type Scheduler,
	type StrandedInput
} from '#lib/work/coordinator.svelte.js';
import { MemoryDrafts } from '#lib/test/memory-drafts.js';
import WithActions from '#lib/test/WithActions.svelte';
import WorkWorkspace from './WorkWorkspace.svelte';

const reads = {
	schema: {
		data: decodeDatasetSchema({
			datasetId: 'ds',
			name: 'Pitch frames',
			labelClasses: [{ classId: 'pixel', name: 'Pixel', color: '#7ccbff', description: null }],
			tasks: [
				{
					taskId: scenarioSelection.taskId,
					name: 'Pixel boxes',
					annotationType: 'bounding_box',
					classIds: ['pixel'],
					review: { workflow: 'none' },
					skeleton: null,
					enabled: true
				}
			]
		}),
		isError: false
	},
	capabilities: { data: recordedCapabilities as unknown as CapabilityManifest },
	progress: { data: undefined, isError: false }
};

const boxHandles = () => page.getByTestId('box-handles');

async function moveBox() {
	await expect.element(boxHandles()).toBeVisible();
	(page.getByRole('application', { name: canvasCopy.label }).element() as HTMLElement).focus();
	await userEvent.keyboard('{ArrowRight}');
}

async function mount(
	scenario: ScenarioName,
	options: {
		start?: boolean;
		holdAcquire?: (call: number) => Promise<ApiResult<WorkspaceOutcome>> | undefined;
		drafts?: MemoryDrafts;
		workCommand?: LabelloApi['workCommand'];
		search?: boolean;
		/** Someone else changes the object after it was first displayed. */
		changes?: boolean;
		/** Answers the item-boundary queue read, which a confirmation waits on. */
		holdChoices?: () => Promise<ApiResult<QueueChoices>> | undefined;
		scheduler?: Scheduler;
		viewport?: [number, number];
	} = {}
) {
	const seen: string[] = [];
	const bodies: string[] = [];
	const fetch = scenarioFetch(scenario);
	const api = createLabelloApi({
		fetch: async (request) => {
			const body = request.method === 'POST' ? await request.clone().text() : '';
			// Reservations ahead are covered by queue.spec.ts.
			if (!body.includes('"prefetch":true')) seen.push(new URL(request.url).pathname);
			if (body) bodies.push(body);
			return fetch(request);
		},
		csrfToken: () => scenarioCsrfToken
	});
	// Image bytes come from the same scenario, resolved against this origin.
	const imageFetch = (url: string, init: { signal: AbortSignal }) =>
		fetch(new Request(new URL(url, location.origin), init));
	let acquires = 0;
	let displays = 0;
	const displayWork: typeof api.displayWork = async (target) => {
		const result = await api.displayWork(target);
		displays += 1;
		if (!options.changes || displays === 1 || !result.ok || !result.value.editor) return result;
		const { editor } = result.value;
		const annotations = editor.annotations.map((entry) => ({
			...entry,
			version: entry.version + 1
		}));
		return { ok: true, value: { ...result.value, editor: { ...editor, annotations } } };
	};
	const drafts = options.drafts ?? new MemoryDrafts();
	const work = new WorkCoordinator(
		{
			...api,
			displayWork,
			workCommand: (body) => options.workCommand?.(body) ?? api.workCommand(body),
			queueChoices: (body) => options.holdChoices?.() ?? api.queueChoices(body),
			acquireWork: (body) => options.holdAcquire?.(++acquires) ?? api.acquireWork(body)
		},
		{ drafts: () => drafts, channel: () => undefined, scheduler: options.scheduler }
	);
	work.follow(scenarioSelection, 'scenario-annotator');
	if (options.start ?? true) work.start(scenarioSelection);
	await page.viewport(...(options.viewport ?? [1440, 900]));
	const props = {
		work,
		kind: 'annotation' as const,
		datasetId: scenarioSelection.datasetId,
		reads
	};
	const rendered = await render(WithActions, {
		component: WorkWorkspace,
		inner: { ...props, selection: scenarioSelection, imageFetch },
		search: options.search ?? false
	});
	// The workspace renders inside an action scope, as in the shell.
	const screen = {
		rerender: (next: {
			work: WorkCoordinator;
			selection: { datasetId: string; taskId: string } | undefined;
		}) => rendered.rerender({ component: WorkWorkspace, inner: { ...props, ...next, imageFetch } })
	};
	const sent = (path: string) => seen.filter((seenPath) => seenPath.endsWith(path)).length;
	const confirms = () => bodies.filter((body) => body.includes('"kind":"confirm"')).length;
	return { work, screen, sent, confirms, drafts };
}

/** An earlier session's record of the object, as recovery lists it. */
function earlier(id: string, x: number): StrandedInput {
	return {
		id,
		origin: 'earlierSession',
		selection: { ...scenarioSelection },
		imageId: 'img-a',
		object: 'annotation:ann-1',
		assignmentId: `assignment-${id}`,
		geometry: { kind: 'box', x, y: 0.1, width: 0.4, height: 0.4 },
		device: { key: `key-${id}`, revision: `revision-${id}` }
	};
}
const confirmButton = () => page.getByRole('button', { name: copy.confirm });

describe('work workspace', () => {
	it('names the claimed object and confirms it with the Space shortcut', async () => {
		await mount('claimed');
		await expect.element(boxHandles()).toBeVisible();
		await expect.element(page.getByTestId('work-inspector')).not.toBeInTheDocument();
		await userEvent.keyboard('i');
		await expect
			.element(page.getByTestId('object-source'))
			.toHaveTextContent(workspace.source.annotation);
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

	it('shows the first Objects frame already focused and preserves later manual framing', async () => {
		const paintedZooms: number[] = [];
		const insertedZooms: number[] = [];
		let frame: number;
		const sample = (values: number[]) => {
			const canvas = document.querySelector('[data-testid="viewport"]');
			if (canvas?.querySelector('img')) values.push(Number(canvas.getAttribute('data-zoom')));
		};
		const observeFrame = () => {
			sample(paintedZooms);
			frame = requestAnimationFrame(observeFrame);
		};
		const observer = new MutationObserver(() => sample(insertedZooms));
		observer.observe(document.body, { childList: true, subtree: true, attributes: true });
		frame = requestAnimationFrame(observeFrame);
		try {
			await mount('claimed');
			const canvas = page.getByRole('application', { name: canvasCopy.label });
			await expect.element(confirmButton()).toHaveAttribute('aria-disabled', 'false');
			await expect.poll(() => paintedZooms.length).toBeGreaterThan(0);
			expect(insertedZooms.length).toBeGreaterThan(0);
			expect(paintedZooms.every((zoom) => zoom > 1)).toBe(true);
			expect(insertedZooms.every((zoom) => zoom > 1)).toBe(true);
			observer.disconnect();
			cancelAnimationFrame(frame);
			const framing = () => canvas.element().querySelector('img')?.getAttribute('style');
			const initial = framing();
			await page.getByRole('button', { name: 'Refocus', exact: true }).click();
			expect(framing()).toBe(initial);
			await page.getByRole('button', { name: 'Fit', exact: true }).click();
			await expect.element(canvas).toHaveAttribute('data-zoom', '1');
			await moveBox();
			await expect.element(canvas).toHaveAttribute('data-zoom', '1');
			(canvas.element() as HTMLElement).focus();
			await userEvent.keyboard('l');
			await expect
				.element(canvas.getByAltText('', { exact: true }))
				.toHaveAttribute('data-quality', 'original');
			await expect.element(canvas).toHaveAttribute('data-zoom', '1');
		} finally {
			observer.disconnect();
			cancelAnimationFrame(frame);
		}
	});

	it('shows the claimed image in the viewport and loads original detail on request', async () => {
		await mount('claimed');
		const canvas = page.getByRole('application', { name: canvasCopy.label });
		await expect.element(canvas).toBeVisible();
		const picture = canvas.getByAltText('', { exact: true });
		await expect.element(picture).toHaveAttribute('data-quality', 'preview');
		await userEvent.keyboard('l');
		await expect.element(picture).toHaveAttribute('data-quality', 'original');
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
			.toHaveAccessibleDescription(`${workspace.unavailable.waiting} ${copy.confirmShortcutHint}`);
	});

	it('shows the request reference for a rejected request', async () => {
		await mount('errorEnvelope');
		await expect
			.element(page.getByText(copy.reference(recorded.errorEnvelope.requestId)))
			.toBeVisible();
	});

	it('asks for a reload after a conflict and keeps the primary decision unavailable', async () => {
		await mount('conflict', { changes: true });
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
		const alert = page.getByRole('alert').filter({ hasText: copy.unknownOutcome(copy.confirm) });
		await expect.element(alert).toBeVisible();
		await alert.getByRole('button', { name: copy.retryNamed(copy.confirm) }).click();
		await expect.element(page.getByRole('heading', { name: copy.empty.title })).toBeVisible();
	});

	it('locks the box while a lost confirmation’s outcome is unknown', async () => {
		const { work } = await mount('duplicateReceipt');
		await moveBox();
		const moved = work.draft?.local;
		await confirmButton().click();
		await expect
			.element(page.getByRole('alert').filter({ hasText: copy.unknownOutcome(copy.confirm) }))
			.toBeVisible();
		await expect.element(boxHandles()).not.toBeInTheDocument();
		expect(work.draft?.local).toEqual(moved);
	});

	it('keeps the actual Overview and Review edits available for copying and discard', async () => {
		const { work } = await mount('otherTab');
		const entry = {
			origin: 'takeover',
			selection: scenarioSelection,
			imageId: 'img',
			object: 'overview'
		} as const;
		work.stranded = [
			{
				...entry,
				id: 'one',
				geometry: {
					kind: 'overview',
					changes: [
						{
							kind: 'add',
							annotationId: 'local-1',
							classId: 'robot',
							geometry: {
								kind: 'pose',
								templateRevision: 'v1',
								slots: [{ state: 'absent' }, { state: 'occluded', x: 0.25, y: 0.5 }]
							}
						},
						{ kind: 'remove', annotationId: 'old', expectedVersion: 3 }
					]
				}
			},
			{
				...entry,
				id: 'two',
				geometry: {
					kind: 'review',
					changes: [
						{
							kind: 'annotation',
							change: {
								kind: 'edit',
								annotationId: 'box-1',
								expectedVersion: 2,
								geometry: { kind: 'box', x: 0.1, y: 0.2, width: 0.3, height: 0.4 }
							}
						},
						{
							kind: 'disposition',
							objectGroupId: 'guide-1',
							expectedVersion: 1,
							replacement: { kind: 'exclude', reason: 'other', note: 'outside frame' }
						}
					],
					comment: 'Please check'
				}
			}
		];
		const panel = page.getByTestId('stranded-changes');
		const values = [
			'local-1',
			'robot',
			'Point 1 not present',
			'Point 2 occluded at 25.0%, 50.0%',
			'old version 3',
			'box-1',
			'Width 30.0%',
			'guide-1',
			'outside frame',
			'Please check'
		];
		await expect.element(panel).toBeVisible();
		const copied = work.strandedText();
		await panel.getByRole('button', { name: 'Discard my changes' }).click();
		const dialog = page.getByTestId('discard-list');
		await expect.element(dialog).toBeVisible();
		for (const text of values) {
			expect(copied).toContain(text);
			expect(panel.element().textContent).toContain(text);
			expect(dialog.element().textContent).toContain(text);
		}
	});

	it('lists every unsettled entry, oldest first, until it is copied or discarded', async () => {
		const { work } = await mount('otherTab');
		await expect.element(page.getByRole('heading', { name: copy.takeover.title })).toBeVisible();
		let sequence = 0;
		const entry = (
			imageId: string,
			x: number,
			origin: StrandedInput['origin'] = 'takeover'
		): StrandedInput => ({
			id: `draft/${imageId}#${(sequence += 1)}`,
			origin,
			selection: { ...scenarioSelection },
			imageId,
			object: 'annotation:ann-1',
			assignmentId: `assignment-${imageId}`,
			geometry: { kind: 'box', x, y: 0.1, width: 0.4, height: 0.4 }
		});
		work.stranded = [entry('img-a', 0.39)];
		const panel = page.getByTestId('stranded-changes');
		const only = { takeover: true, earlier: false };
		await expect
			.element(panel.getByRole('heading', { name: copy.stranded.title(1, only) }))
			.toBeVisible();
		await expect
			.element(panel.getByTestId('stranded-values'))
			.toHaveTextContent('Left 39.0%, Top 10.0%, Width 40.0%, Height 40.0%');
		// Later strands and an earlier session's record are added, never replacing one shown.
		work.stranded = [
			...work.stranded,
			entry('img-a', 0.45),
			entry('img-a', 0.41, 'earlierSession')
		];
		const both = { takeover: true, earlier: true };
		await expect
			.element(panel.getByRole('heading', { name: copy.stranded.title(3, both) }))
			.toBeVisible();
		const values = panel.getByTestId('stranded-values');
		const lefts = () => values.elements().map((value) => value.textContent?.trim().split(',')[0]);
		await vi.waitFor(() => expect(lefts()).toEqual(['Left 39.0%', 'Left 45.0%', 'Left 41.0%']));
		await expect
			.element(panel.getByText(copy.stranded.entry('img-a', 'earlierSession')))
			.toBeVisible();
		// The read-only notice and Take over stay available beside it.
		await expect.element(page.getByRole('button', { name: 'Take over' })).toBeVisible();
		expect(work.hasUnsavedInput).toBe(true);
		expect(work.leavingLosesInput).toBe(true);
		await panel.getByRole('button', { name: 'Discard my changes' }).click();
		await page.getByRole('dialog').getByRole('button', { name: 'Discard them' }).click();
		await expect.element(panel).not.toBeInTheDocument();
		expect(work.hasUnsavedInput).toBe(false);
		expect(work.leavingLosesInput).toBe(false);
	});

	it('discards from command search exactly what its confirmation listed, keeping later arrivals', async () => {
		const drafts = new MemoryDrafts();
		const { work } = await mount('otherTab', { drafts, search: true });
		await expect.element(page.getByRole('heading', { name: copy.takeover.title })).toBeVisible();
		for (const id of ['a', 'b']) drafts.records.set(`key-${id}`, { revision: `revision-${id}` });
		work.stranded = [earlier('a', 0.39)];
		const panel = page.getByTestId('stranded-changes');
		await expect.element(panel).toBeVisible();

		await userEvent.keyboard('{Control>}k{/Control}');
		await expect.element(page.getByRole('dialog', { name: 'Search actions' })).toBeVisible();
		await userEvent.keyboard('Discard my changes');
		await expect.element(page.getByRole('option', { name: /Discard my changes/ })).toBeVisible();
		await userEvent.keyboard('{Enter}');
		const ask = page.getByRole('dialog', { name: copy.stranded.discard.title(1) });
		await expect.element(ask).toBeVisible();
		await expect
			.element(ask.getByText('Left 39.0%, Top 10.0%, Width 40.0%, Height 40.0%'))
			.toBeVisible();
		// Nothing goes before the user confirms.
		expect(work.stranded.map((entry) => entry.id)).toEqual(['a']);

		// Another tab's newer edit arrives while the confirmation is open.
		work.stranded = [...work.stranded, earlier('b', 0.41)];
		await expect.element(ask.getByText(copy.stranded.discard.arrived(1))).toBeVisible();
		await expect.element(ask.getByText(/Left 41\.0%/)).not.toBeInTheDocument();
		await ask.getByRole('button', { name: 'Discard them' }).click();
		await expect.element(ask).not.toBeInTheDocument();
		expect(work.stranded.map((entry) => entry.id)).toEqual(['b']);
		await vi.waitFor(() => expect([...drafts.records.keys()]).toEqual(['key-b']));
		await expect.element(panel.getByText(/Left 41\.0%/)).toBeVisible();
	});

	it('shows pending and failed discards until the exact deletion commits', async () => {
		const drafts = new MemoryDrafts();
		const { work } = await mount('otherTab', { drafts });
		await expect.element(page.getByRole('heading', { name: copy.takeover.title })).toBeVisible();
		drafts.records.set('key-a', { revision: 'revision-a' });
		work.stranded = [earlier('a', 0.39)];
		const panel = page.getByTestId('stranded-changes');
		await panel.getByRole('button', { name: 'Discard my changes' }).click();
		const ask = page.getByRole('dialog');
		const confirm = ask.getByRole('button', { name: 'Discard them' });
		drafts.fail('remove', 'failed', 2);
		await confirm.click();
		await expect.element(ask.getByRole('alert')).toHaveTextContent(copy.stranded.discard.failed);
		await expect.element(ask.getByText(/Left 39\.0%/)).toBeVisible();
		drafts.hold();
		await confirm.click();
		await expect.element(confirm).toBeDisabled();
		await expect.element(ask.getByText(copy.stranded.discard.pending)).toBeVisible();
		expect(drafts.records.has('key-a')).toBe(true);
		expect(work.leavingLosesInput).toBe(true);
		drafts.release();
		await expect.element(ask).not.toBeInTheDocument();
		await expect
			.element(page.getByRole('button', { name: 'Workflow panel', exact: true }))
			.toHaveFocus();
		expect(drafts.records.has('key-a')).toBe(false);
		expect(work.stranded).toHaveLength(0);
	});

	it('removes settled revisions from a discard question and never substitutes a new arrival', async () => {
		const { work } = await mount('otherTab');
		await expect.element(page.getByRole('heading', { name: copy.takeover.title })).toBeVisible();
		const a = earlier('a', 0.39);
		const b = earlier('b', 0.41);
		const c = earlier('c', 0.42);
		work.stranded = [a, b];
		const panel = page.getByTestId('stranded-changes');
		await panel.getByRole('button', { name: 'Discard my changes' }).click();
		const list = page.getByTestId('discard-list');
		await expect.element(list).toBeVisible();
		work.stranded = [b, c];
		await expect.element(list.getByText(/Left 39\.0%/)).not.toBeInTheDocument();
		await expect.element(list.getByText(/Left 41\.0%/)).toBeVisible();
		await expect.element(list.getByText(/Left 42\.0%/)).not.toBeInTheDocument();
		work.stranded = [c];
		await expect.element(list).not.toBeInTheDocument();
		await expect.element(panel.getByText(/Left 42\.0%/)).toBeVisible();
	});

	it('lists a row below the fold in the discard confirmation, and Keep them discards nothing', async () => {
		const { work } = await mount('otherTab');
		await expect.element(page.getByRole('heading', { name: copy.takeover.title })).toBeVisible();
		work.stranded = Array.from({ length: 30 }, (_, index) => earlier(`row-${index}`, index / 100));
		const panel = page.getByTestId('stranded-changes');
		const rows = panel.getByTestId('stranded-values');
		await vi.waitFor(() => expect(rows.elements()).toHaveLength(30));
		const last = rows.elements().at(-1);
		expect(last && last.getBoundingClientRect().top).toBeGreaterThan(window.innerHeight);

		await panel.getByRole('button', { name: 'Discard my changes' }).click();
		const ask = page.getByRole('dialog', { name: copy.stranded.discard.title(30) });
		await expect.element(ask).toBeVisible();
		const listed = ask.getByTestId('discard-list').getByRole('listitem');
		await vi.waitFor(() => expect(listed.elements()).toHaveLength(30));
		await expect
			.element(ask.getByText('Left 29.0%, Top 10.0%, Width 40.0%, Height 40.0%'))
			.toBeInTheDocument();
		await ask.getByRole('button', { name: copy.stranded.discard.cancel }).click();
		await expect.element(ask).not.toBeInTheDocument();
		expect(work.stranded).toHaveLength(30);
	});

	it('keeps Confirm unavailable after a failed recovery scan until the device is checked again', async () => {
		const drafts = new MemoryDrafts();
		drafts.fail('others');
		const { confirms, work } = await mount('claimed', { drafts });
		await vi.waitFor(() => expect(work.draft?.recovery).toBe('failed'), { timeout: 3000 });
		const notice = page.getByTestId('recovery-failed');
		await expect.element(notice.getByText(copy.recoveryFailed.title)).toBeVisible();
		await expect.element(confirmButton()).toHaveAttribute('aria-disabled', 'true');
		await userEvent.keyboard(' ');
		await new Promise((done) => setTimeout(done, 50));
		expect(confirms()).toBe(0);
		await notice.getByRole('button', { name: 'Check this device again' }).click();
		await expect.element(notice).not.toBeInTheDocument();
		await expect.element(confirmButton()).toHaveAttribute('aria-disabled', 'false');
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
			.toHaveAccessibleDescription(
				`${workspace.unavailable.notStarted} ${copy.confirmShortcutHint}`
			);
		await userEvent.keyboard(' ');
		expect(sent('/acquire')).toBe(0);
		expect(sent('/workspaces')).toBe(0);
		await notice.getByRole('button', { name: start.open }).click();
		await expect.element(boxHandles()).toBeVisible();
		await userEvent.keyboard('i');
		await expect
			.element(page.getByTestId('object-source'))
			.toHaveTextContent(workspace.source.annotation);
		expect(sent('/acquire')).toBe(1);
	});

	it.each([
		['before the shell reports the new route', false],
		['after the shell reports the new route', true]
	] as const)(
		'cannot confirm the previous object %s without a workflow',
		async (_when, followed) => {
			const { work, screen, confirms } = await mount('claimed');
			await expect.element(confirmButton()).toHaveAttribute('aria-disabled', 'false');
			await screen.rerender({ work, selection: undefined });
			if (followed) work.follow(undefined, 'scenario-annotator');
			await expect
				.element(page.getByRole('heading', { name: workspace.choose.annotate.title }))
				.toBeVisible();
			await expect.element(page.getByRole('link', { name: 'Pixel boxes, Objects' })).toBeVisible();
			await expect.element(confirmButton()).toHaveAttribute('aria-disabled', 'true');
			await userEvent.keyboard(' ');
			await confirmButton().click({ force: true });
			await new Promise((done) => setTimeout(done, 50));
			expect(confirms()).toBe(0);
		}
	);

	it.each([
		['goes Back to the same workflow', scenarioSelection],
		['opens a different workflow', { datasetId: scenarioSelection.datasetId, taskId: 'elsewhere' }]
	] as const)(
		'keeps the live region quiet when a held next acquire answers after the visitor %s',
		async (_where, destination) => {
			let answer: (value: ApiResult<WorkspaceOutcome>) => void = () => {};
			const held = new Promise<ApiResult<WorkspaceOutcome>>((resolve) => (answer = resolve));
			const { work, screen } = await mount('claimed', {
				holdAcquire: (call) => (call === 2 ? held : undefined)
			});
			const status = page.getByTestId('work-status');
			await confirmButton().click();
			await expect.element(page.getByRole('heading', { name: copy.empty.title })).toBeVisible();
			await page.getByRole('button', { name: copy.checkAgain }).click();
			await expect.element(status).toHaveTextContent(copy.confirmed);

			// The Labello link leaves the workflow ...
			await screen.rerender({ work, selection: undefined });
			work.follow(undefined, 'scenario-annotator');
			// ... and Back, or another workflow's link, shows an idle workspace.
			await screen.rerender({ work, selection: { ...destination } });
			work.follow({ ...destination }, 'scenario-annotator');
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

	it.each([
		[1440, 900],
		// The decision bar wraps here: no reason line may take height from the canvas.
		[390, 844]
	] as const)(
		'keeps the picture and its objects in place at %ix%i, without edits or decisions, while the next object opens',
		async (width, height) => {
			// The confirmation's next item waits for the boundary read, so the workspace stays in acquisition.
			let answer: (value: ApiResult<QueueChoices>) => void = () => {};
			const held = new Promise<ApiResult<QueueChoices>>((resolve) => (answer = resolve));
			let boundary = false;
			await mount('claimed', {
				viewport: [width, height],
				holdChoices: () => (boundary ? held : undefined),
				// The boundary waits for its answer rather than its time limit.
				scheduler: {
					after(ms, run) {
						if (ms === boundaryWait) return () => {};
						const handle = setTimeout(run, ms);
						return () => clearTimeout(handle);
					}
				}
			});
			const canvas = page.getByRole('application', { name: canvasCopy.label });
			const image = canvas.getByAltText('', { exact: true });
			await expect.element(image).toHaveAttribute('data-quality', 'preview');
			await expect
				.poll(() => canvas.element().querySelectorAll('[data-object-id]').length)
				.toBeGreaterThan(0);
			const surface = canvas.element();
			const picture = image.element();
			const objects = () =>
				Array.from(surface.querySelectorAll('[data-object-id]'), (node) =>
					node.getAttribute('data-object-id')
				);
			const original = objects();
			const box = () => {
				const { x, y, width, height } = surface.getBoundingClientRect();
				return { x, y, width, height };
			};
			const before = box();
			boundary = true;
			await confirmButton().click();

			const item = page.getByTestId('work-item');
			await expect.element(item).toHaveAttribute('aria-busy', 'true');
			await expect.element(item.getByRole('status')).not.toBeInTheDocument();
			// The same canvas and picture, at the same size: nothing unmounts or refits.
			expect(canvas.element()).toBe(surface);
			expect(image.element()).toBe(picture);
			expect(box()).toEqual(before);
			expect(objects()).toEqual(original);
			await expect.element(boxHandles()).not.toBeInTheDocument();
			await expect.element(confirmButton()).toHaveAttribute('aria-disabled', 'true');
			// The reason stays the decision's description without being drawn.
			await expect
				.element(confirmButton())
				.toHaveAccessibleDescription(
					`${workspace.unavailable.opening} ${copy.confirmShortcutHint}`
				);
			expect(box()).toEqual(before);

			// A terminal next outcome drops the retained picture.
			answer({ ok: false, failure: { kind: 'unreachable' } });
			await expect.element(page.getByRole('heading', { name: copy.empty.title })).toBeVisible();
			await expect.element(item).not.toBeInTheDocument();
		}
	);

	it('shows another tab’s object read-only and takes it over with one decision', async () => {
		await mount('otherTab');
		const notice = page
			.getByRole('status')
			.filter({ has: page.getByRole('heading', { name: copy.takeover.title }) });
		await expect.element(notice).toBeVisible();
		await expect.element(page.getByTestId('viewport')).toHaveAccessibleDescription(/View only/);
		await expect
			.element(confirmButton())
			.toHaveAccessibleDescription(`${workspace.unavailable.readOnly} ${copy.confirmShortcutHint}`);
		await notice.getByRole('button', { name: 'Take over' }).click();
		await expect.element(boxHandles()).toBeVisible();
		await expect.element(confirmButton()).toHaveAttribute('aria-disabled', 'false');
	});

	it('says "Saved on this device" only after the device commit', async () => {
		const drafts = new MemoryDrafts();
		await mount('claimed', { drafts });
		await expect.element(boxHandles()).toBeVisible();
		drafts.hold();
		await moveBox();
		const status = page.getByTestId('save-status');
		await expect.element(status).toHaveTextContent(copy.save.deviceSaving);
		drafts.release();
		await expect.element(status).toHaveTextContent(copy.save.device);
	});

	it.each([
		['serverUnreachable', 'serverUnreachableUnprotected'],
		['serverFailed', 'serverFailedUnprotected'],
		['upgradeRequired', 'upgradeRequiredUnprotected']
	] as const)('reports %s only once this edit reaches the device', async (saved, unsaved) => {
		const drafts = new MemoryDrafts();
		await mount('claimed', {
			drafts,
			workCommand: () => {
				if (saved === 'upgradeRequired')
					return Promise.resolve({
						ok: true,
						value: { outcome: 'blocked', reason: 'requiresUpgradedDataset' }
					});
				if (saved === 'serverFailed')
					return Promise.resolve({ ok: false, failure: { kind: 'unexpected', status: 422 } });
				return Promise.resolve({ ok: false, failure: { kind: 'unreachable' } });
			}
		});
		await moveBox();
		await expect.element(page.getByTestId('save-status')).toHaveTextContent(copy.save.device);
		drafts.hold();
		try {
			await moveBox();
			await expect.element(page.getByText(copy.save[unsaved])).toBeVisible();
			await expect.element(page.getByText(copy.save[saved])).not.toBeInTheDocument();
		} finally {
			drafts.release();
		}
		await expect.element(page.getByText(copy.save[saved])).toBeVisible();
	});

	it('blocks editing after a failed device read until Retry, without deciding silently (D12)', async () => {
		const drafts = new MemoryDrafts();
		drafts.fail('read');
		await mount('claimed', { drafts });
		const dialog = page.getByRole('dialog', { name: copy.protection.title });
		await expect.element(dialog).toBeVisible();
		await expect.element(page.getByTestId('viewport')).toHaveAccessibleDescription(/View only/);
		await expect.element(confirmButton()).toHaveAttribute('aria-disabled', 'true');
		// Retry is the primary, least destructive choice and takes focus.
		const retry = dialog.getByRole('button', { name: copy.retry });
		await expect.element(retry).toHaveFocus();
		await retry.click();
		await expect.element(dialog).not.toBeInTheDocument();
		await expect.element(boxHandles()).toBeVisible();
		expect(drafts.calls.filter((call) => call === 'read')).toHaveLength(2);
	});

	it('keeps the protection choice after Escape and continues unprotected only on request', async () => {
		const drafts = new MemoryDrafts();
		drafts.fail('read');
		await mount('claimed', { drafts });
		const dialog = page.getByRole('dialog', { name: copy.protection.title });
		await expect.element(dialog).toBeVisible();
		await userEvent.keyboard('{Escape}');
		await expect.element(dialog).not.toBeInTheDocument();
		await expect.element(page.getByTestId('viewport')).toHaveAccessibleDescription(/View only/);
		const inline = page.getByRole('alert').filter({ hasText: copy.protection.title });
		await inline.getByRole('button', { name: 'Continue without local protection' }).click();
		await expect.element(boxHandles()).toBeVisible();
		await moveBox();
		await expect.element(page.getByTestId('save-status')).toHaveTextContent(copy.save.unprotected);
	});
});
