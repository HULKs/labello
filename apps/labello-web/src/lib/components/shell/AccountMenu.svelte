<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import type { SessionAccount } from '#lib/api/contract.js';
	import { useShell } from '#lib/app-context.js';
	import { shell as copy } from '#lib/strings/en.js';
	import { buttonVariants } from '#lib/components/ui/button/variants.js';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.js';
	import PresenceAvatar from './PresenceAvatar.svelte';

	let { account }: { account: SessionAccount } = $props();
	const shell = useShell();
	let trigger = $state<HTMLElement | null>(null);
</script>

<DropdownMenu.Root>
	<DropdownMenu.Trigger
		bind:ref={trigger}
		class={buttonVariants({ variant: 'quiet', class: 'gap-2 px-1.5 lg:px-2.5' })}
		aria-label={copy.account(account.displayName)}
	>
		<PresenceAvatar userId={account.userId} id={account.githubUserId} name={account.displayName} />
		<span class="hidden max-w-40 truncate text-sm font-semibold lg:inline">
			{account.displayName}
		</span>
	</DropdownMenu.Trigger>
	<DropdownMenu.Content align="end">
		<p class="px-3 pt-2 pb-1 text-sm text-lb-muted">{copy.signedInAs(account.displayName)}</p>
		<DropdownMenu.Item onSelect={() => shell.openOverlay({ kind: 'settings' }, trigger)}>
			{copy.settings}
		</DropdownMenu.Item>
		<DropdownMenu.Item onSelect={() => void goto(resolve('/about'))}>
			{copy.about}
		</DropdownMenu.Item>
		<DropdownMenu.Separator />
		<DropdownMenu.Item disabled={shell.signingOut} onSelect={() => void shell.signOut()}>
			{shell.signingOut ? copy.signingOut : copy.signOut}
		</DropdownMenu.Item>
	</DropdownMenu.Content>
</DropdownMenu.Root>
