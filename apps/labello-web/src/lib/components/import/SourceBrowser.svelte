<script lang="ts">
	import { sourceBrowser as copy } from '#lib/strings/en.js';
	import type { BrowsePage } from '#lib/api/contract.js';
	import type { ApiResult } from '#lib/api/client.js';
	import { statusOf } from '#lib/api/errors.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { buttonVariants } from '#lib/components/ui/button/variants.js';
	import * as Popover from '#lib/components/ui/popover/index.js';
	type Entry = BrowsePage['entries'][number];
	let {
		label,
		rootName,
		folders = false,
		disabled = false,
		read,
		onchoose,
		accept
	}: {
		label: string;
		rootName: string;
		folders?: boolean;
		disabled?: boolean;
		read: (path: string, offset: number, signal: AbortSignal) => Promise<ApiResult<BrowsePage>>;
		onchoose: (path: string, fileId: string | null) => void;
		accept?: (entry: Entry) => boolean;
	} = $props();
	let open = $state(false);
	let path = $state(''),
		offsets = $state<number[]>([0]),
		refresh = $state(0);
	const offset = $derived(offsets.at(-1) ?? 0);
	const key = $derived(JSON.stringify([path, offset, refresh]));
	let response = $state.raw<{ key: string; page: BrowsePage | null } | null>(null);
	let restarted = $state(false);
	const current = $derived(response?.key === key ? response : null);
	function enter(next: string) {
		path = next;
		offsets = [0];
		restarted = false;
		refresh++;
	}
	function use(relativePath: string, fileId: string | null) {
		if (disabled || !current?.page) return;
		onchoose(relativePath, fileId);
		open = false;
	}
	$effect(() => {
		if (disabled) {
			open = false;
			return;
		}
		if (!open) return;
		const captured = key,
			dir = path,
			start = offset;
		const controller = new AbortController();
		response = null;
		void read(dir, start, controller.signal).then((result) => {
			if (controller.signal.aborted || captured !== key) return;
			if (!result.ok && statusOf(result.failure) === 409 && start) {
				offsets = [0];
				refresh++;
				restarted = true;
				return;
			}
			const page = result.ok ? result.value : null;
			response = {
				key: captured,
				page:
					page && page.relativePath === dir && (page.nextOffset === null || page.nextOffset > start)
						? page
						: null
			};
		});
		return () => controller.abort();
	});
</script>

<Popover.Root
	bind:open
	onOpenChange={(value) => {
		if (value) {
			response = null;
			enter('');
		}
		open = value;
	}}
>
	<Popover.Trigger {disabled} class={buttonVariants({ variant: 'secondary', class: 'self-start' })}>
		{label}
	</Popover.Trigger>
	<Popover.Content aria-label={label} class="flex max-h-[75dvh] flex-col gap-2 overflow-auto">
		<h3 class="font-semibold">{label}</h3>
		<p class="font-mono text-sm break-all">{rootName}{path ? ' / ' + path : ''}</p>
		<div class="flex flex-wrap gap-2">
			{#if path}<Button size="sm" onclick={() => enter(path.split('/').slice(0, -1).join('/'))}>
					{copy.parent}
				</Button>{/if}
			<Button size="sm" onclick={() => enter(path)}>{copy.refresh}</Button>
		</div>
		{#if restarted}<p role="status">{copy.restarted}</p>{/if}
		{#if !current}<p role="status">{copy.loading}</p>
		{:else if !current.page}<p role="alert">
				{copy.failed}
			</p>
		{:else}
			<ul aria-label={copy.entries} class="overflow-auto">
				{#each current.page.entries as entry (entry.relativePath)}
					<li>
						<Button
							variant="quiet"
							class="h-auto min-h-11 w-full justify-start text-left break-all whitespace-normal"
							disabled={entry.kind === 'file' &&
								(folders || !entry.fileId || accept?.(entry) === false)}
							onclick={() =>
								entry.kind === 'directory'
									? enter(entry.relativePath)
									: use(entry.relativePath, entry.fileId)}
						>
							{entry.name}{entry.kind === 'directory' ? '/' : ''}
						</Button>
					</li>
				{:else}<li>{copy.empty}</li>{/each}
			</ul>
			<div class="flex flex-wrap gap-2">
				{#if offsets.length > 1}<Button size="sm" onclick={() => (offsets = offsets.slice(0, -1))}>
						{copy.previous}
					</Button>{/if}
				{#if current.page.nextOffset !== null}{@const next = current.page.nextOffset}<Button
						size="sm"
						onclick={() => (offsets = [...offsets, next])}
					>
						{copy.next}
					</Button>{/if}
				{#if folders}<Button variant="primary" size="sm" onclick={() => use(path, null)}>
						{copy.choose}
					</Button>{/if}
			</div>
		{/if}
	</Popover.Content>
</Popover.Root>
