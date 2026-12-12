<script lang="ts">
	import { onDestroy, untrack, type Snippet } from 'svelte';
	import { createQuery, useQueryClient } from '@tanstack/svelte-query';
	import { afterNavigate, beforeNavigate, goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { offerAction } from '#lib/actions/registry.svelte.js';
	import {
		provideConfiguration,
		ConfigurationEditor
	} from '#lib/admin/configuration-editor.svelte.js';
	import { changesBetween, sectionOf } from '#lib/admin/configuration.js';
	import { ImageUpload, provideImageUpload } from '#lib/admin/image-upload.svelte.js';
	import { stagedDrafts } from '#lib/admin/recovery.js';
	import { useApi, useShell } from '#lib/app-context.js';
	import { statusOf, unwrap } from '#lib/api/errors.js';
	import ActionButton from '#lib/components/actions/ActionButton.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { ConfirmDialog, Dialog } from '#lib/components/ui/dialog/index.js';
	import { DatasetView } from '#lib/data/dataset.svelte.js';
	import { useFeedback } from '#lib/feedback/feedback.svelte.js';
	import { queryKeys } from '#lib/query.js';
	import { admin as copy, pending } from '#lib/strings/en.js';
	import AdminNav from './AdminNav.svelte';
	import ChangeList from './ChangeList.svelte';

	/**
	 * Every admin section of one dataset: the section list, the staged
	 * configuration the sections share, and the bar that saves it. Sections
	 * that don't edit the configuration (exports, snapshots) just render inside.
	 */
	let { datasetId, children }: { datasetId: string; children: Snippet } = $props();

	const api = useApi();
	const shell = useShell();
	const feedback = useFeedback();
	const queries = useQueryClient();
	const dataset = new DatasetView(shell, () => datasetId);

	const editor = untrack(
		() =>
			new ConfigurationEditor(datasetId, api.configuration, stagedDrafts(dataset.userId, datasetId))
	);
	provideConfiguration(() => editor);

	/** The account this area was opened by; answers after it closed touch nothing. */
	const opened = untrack(() => dataset.userId);
	const key = untrack(() => dataset.key());
	let closed = false;
	const upload = untrack(
		() =>
			new ImageUpload(datasetId, api.images, () => {
				void queries.invalidateQueries({ queryKey: key });
				void queries.invalidateQueries({ queryKey: queryKeys.jobs(opened) });
			})
	);
	provideImageUpload(upload);
	onDestroy(() => {
		closed = true;
		upload.stop();
		editor.close();
	});

	const saved = createQuery(() => ({
		queryKey: dataset.key('configuration'),
		queryFn: async () => unwrap(await api.configuration.read(datasetId)),
		enabled: !!dataset.userId
	}));
	// Only a new answer: an older one never replaces what was saved since.
	const answer = $derived(saved.data);
	$effect(() => {
		const current = answer;
		if (current) untrack(() => editor.receive(current));
	});
	$effect(() => editor.protect());
	$effect(() => {
		const removed = (event: StorageEvent) => {
			if (event.storageArea === localStorage && event.newValue === null) editor.removed(event.key);
		};
		addEventListener('storage', removed);
		return () => removeEventListener('storage', removed);
	});

	// Says which pose layouts the stored poses are pinned to.
	const schema = createQuery(() => ({
		queryKey: dataset.key('schema'),
		queryFn: async () => unwrap(await api.datasetSchema(datasetId)),
		enabled: !!dataset.userId
	}));
	const pins = $derived(schema.data?.pinnedLayouts);
	$effect(() => {
		editor.pins = pins;
	});

	const people = createQuery(() => ({
		queryKey: dataset.key('people'),
		queryFn: async () => unwrap(await api.people(datasetId)),
		enabled: !!dataset.userId
	}));
	const person = (userId: string) =>
		people.data?.find((entry) => entry.account.userId === userId)?.account.displayName ?? userId;

	// --- save and discard -------------------------------------------------------

	const blocking = $derived(editor.errors.filter((error) => editor.blocks(error)));
	const sections = $derived([...new Set(editor.errors.map((error) => sectionOf(error.path)))]);

	offerAction('saveConfiguration', {
		run: () => void save(),
		enabled: () => editor.dirty && !editor.saving && !blocking.length,
		disabledReason: () => (blocking.length ? copy.bar.blocked : copy.bar.clean)
	});
	let askDiscard = $state(false);
	offerAction('discardConfiguration', {
		run: () => (askDiscard = true),
		enabled: () => editor.dirty && !editor.saving,
		disabledReason: () => copy.bar.clean
	});

	async function save() {
		const done = await editor.save();
		if (closed) return;
		if (done) {
			feedback.toast(copy.bar.saved);
			queries.setQueryData([...key, 'configuration'], editor.baseline);
			void queries.invalidateQueries({ queryKey: key });
			shell.refreshCatalog();
		} else {
			noticeAccess();
		}
	}

	/** Losing the role is the shell's to show; the changes stay on this device. */
	function noticeAccess() {
		if (closed) return;
		const status = statusOf(editor.failure ?? undefined);
		if (status === 401 || status === 403 || status === 404) shell.refreshCatalog();
	}

	const failure = $derived.by(() => {
		if (editor.recovered || editor.saving) return undefined;
		// A later refusal says nothing about the save that got no answer.
		if (editor.unsure) return copy.bar.unknown;
		if (!editor.failure) return undefined;
		const status = statusOf(editor.failure);
		return status === 401 || status === 403 ? copy.bar.denied : copy.bar.refused;
	});

	const reapplied = $derived(
		editor.conflict && editor.baseline && editor.staged
			? changesBetween(editor.conflict, editor.preview(editor.conflict))
			: []
	);

	// --- leaving ----------------------------------------------------------------

	let held: { url: URL; delta: number | undefined } | undefined;
	let asking = $state(false);
	let bypass = false;
	beforeNavigate((navigation) => {
		if (bypass || (!editor.dirty && !upload.sent)) return;
		if (navigation.willUnload) {
			if (editor.unprotected || upload.sent) navigation.cancel();
			return;
		}
		const to = navigation.to;
		if (
			!to ||
			(to.route.id?.startsWith('/datasets/[datasetId]/admin') && to.params?.datasetId === datasetId)
		)
			return;
		navigation.cancel();
		held = { url: to.url, delta: navigation.type === 'popstate' ? navigation.delta : undefined };
		asking = true;
	});
	afterNavigate(() => (bypass = false));

	function leave() {
		if (!held) return;
		bypass = true;
		if (held.delta) history.go(held.delta);
		// The destination SvelteKit already resolved for the navigation this guard held.
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		else void goto(held.url);
	}

	let restore = $state<HTMLElement | null>(null);
	let keep = $state<HTMLElement | null>(null);
</script>

<div
	class="mx-auto flex w-full max-w-[86rem] flex-1 flex-col xl:grid xl:grid-cols-[13rem_minmax(0,1fr)]"
	data-testid="admin-shell"
>
	<AdminNav {datasetId} />
	<div class="min-w-0">
		{#if saved.isError && !editor.staged}
			<div class="flex flex-wrap items-center gap-4 px-4 pt-6 text-lb-danger sm:px-6" role="alert">
				{copy.loadFailed}
				<Button onclick={() => void saved.refetch()}>{copy.retry}</Button>
			</div>
		{/if}
		{@render children()}
	</div>
</div>

{#if editor.dirty}
	<section
		class="sticky bottom-0 z-20 border-t border-lb-edge bg-lb-surface px-4 py-2 sm:px-6"
		aria-label={copy.bar.label}
		data-testid="save-bar"
	>
		<div class="mx-auto flex max-w-[86rem] flex-wrap items-center gap-x-4 gap-y-2">
			<div class="min-w-0 flex-1 basis-56 text-sm">
				<p class="font-semibold" role="status">
					{editor.saving ? copy.bar.saving : copy.bar.changes(editor.changes.length)}
				</p>
				{#if editor.errors.length}
					<p class="text-lb-danger">
						{copy.bar.fix}
						{#each sections as section, index (section)}{index ? ', ' : ' '}<a
								class="underline underline-offset-4"
								href={resolve('/datasets/[datasetId]/admin/[section=adminSection]', {
									datasetId,
									section
								})}
							>
								{pending.adminSections[section]}
							</a>{/each}
					</p>
				{:else if failure}
					<p class="text-lb-danger" role="alert">{failure}</p>
				{:else if editor.unprotected}
					<p class="text-lb-muted">{copy.bar.unprotected}</p>
				{/if}
			</div>
			<div class="flex gap-3">
				<ActionButton id="discardConfiguration" variant="quiet" showShortcut={false} />
				<ActionButton
					id="saveConfiguration"
					variant="primary"
					busy={editor.saving}
					showShortcut={false}
				/>
			</div>
		</div>
	</section>
{/if}

<ConfirmDialog
	bind:open={askDiscard}
	title={copy.discard.title}
	description={copy.discard.body}
	confirmLabel={copy.discard.confirm}
	cancelLabel={copy.discard.keep}
	onConfirm={() => editor.discard()}
/>

<ConfirmDialog
	bind:open={asking}
	title={upload.sent ? copy.leave.uploadTitle : copy.leave.title}
	description={upload.sent
		? copy.leave.uploading
		: editor.unprotected
			? copy.leave.lost
			: copy.leave.body}
	confirmLabel={copy.leave.confirm}
	cancelLabel={copy.leave.keep}
	destructive={editor.unprotected}
	onConfirm={leave}
/>

<!-- Both decisions wait for an answer; Escape doesn't make one. -->
<Dialog
	bind:open={() => !!editor.conflict, () => undefined}
	title={copy.conflict.title}
	description={copy.conflict.body}
	initialFocus={() => keep}
>
	{#if reapplied.length}
		<ChangeList heading={copy.conflict.mine} changes={reapplied} {person} />
	{:else}
		<p>{copy.conflict.none}</p>
	{/if}
	{#snippet footer()}
		<Button onclick={() => editor.discard()}>{copy.conflict.discard}</Button>
		<Button bind:ref={keep} variant="primary" onclick={() => editor.reapply()}>
			{copy.conflict.reapply}
		</Button>
	{/snippet}
</Dialog>

<Dialog
	bind:open={() => !!editor.recovered, () => undefined}
	title={copy.recovery.title}
	description={copy.recovery.body}
	initialFocus={() => restore}
>
	{#if editor.recovered}
		<ChangeList
			heading={copy.recovery.changes}
			changes={changesBetween(editor.recovered.baseline, editor.recovered.staged)}
			{person}
		/>
	{/if}
	{#if editor.failure}
		<p class="text-sm text-lb-danger" role="alert">{copy.recovery.failed}</p>
	{/if}
	{#snippet footer()}
		<Button onclick={() => editor.discardRecovered()}>{copy.recovery.discard}</Button>
		<Button
			bind:ref={restore}
			variant="primary"
			aria-disabled={editor.recovering}
			onclick={() => void editor.restore().then(noticeAccess)}
		>
			{editor.recovering ? copy.recovery.restoring : copy.recovery.restore}
		</Button>
	{/snippet}
</Dialog>
