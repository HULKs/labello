import { availableParallelism } from 'node:os';
import { defineConfig, devices } from '@playwright/test';

// Smoke tests against named MSW scenarios on the Vite dev server. No Labello
// server is involved; see playwright.live.config.ts for the real-server mode.
const port = Number(process.env.LABELLO_E2E_SCENARIO_PORT ?? 4174);

export default defineConfig({
	testDir: 'e2e',
	testMatch: '*.e2e.ts',
	forbidOnly: !!process.env.CI,
	retries: 0,
	// A single cold Vite server handles every worker's module graph.
	workers: Math.min(6, Math.max(1, Math.floor(availableParallelism() / 2))),
	reporter: process.env.CI ? 'line' : 'list',
	use: {
		baseURL: `http://127.0.0.1:${port}`,
		trace: 'retain-on-failure'
	},
	projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
	webServer: {
		command: `npx vite dev --port ${port} --strictPort`,
		url: `http://127.0.0.1:${port}/`,
		reuseExistingServer: false,
		timeout: 120_000,
		// A release identity for the bundle, so the build-update scenarios can
		// report a newer server build. Other scenarios report a development build.
		env: { LABELLO_RELEASE_TAG: 'scenario-web', LABELLO_SCENARIO_ONLY: '1' }
	}
});
