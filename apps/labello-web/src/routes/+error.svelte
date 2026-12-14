<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { Button } from '#lib/components/ui/button/index.js';
	import OutcomeNotice from '#lib/components/work/OutcomeNotice.svelte';
	import { notFound } from '#lib/strings/en.js';
</script>

<div class="mx-auto w-full max-w-[60ch] px-4 py-12">
	<OutcomeNotice
		state="warning"
		title={page.status === 404 ? notFound.title : notFound.failedTitle}
		body={notFound.body}
	>
		{#snippet actions()}<Button href={resolve('/')}>{notFound.home}</Button>{/snippet}
	</OutcomeNotice>
</div>
