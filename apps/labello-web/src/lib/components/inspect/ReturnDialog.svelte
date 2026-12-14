<script lang="ts">
	import type { ReturnFlow } from '#lib/inspect/return.svelte.js';
	import { inspect, ui } from '#lib/strings/en.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Dialog } from '#lib/components/ui/dialog/index.js';
	import { StateLabel, type GlyphState } from '#lib/components/ui/state/index.js';
	import Notice from '#lib/components/data/Notice.svelte';
	import { statusGlyph } from './status.js';

	const copy = inspect.returnDialog;

	export interface ReturnCandidate {
		id: string;
		name: string;
		status: string;
	}

	/**
	 * Return to review as one decision: workflows, a reason, one button. A stale
	 * image keeps the reason, shows what changed and asks again; an unknown
	 * outcome retries the identical request.
	 */
	let {
		open = $bindable(false),
		flow,
		candidates,
		sequence,
		changes,
		onrefresh,
		ondone,
		returnFocus
	}: {
		open?: boolean;
		flow: ReturnFlow;
		/** Undefined until they are read. */
		candidates: readonly ReturnCandidate[] | undefined;
		/** The image's current sequence; undefined until the history is read. */
		sequence: string | undefined;
		/** Status changes since the dialog opened, after a stale answer. */
		changes: readonly string[];
		onrefresh: () => Promise<void>;
		ondone: () => void;
		returnFocus?: () => HTMLElement | null | undefined;
	} = $props();

	const eligible = $derived(
		(candidates ?? []).filter((candidate) => candidate.status === 'completed')
	);
	const id = $props.id();
	const phase = $derived(flow.phase);
	const problems = $derived(flow.problems);
	let attempted = $state(false);

	function toggle(workflow: string, checked: boolean) {
		const others = flow.draft.workflows.filter((entry) => entry !== workflow);
		flow.draft = { ...flow.draft, workflows: checked ? [...others, workflow] : others };
		flow.keep();
	}

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		attempted = true;
		// A workflow chosen earlier may not be completed any more: it can't be sent or unticked.
		const workflows = flow.draft.workflows.filter((id) =>
			eligible.some((entry) => entry.id === id)
		);
		if (workflows.length !== flow.draft.workflows.length) {
			flow.draft = { ...flow.draft, workflows };
			flow.keep();
		}
		if (!sequence || !candidates || flow.problems.length) return;
		await flow.submit(sequence);
		await settled();
	}

	async function settled() {
		if (flow.phase.kind === 'stale') await onrefresh();
		if (flow.phase.kind === 'done') {
			ondone();
			open = false;
			flow.discard();
		}
	}

	async function retry() {
		await flow.retry();
		await settled();
	}

	const glyph = (status: string): GlyphState => statusGlyph(status);
</script>

<Dialog bind:open title={copy.title} description={copy.body} {returnFocus}>
	<form id="{id}-form" class="flex flex-col gap-4" onsubmit={submit} novalidate>
		{#if phase.kind === 'stale'}
			<Notice state="warning" level={3} title={copy.stale.title} body={copy.stale.body} urgent>
				{#snippet actions()}
					<ul class="flex flex-col gap-1 text-sm text-lb-ink">
						{#each changes.length ? changes : [copy.unchanged] as change (change)}
							<li>{change}</li>
						{/each}
					</ul>
				{/snippet}
			</Notice>
		{:else if phase.kind === 'unknown'}
			<Notice state="danger" level={3} title={copy.unknown.title} body={copy.unknown.body} urgent />
		{:else if phase.kind === 'rejected'}
			<Notice state="danger" level={3} title={copy.rejected} urgent />
		{/if}
		<fieldset
			class="flex flex-col gap-2"
			disabled={phase.kind === 'sending' || phase.kind === 'unknown'}
		>
			<legend class="mb-1 text-sm font-semibold text-lb-ink">{copy.workflows}</legend>
			{#if !candidates}
				<p class="text-sm text-lb-muted" role="status">{inspect.counting}</p>
			{:else if !eligible.length}
				<p class="text-sm text-lb-muted">{copy.noCompleted}</p>
			{/if}
			{#each candidates ?? [] as candidate (candidate.id)}
				<label
					class="flex min-h-11 items-center gap-3 rounded-control px-1 has-disabled:text-lb-faint"
				>
					<input
						type="checkbox"
						class="size-5 accent-[var(--lb-signal)]"
						checked={flow.draft.workflows.includes(candidate.id)}
						disabled={candidate.status !== 'completed'}
						onchange={(event) => toggle(candidate.id, event.currentTarget.checked)}
					/>
					<span class="min-w-0 flex-1 truncate">{candidate.name}</span>
					<StateLabel
						state={glyph(candidate.status)}
						label={inspect.statusName(candidate.status)}
					/>
				</label>
			{/each}
			{#if attempted && problems.includes('noWorkflow')}
				<p class="text-sm text-lb-danger">{copy.problems.noWorkflow}</p>
			{/if}
			{#if problems.includes('tooManyWorkflows')}
				<p class="text-sm text-lb-danger">{copy.problems.tooManyWorkflows}</p>
			{/if}
		</fieldset>
		<div class="flex flex-col gap-1.5">
			<label for="{id}-reason" class="text-sm font-semibold text-lb-ink">{copy.reason}</label>
			<textarea
				id="{id}-reason"
				class="min-h-24 w-full rounded-control border border-input bg-lb-sunken px-3 py-2 text-base text-lb-ink aria-invalid:border-2 aria-invalid:border-lb-danger"
				aria-describedby="{id}-reason-help{(attempted && problems.includes('noReason')) ||
				problems.includes('reasonTooLong')
					? ` ${id}-reason-error`
					: ''}"
				aria-invalid={(attempted && problems.includes('noReason')) ||
				problems.includes('reasonTooLong')
					? 'true'
					: undefined}
				required
				disabled={phase.kind === 'sending' || phase.kind === 'unknown'}
				value={flow.draft.reason}
				oninput={(event) => {
					flow.draft = { ...flow.draft, reason: event.currentTarget.value };
					flow.keep();
				}}></textarea>
			<p id="{id}-reason-help" class="text-xs text-lb-muted">{copy.reasonHelp}</p>
			{#if problems.includes('reasonTooLong')}
				<p id="{id}-reason-error" class="text-sm text-lb-danger">{copy.problems.reasonTooLong}</p>
			{:else if attempted && problems.includes('noReason')}
				<p id="{id}-reason-error" class="text-sm text-lb-danger">{copy.problems.noReason}</p>
			{/if}
		</div>
	</form>
	{#snippet footer()}
		<Button variant="quiet" onclick={() => (open = false)}>{ui.cancel}</Button>
		{#if phase.kind === 'unknown'}
			<Button variant="primary" onclick={retry}>{copy.retry}</Button>
		{:else if phase.kind === 'rejected'}
			<Button variant="primary" onclick={() => flow.edit()}>{copy.edit}</Button>
		{:else}
			<Button
				variant="primary"
				type="submit"
				form="{id}-form"
				aria-disabled={phase.kind === 'sending' || !sequence ? 'true' : undefined}
				aria-busy={phase.kind === 'sending' ? 'true' : undefined}
			>
				{phase.kind === 'stale' ? copy.reconfirm : copy.submit}
			</Button>
		{/if}
	{/snippet}
</Dialog>
