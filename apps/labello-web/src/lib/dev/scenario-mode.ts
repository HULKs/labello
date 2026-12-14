import {
	createScenarioControls,
	isScenarioName,
	scenarioHandlers,
	type ScenarioControls,
	type ScenarioName
} from './scenarios.js';

declare global {
	interface Window {
		/** Development scenario mode only: network conditions for tests. */
		labelloScenario?: ScenarioControls;
	}
}

const storageKey = 'labello.dev.scenario';

function stored(): string | null {
	try {
		return sessionStorage.getItem(storageKey);
	} catch {
		return null;
	}
}

function remember(value: ScenarioName | null): void {
	try {
		if (value) sessionStorage.setItem(storageKey, value);
		else sessionStorage.removeItem(storageKey);
	} catch {
		// Scenario choice is a convenience; without storage it lasts for this load.
	}
}

let active: ScenarioName | undefined;

export function activeScenario(): ScenarioName | undefined {
	return active;
}

/**
 * `?scenario=<name>` selects a named scenario for this tab and
 * `?scenario=live` returns to the Vite proxy and a local Axum server.
 */
export async function startScenarioMode(): Promise<void> {
	const requested = new URL(location.href).searchParams.get('scenario');
	if (requested === 'live') remember(null);
	else if (isScenarioName(requested)) remember(requested);
	const choice = requested === 'live' ? null : isScenarioName(requested) ? requested : stored();
	if (!isScenarioName(choice)) return;
	const { setupWorker } = await import('msw/browser');
	const controls = createScenarioControls();
	window.labelloScenario = controls;
	const worker = setupWorker(...scenarioHandlers(choice, controls));
	await worker.start({ onUnhandledFrame: 'bypass', quiet: true });
	active = choice;
}
