<script lang="ts">
	import { Combobox } from 'bits-ui';
	import CheckIcon from '@lucide/svelte/icons/check';
	import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';
	import { Field, Input } from '#lib/components/ui/field/index.js';
	import { settings as copy } from '#lib/strings/en.js';

	const themes = window.labelloTheme;
	let theme = $state(themes.current());
	let open = $state(false);
	let query = $state('');

	function normalize(text: string) {
		return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
	}

	const matches = $derived.by(() => {
		const terms = normalize(query).split(/\W+/);
		return Object.entries(themes.choices).filter(([, label]) => {
			const words = normalize(label).split(/\W+/);
			return terms.every((term) => words.some((word) => word.startsWith(term)));
		});
	});
</script>

<svelte:window onstorage={() => (theme = themes.current())} />

<Field label={copy.theme} help={copy.themeHelp} class="mb-8 max-w-80">
	{#snippet control(attrs)}
		<Combobox.Root
			type="single"
			allowDeselect={false}
			bind:open
			bind:value={() => theme, (id) => (theme = themes.select(id))}
			onOpenChange={(next) => {
				if (!next) query = '';
			}}
		>
			<div class="relative">
				<Combobox.Input
					{...attrs}
					autocomplete="off"
					placeholder={copy.themeFilter}
					onfocus={(event) => event.currentTarget.select()}
					onclick={() => (open = true)}
					oninput={(event) => {
						query = event.currentTarget.value;
						open = true;
					}}
				>
					{#snippet child({ props })}
						<Input {...props} value={open ? query : themes.choices[theme]} class="pr-12" />
					{/snippet}
				</Combobox.Input>
				<Combobox.Trigger
					aria-label={copy.themeList}
					tabindex={-1}
					class="absolute top-0 right-0 grid size-11 place-items-center rounded-control text-lb-muted"
				>
					<ChevronDownIcon class="size-4" aria-hidden="true" />
				</Combobox.Trigger>
			</div>
			<Combobox.Portal>
				<Combobox.Content
					sideOffset={6}
					collisionPadding={8}
					class="z-50 max-h-[min(20rem,var(--bits-combobox-content-available-height))] w-(--bits-combobox-anchor-width) overflow-hidden rounded-panel bg-popover p-1 text-popover-foreground shadow-float"
				>
					<Combobox.Viewport>
						{#each matches as [id, label] (id)}
							<Combobox.Item
								value={id}
								{label}
								class="data-highlighted:outline-lb-focus flex min-h-11 cursor-default items-center justify-between gap-2 rounded-control px-3 text-base data-highlighted:bg-lb-sunken data-highlighted:outline-2 data-highlighted:-outline-offset-2"
							>
								{label}
								{#if id === theme}<CheckIcon class="size-4 shrink-0" aria-hidden="true" />{/if}
							</Combobox.Item>
						{:else}
							<p role="status" class="px-3 py-3 text-sm text-lb-muted">{copy.themeEmpty}</p>
						{/each}
					</Combobox.Viewport>
				</Combobox.Content>
			</Combobox.Portal>
		</Combobox.Root>
	{/snippet}
</Field>
