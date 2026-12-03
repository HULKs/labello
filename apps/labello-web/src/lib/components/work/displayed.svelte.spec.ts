import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { createLabelloApi } from '#lib/api/client.js';
import {
	recordedCapabilities,
	type AnnotationCommand,
	type CapabilityManifest
} from '#lib/api/contract.js';
import { decodeDatasetSchema } from '#lib/api/dataset-schema.js';
import { scenarioFetch } from '#lib/dev/scenario-fetch.js';
import { scenarioCsrfToken } from '#lib/dev/scenarios.js';
import { workbenchSchema } from '#lib/dev/workbench.js';
import { actionCopy, canvas as canvasCopy, guide, workspace } from '#lib/strings/en.js';
import { MemoryDrafts } from '#lib/test/memory-drafts.js';
import WithActions from '#lib/test/WithActions.svelte';
import { WorkCoordinator } from '#lib/work/coordinator.svelte.js';
import WorkWorkspace from './WorkWorkspace.svelte';

const reads = {
	schema: { data: decodeDatasetSchema(workbenchSchema), isError: false },
	capabilities: { data: recordedCapabilities as unknown as CapabilityManifest },
	progress: { data: undefined }
};

/** The workspace on a workbench workflow. Images in `held` wait for `release`. */
async function mount(taskId: string, held: string[] = []) {
	const fetch = scenarioFetch('workbench');
	const sent: AnnotationCommand[] = [];
	const api = createLabelloApi({
		fetch: async (request) => {
			if (request.url.endsWith('/work/command'))
				sent.push((await request.clone().json()) as AnnotationCommand);
			return fetch(request);
		},
		csrfToken: () => scenarioCsrfToken
	});
	let release = () => {};
	const gate = new Promise<void>((open) => (release = open));
	const imageFetch = async (url: string, init: { signal: AbortSignal }) => {
		if (held.some((id) => url.includes(`/${id}/`))) await gate;
		return fetch(new Request(new URL(url, location.origin), init));
	};
	const drafts = new MemoryDrafts();
	const work = new WorkCoordinator(api, { drafts: () => drafts, channel: () => undefined });
	const selection = { datasetId: 'robots', taskId };
	work.follow(selection, 'annotator');
	work.start(selection);
	await page.viewport(1440, 900);
	await render(WithActions, {
		component: WorkWorkspace,
		inner: { work, kind: 'annotation', datasetId: 'robots', reads, selection, imageFetch },
		search: false
	});
	return { work, sent, release: () => release() };
}

const decide = () => page.getByRole('button', { name: actionCopy.confirmAndNext.label });
const picture = () => page.getByRole('application', { name: canvasCopy.label });

beforeEach(() => sessionStorage.clear());

describe('decisions are made on what is displayed', () => {
	it('keeps every decision closed while the previous image is still on screen', async () => {
		const { work, sent, release } = await mount('robot-boxes', ['frame-2']);
		await expect.element(decide()).toHaveAttribute('aria-disabled', 'false');
		await userEvent.keyboard(' ');
		await vi.waitFor(() =>
			expect(work.view.kind === 'claimed' && work.view.displayed && work.view.item.imageId).toBe(
				'frame-2'
			)
		);
		await vi.waitFor(() => expect(work.draft?.recovery).toBe('done'));
		// frame-1 is still the picture: nothing of frame-2 may be drawn or decided.
		expect(picture().element().querySelector('img')).not.toBeNull();
		await expect.element(decide()).toHaveAttribute('aria-disabled', 'true');
		await expect
			.element(decide())
			.toHaveAccessibleDescription(new RegExp(workspace.unavailable.opening));
		await expect.element(page.getByTestId('box-overlay')).not.toBeInTheDocument();
		await userEvent.keyboard(' ');
		await userEvent.keyboard('a');
		await userEvent.keyboard('d');
		await userEvent.keyboard('s');
		expect(sent).toHaveLength(1);

		release();
		await expect.element(decide()).toHaveAttribute('aria-disabled', 'false');
		await expect.element(page.getByTestId('box-overlay')).toBeInTheDocument();
	});

	it('Reset is one undoable edit, and an untouched prediction stays untouched', async () => {
		const { work, sent } = await mount('robot-boxes');
		await expect.element(decide()).toHaveAttribute('aria-disabled', 'false');
		await userEvent.keyboard(' ');
		const left = page.getByLabelText(canvasCopy.fields.x);
		await expect.element(left).toHaveValue('640');
		await left.fill('700');
		await userEvent.keyboard('{Tab}');
		const moved = work.draft?.local;
		await page.getByRole('button', { name: actionCopy.reset.label }).click();
		await expect.element(left).toHaveValue('640');
		await page.getByRole('button', { name: actionCopy.undo.label }).first().click();
		await expect.element(left).toHaveValue('700');
		expect(work.draft?.local).toEqual(moved);
		await userEvent.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
		await expect.element(left).toHaveValue('640');
		expect(work.draft?.local).toEqual(work.draft?.original);

		await decide().click();
		await vi.waitFor(() =>
			expect(sent.at(-1)?.intent).toMatchObject({ kind: 'confirmSuggestion', geometry: null })
		);
	});

	it('draws and names the current source box beside the one the conversion started with', async () => {
		const { work } = await mount('robot-pose');
		const next = () => page.getByRole('button', { name: /^Skip/ });
		// The pose comes first, then the unchanged box, then the changed one.
		for (const at of ['frame-7', 'group-1']) {
			await vi.waitFor(() => {
				const view = work.view;
				if (view.kind !== 'claimed') throw new Error('not claimed');
				const { source, imageId } = view.item;
				expect(source?.kind === 'migration' ? source.objectGroupId : imageId).toBe(at);
			});
			await expect.element(page.getByTestId('guide-tag')).not.toBeInTheDocument();
			await expect.element(next().first()).toHaveAttribute('aria-disabled', 'false');
			await next().first().click();
		}
		await expect.element(page.getByText(guide.currentTag(2))).toBeVisible();
		await expect.element(page.getByText(guide.frozenTag(1))).toBeVisible();
	});
});
