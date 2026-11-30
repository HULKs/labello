<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { useWork } from '#lib/app-context.js';
	import { offerAction } from '#lib/actions/registry.svelte.js';
	import { start } from '#lib/strings/en.js';
	import { Button } from '#lib/components/ui/button/index.js';

	const work = useWork();
	let datasetId = $state('');
	let workflow = $state('');
	const requested = $derived({ datasetId: datasetId.trim(), taskId: workflow.trim() });

	// Submitting is the intent to label; the coordinator acts once the route
	// arrives. Starting work is a workflow command, so it goes through the
	// registry and its activation gate like every other one.
	const actions = offerAction('startWork', {
		run: () => {
			work.start(requested);
			const path = resolve('/datasets/[datasetId]/annotate', { datasetId: requested.datasetId });
			// The path is resolved; only the workflow query is appended.
			// eslint-disable-next-line svelte/no-navigation-without-resolve
			void goto(`${path}?${new URLSearchParams({ workflow: requested.taskId })}`);
		},
		enabled: () => !!requested.datasetId && !!requested.taskId
	});

	// Every submission ends here: a click on Start labeling, Enter in a field
	// (the browser clicks the submit button for it) and a script's
	// requestSubmit. It activates for the press being handled now, so a key
	// acts only on its fresh keydown and a pointer only for a press that began
	// while both fields were filled.
	function open(event: SubmitEvent) {
		event.preventDefault();
		actions.activate('startWork');
	}

	// The browser submits on Space's release; submit on its keydown instead and
	// cancel the key click, as completion buttons do. Validation still runs.
	function keydown(event: KeyboardEvent) {
		if (event.key !== ' ' || !(event.currentTarget instanceof HTMLButtonElement)) return;
		event.preventDefault();
		event.currentTarget.form?.requestSubmit(event.currentTarget);
	}

	function keyup(event: KeyboardEvent) {
		if (event.key === ' ') event.preventDefault();
	}
</script>

<section
	class="mx-auto flex w-full max-w-[60ch] flex-col gap-6 px-4 py-12"
	aria-labelledby="start-title"
>
	<div class="flex flex-col gap-2">
		<h1 id="start-title" class="text-2xl font-bold">{start.title}</h1>
		<p class="text-lb-muted">{start.body}</p>
	</div>
	<form class="flex flex-col gap-4" onsubmit={open}>
		<label class="flex flex-col gap-2">
			<span class="text-sm font-semibold">{start.dataset}</span>
			<input
				class="h-11 rounded-control border border-input bg-lb-sunken px-3 font-mono text-sm"
				bind:value={datasetId}
				required
				autocomplete="off"
				spellcheck="false"
			/>
		</label>
		<label class="flex flex-col gap-2">
			<span class="text-sm font-semibold">{start.workflow}</span>
			<input
				class="h-11 rounded-control border border-input bg-lb-sunken px-3 font-mono text-sm"
				bind:value={workflow}
				required
				autocomplete="off"
				spellcheck="false"
			/>
		</label>
		<div>
			<Button type="submit" variant="primary" onkeydown={keydown} onkeyup={keyup}>
				{start.open}
			</Button>
		</div>
	</form>
</section>
