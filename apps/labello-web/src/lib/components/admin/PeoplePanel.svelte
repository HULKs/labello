<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { useApi, useShell } from '#lib/app-context.js';
	import { useConfiguration } from '#lib/admin/configuration-editor.svelte.js';
	import { same } from '#lib/admin/configuration.js';
	import type { DatasetRole } from '#lib/api/contract.js';
	import { unwrap } from '#lib/api/errors.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Checkbox, Field, Input } from '#lib/components/ui/field/index.js';
	import { DatasetView } from '#lib/data/dataset.svelte.js';
	import { admin } from '#lib/strings/en.js';

	let { datasetId }: { datasetId: string } = $props();
	const copy = admin.people;
	const roles = ['annotator', 'reviewer', 'data_admin'] as const;

	const api = useApi();
	const dataset = new DatasetView(useShell(), () => datasetId);
	const configuration = useConfiguration();
	const editor = $derived(configuration());

	const people = createQuery(() => ({
		queryKey: dataset.key('people'),
		queryFn: async () => unwrap(await api.people(datasetId)),
		enabled: !!dataset.userId
	}));
	let search = $state('');
	const shown = $derived.by(() => {
		const words = search.toLowerCase().trim();
		return (people.data ?? [])
			.map((entry) => entry.account)
			.filter((account) =>
				[account.displayName, account.userId, account.githubLogin ?? ''].some((text) =>
					text.toLowerCase().includes(words)
				)
			)
			.toSorted((a, b) => a.displayName.localeCompare(b.displayName, 'en'));
	});

	const held = (userId: string): DatasetRole[] => editor.staged?.members[userId] ?? [];
	const admins = $derived(
		Object.values(editor.staged?.members ?? {}).filter((held) => held.includes('data_admin')).length
	);

	function lock(userId: string, role: DatasetRole): string | undefined {
		if (editor.saving) return copy.lock.saving;
		if (role !== 'data_admin' || !held(userId).includes(role)) return undefined;
		if (admins === 1) return copy.lock.last;
		return userId === dataset.userId ? copy.lock.self : undefined;
	}

	function toggle(userId: string, role: DatasetRole, on: boolean) {
		const members = editor.staged?.members;
		if (!members) return;
		const next = held(userId).filter((entry) => entry !== role);
		if (on) next.push(role);
		// Clearing every role removes the person from the dataset.
		if (next.length) members[userId] = next;
		else delete members[userId];
	}

	const changed = (userId: string) =>
		!same([...held(userId)].toSorted(), (editor.baseline?.members[userId] ?? []).toSorted());
</script>

<div class="flex flex-col gap-6" data-testid="people-panel">
	<Field label={copy.search} class="max-w-[28rem]">
		{#snippet control(attrs)}
			<Input {...attrs} type="search" bind:value={search} autocomplete="off" />
		{/snippet}
	</Field>
	{#if people.isError && !people.data}
		<p class="flex flex-wrap items-center gap-4 text-lb-danger" role="alert">
			{copy.failed}
			<Button onclick={() => void people.refetch()}>{admin.retry}</Button>
		</p>
	{:else if people.data && editor.staged}
		{#if !shown.length}
			<p class="text-lb-muted" role="status">{copy.noMatch}</p>
		{:else}
			<div class="flex flex-col">
				<ul class="divide-y divide-lb-rule border-y border-lb-rule" aria-label={copy.caption}>
					{#each shown as account (account.userId)}
						<li class="flex flex-wrap items-center gap-x-8 gap-y-1 py-2">
							<div class="min-w-0 flex-1 basis-56">
								<p class="font-semibold wrap-anywhere">
									{account.displayName}
									{#if account.userId === dataset.userId}
										<span class="font-normal text-lb-muted">({copy.self})</span>
									{/if}
								</p>
								<p class="text-sm wrap-anywhere text-lb-muted">
									{account.githubLogin ?? account.userId}
									{#if changed(account.userId)}<span class="font-semibold text-lb-signal">
											· {copy.unsaved}
										</span>{/if}
								</p>
							</div>
							<div class="flex flex-wrap gap-x-6" role="group" aria-label={account.displayName}>
								{#each roles as role (role)}
									<Checkbox
										label={admin.roles[role]!}
										aria-label={copy.role(admin.roles[role]!, account.displayName)}
										locked={lock(account.userId, role)}
										bind:checked={
											() => held(account.userId).includes(role),
											(on) => toggle(account.userId, role, on)
										}
									/>
								{/each}
							</div>
							{#if held(account.userId).includes('adjudicator')}
								<p class="flex basis-full flex-wrap items-center gap-3 text-sm text-lb-danger">
									{copy.retired}
									<Button size="sm" onclick={() => toggle(account.userId, 'adjudicator', false)}>
										{admin.removeNamed(admin.roles.adjudicator!)}
									</Button>
								</p>
							{/if}
						</li>
					{/each}
				</ul>
			</div>
			<p class="text-sm text-lb-muted">
				{people.data.length === 1 ? copy.none : copy.help}
			</p>
		{/if}
	{/if}
</div>
