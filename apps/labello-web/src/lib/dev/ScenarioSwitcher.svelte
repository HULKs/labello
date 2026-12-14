<script lang="ts">
	import { activeScenario } from './scenario-mode.js';
	import { scenarioDescriptions, scenarioNames, scenarioSelection } from './scenarios.js';

	const current = activeScenario() ?? 'live';

	function choose(event: Event) {
		const value = (event.currentTarget as HTMLSelectElement).value;
		const url = new URL(location.href);
		url.searchParams.set('scenario', value);
		if (value !== 'live' && !url.pathname.startsWith('/datasets/')) {
			url.pathname = `/datasets/${scenarioSelection.datasetId}/annotate`;
			url.searchParams.set('workflow', scenarioSelection.taskId);
		}
		location.assign(url);
	}
</script>

<!-- Development only: absent from production bundles. It sits below the shell in
     document flow, so it never covers the decision bar or the work area. -->
<aside
	class="flex flex-wrap items-center gap-3 border-t border-lb-rule bg-lb-sunken px-4 py-3 text-sm"
	aria-label="Development scenarios"
	data-testid="scenario-switcher"
>
	<label for="scenario-select" class="text-lb-muted">Scenario</label>
	<select
		id="scenario-select"
		class="h-9 w-full max-w-md min-w-0 rounded-control border border-lb-edge bg-lb-surface px-2 text-sm text-lb-ink sm:w-auto"
		value={current}
		onchange={choose}
	>
		<option value="live">Live server</option>
		{#each scenarioNames as name (name)}
			<option value={name}>{name}: {scenarioDescriptions[name]}</option>
		{/each}
	</select>
</aside>
