<script lang="ts">
	import FolderOpenIcon from '@lucide/svelte/icons/folder-open';
	import { readFolder, type Folder } from '#lib/import/folder.js';
	import { newDataset as copy } from '#lib/strings/en.js';
	import { Button } from '#lib/components/ui/button/index.js';

	/** A button that opens the platform's folder chooser and reads what was chosen. */
	let {
		label = copy.folder.choose,
		variant = 'secondary',
		disabled = false,
		onfolder,
		onempty
	}: {
		label?: string;
		variant?: 'primary' | 'secondary';
		disabled?: boolean;
		onfolder: (folder: Folder) => void;
		onempty?: () => void;
	} = $props();

	let input = $state<HTMLInputElement | null>(null);
	// Non-standard but universal: lets the file input choose a whole folder.
	const directory = { webkitdirectory: true };
</script>

<input
	bind:this={input}
	type="file"
	multiple
	class="sr-only"
	tabindex="-1"
	aria-hidden="true"
	data-testid="folder-input"
	{...directory}
	onchange={(event) => {
		const files = event.currentTarget.files;
		const folder = files ? readFolder(Array.from(files)) : null;
		event.currentTarget.value = '';
		if (folder) onfolder(folder);
		else onempty?.();
	}}
/>
<Button {variant} {disabled} onclick={() => input?.click()}>
	<FolderOpenIcon class="size-4" aria-hidden="true" />{label}
</Button>
