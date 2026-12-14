import type { ClientInit } from '@sveltejs/kit/hooks';

// Scenario mode exists only in development. The guard is replaced at build
// time, so production bundles contain neither MSW nor the scenarios.
export const init: ClientInit = async () => {
	if (import.meta.env.DEV) {
		const { startScenarioMode } = await import('#lib/dev/scenario-mode.js');
		await startScenarioMode();
	}
};
